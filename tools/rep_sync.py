#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
rep_sync.py — 动作行程 ↔ HUD 计数 帧级同步专项引擎（MediaPipe 33点骨骼 + 生物力学相位 + 3秒视觉核验）。

彻底解决纯像素/帧差算法的三大硬伤：
  1) 相位歧义：用有方向性的生物力学信号（推高/前推3D深度/双腕夹紧/下压伸肘/拉近/深蹲），
     1.0 永远锚定在「发力完成瞬间」，永不反相位踩到张开/蓄力点；
  2) 停顿与调位置误计：迟滞双阈值状态机要求完整走完「蓄力谷底 → 发力峰顶」，
     停顿、起手稳重、保护者入画、末尾转头调位置全部自动滤除；
  3) 视觉闭环核验：不渲染视频，3 秒为每个动作段产出「曲线 + 每次计数 (-0.25s / 0.00s骨骼 / +0.25s) 体检图」；
  4) 同时导出 15fps 实时行程曲线 phase_curve，支持右下角 waterCount 随动作实时上涨、到位锁格！

用法：
  python -X utf8 tools/rep_sync.py --video chest_v --verify
  python -X utf8 tools/rep_sync.py --file 底片_chest_v.mp4 --rides videos/chest_v.rides.json --meta videos/chest_v.json --out videos/chest_v.reps.json --verify
"""
import argparse
import json
import math
import os
import re
import subprocess
import sys

import cv2
import mediapipe as mp
import numpy as np
from mediapipe.tasks import python as mp_python
from mediapipe.tasks.python import vision as mp_vision
from scipy.signal import savgol_filter

SAMPLE_FPS = 15.0
FPS_OUT = 30.0

# 骨骼关键点索引（MediaPipe Pose 33 点）
L_SH, R_SH = 11, 12
L_EL, R_EL = 13, 14
L_WR, R_WR = 15, 16
L_HP, R_HP = 23, 24
L_KN, R_KN = 25, 26
L_AN, R_AN = 27, 28

SKELETON_EDGES = [
    (L_SH, R_SH), (L_SH, L_EL), (L_EL, L_WR), (R_SH, R_EL), (R_EL, R_WR),
    (L_SH, L_HP), (R_SH, R_HP), (L_HP, R_HP),
    (L_HP, L_KN), (L_KN, L_AN), (R_HP, R_KN), (R_KN, R_AN),
]


def infer_signal(title):
    t = (title or '').lower()
    if re.search(r'(夹胸|飞鸟|蝴蝶机|fly|pec\s*deck|crossover)', t):
        return 'fly_close'
    if re.search(r'(臂屈伸|下压|三头|pushdown|tricep|extension)', t):
        return 'press_down'
    if re.search(r'(推胸|chest\s*press|坐姿推)', t):
        return 'push_forward'
    if re.search(r'(卧推|推举|bench|incline|shoulder\s*press|哑铃推)', t):
        return 'press_up'
    if re.search(r'(下拉|划船|引体|弯举|pulldown|row|pull|curl)', t):
        return 'pull'
    if re.search(r'(深蹲|硬拉|腿举|箭步|squat|deadlift|leg\s*press|lunge)', t):
        return 'squat'
    return 'press_up'


def angle_3d(a, b, c):
    """计算向量 BA 与 BC 的夹角（度，0~180）。"""
    ba = a - b
    bc = c - b
    na = np.linalg.norm(ba)
    nc = np.linalg.norm(bc)
    if na < 1e-6 or nc < 1e-6:
        return np.nan
    cosv = np.clip(np.dot(ba, bc) / (na * nc), -1.0, 1.0)
    return float(np.degrees(np.arccos(cosv)))


def interp_nan(arr):
    arr = np.asarray(arr, dtype=np.float64)
    n = len(arr)
    if n == 0:
        return arr
    valid = np.isfinite(arr)
    if not valid.any():
        return np.zeros(n, dtype=np.float64)
    idx = np.arange(n)
    return np.interp(idx, idx[valid], arr[valid])


def z_norm(arr):
    arr = interp_nan(arr)
    s = float(np.std(arr))
    if s < 1e-6:
        return np.zeros_like(arr)
    return (arr - float(np.median(arr))) / s


def smooth_signal(arr, fps=SAMPLE_FPS):
    arr = interp_nan(arr)
    n = len(arr)
    if n < 7:
        return arr
    win = int(round(fps * 0.40))
    if win % 2 == 0:
        win += 1
    win = max(5, min(win, n if n % 2 == 1 else n - 1))
    return savgol_filter(arr, window_length=win, polyorder=2)


def decode_segment_frames(video_path, start, end, fps=SAMPLE_FPS, max_h=480):
    """用 ffmpeg 解码指定片段为 RGB 帧序列（自动转正旋转元数据）。"""
    dur = max(0.2, end - start)
    # 探测旋转后尺寸
    p0 = subprocess.run([
        'ffprobe', '-v', 'error', '-select_streams', 'v:0',
        '-show_entries', 'stream=width,height:stream_side_data=rotation',
        '-of', 'json', video_path,
    ], stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True)
    st = json.loads(p0.stdout.decode('utf-8', 'ignore'))['streams'][0]
    w0, h0 = int(st['width']), int(st['height'])
    rot = 0
    for sd in st.get('side_data_list') or []:
        if 'rotation' in sd:
            rot = abs(int(round(float(sd['rotation']))))
    if rot in (90, 270):
        w0, h0 = h0, w0
    if h0 > max_h:
        h = max_h
        w = int(round(w0 * h / float(h0)))
        w += w % 2
    else:
        w, h = w0, h0
    cmd = [
        'ffmpeg', '-v', 'error', '-ss', f'{start:.3f}', '-t', f'{dur:.3f}',
        '-i', video_path, '-an',
        '-vf', f'fps={fps},scale={w}:{h}',
        '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
    ]
    raw = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True).stdout
    sz = w * h * 3
    n = len(raw) // sz
    frames = np.frombuffer(raw[:n * sz], dtype=np.uint8).reshape(n, h, w, 3)
    return frames, w, h


def extract_pose_series(landmarker, frames, fps=SAMPLE_FPS):
    """提取每帧 33 点 2D 归一化坐标与 3D 世界坐标。"""
    n = len(frames)
    lm2d = np.full((n, 33, 4), np.nan, dtype=np.float64)   # x, y, z, vis
    lm3d = np.full((n, 33, 3), np.nan, dtype=np.float64)   # x, y, z (meters)
    detected = 0
    for i in range(n):
        mp_img = mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(frames[i]))
        ts_ms = int(round(i * 1000.0 / fps))
        res = landmarker.detect_for_video(mp_img, ts_ms)
        if res.pose_landmarks and len(res.pose_landmarks) > 0:
            detected += 1
            pts = res.pose_landmarks[0]
            for k, pt in enumerate(pts):
                lm2d[i, k] = [pt.x, pt.y, pt.z, getattr(pt, 'visibility', 1.0)]
            if res.pose_world_landmarks and len(res.pose_world_landmarks) > 0:
                wpts = res.pose_world_landmarks[0]
                for k, pt in enumerate(wpts):
                    lm3d[i, k] = [pt.x, pt.y, pt.z]
    return lm2d, lm3d, detected / max(1.0, float(n))


def compute_biomech_signal(lm2d, lm3d, signal_type, title=''):
    """根据动作生物力学构造有方向性的 1D 曲线：值越大 = 越接近发力完成瞬间。"""
    n = lm2d.shape[0]
    ang_l = np.array([angle_3d(lm3d[i, L_SH], lm3d[i, L_EL], lm3d[i, L_WR]) for i in range(n)])
    ang_r = np.array([angle_3d(lm3d[i, R_SH], lm3d[i, R_EL], lm3d[i, R_WR]) for i in range(n)])
    ang_l = interp_nan(ang_l)
    ang_r = interp_nan(ang_r)
    ang_avg = 0.5 * (ang_l + ang_r)

    vis_l = float(np.nanmean(lm2d[:, L_WR, 3])) if np.isfinite(lm2d[:, L_WR, 3]).any() else 0.0
    vis_r = float(np.nanmean(lm2d[:, R_WR, 3])) if np.isfinite(lm2d[:, R_WR, 3]).any() else 0.0

    # 每帧左右手腕相对肩部纵坐标（向下为正）
    wy_l = interp_nan(lm2d[:, L_WR, 1] - lm2d[:, L_SH, 1])
    wy_r = interp_nan(lm2d[:, R_WR, 1] - lm2d[:, R_SH, 1])
    # 3D 世界坐标中手腕相对肩膀向前伸出量（MediaPipe 世界坐标 Z 指向镜头为负，取反后向前推为正）
    wz_l = interp_nan(-(lm3d[:, L_WR, 2] - lm3d[:, L_SH, 2]))
    wz_r = interp_nan(-(lm3d[:, R_WR, 2] - lm3d[:, R_SH, 2]))

    meta_note = signal_type
    if signal_type == 'fly_close':
        # 蝴蝶机/绳索夹胸：双腕水平距离 + 双肘水平距离越小 = 夹得越紧
        w_dx = interp_nan(np.abs(lm2d[:, L_WR, 0] - lm2d[:, R_WR, 0]))
        e_dx = interp_nan(np.abs(lm2d[:, L_EL, 0] - lm2d[:, R_EL, 0]))
        # 同时参考 3D 双腕间距
        w_d3 = interp_nan(np.linalg.norm(lm3d[:, L_WR] - lm3d[:, R_WR], axis=1))
        raw = -(0.50 * z_norm(w_dx) + 0.25 * z_norm(e_dx) + 0.25 * z_norm(w_d3))
        amp_metric = float(np.percentile(w_dx, 92) - np.percentile(w_dx, 8))
        min_amp = 0.08

    elif signal_type == 'press_down':
        # 绳索臂屈伸 / 单臂绳索下压：
        # 单臂侧拍时单目 Pose 偶发左右手标签互换；扶架手永远在高位，发力手在低位往大腿伸直，
        # 因此每帧取手腕更低一侧(maximum)及对应肘角，彻底免疫侧拍左右标签翻转！
        is_single = bool(re.search(r'(单臂|single|one)', title or '', re.I))
        if is_single:
            pick_r = wy_r >= wy_l
            wy = np.where(pick_r, wy_r, wy_l)
            ang = np.where(pick_r, ang_r, ang_l)
            meta_note = 'press_down(maxSide)'
        else:
            score_l = float(np.std(wy_l)) * max(0.2, vis_l)
            score_r = float(np.std(wy_r)) * max(0.2, vis_r)
            if abs(vis_l - vis_r) > 0.22 or max(score_l, score_r) > 1.8 * min(score_l, score_r):
                if score_r >= score_l:
                    wy, ang = wy_r, ang_r
                    meta_note = 'press_down(R)'
                else:
                    wy, ang = wy_l, ang_l
                    meta_note = 'press_down(L)'
            else:
                wy = 0.5 * (wy_l + wy_r)
                ang = ang_avg
                meta_note = 'press_down(both)'
        # 手越往下压(wy越大)且肘越伸直(ang越大) = 完成瞬间
        raw = 0.68 * z_norm(wy) + 0.32 * z_norm(ang)
        amp_metric = float(np.percentile(wy, 92) - np.percentile(wy, 8))
        min_amp = 0.045

    elif signal_type == 'push_forward':
        # 坐姿器械推胸（正面/斜正面汇聚轨迹）：双腕/双肘向前推时明显向中线汇聚，2D 间距比单目 Z 更稳
        w_dx = interp_nan(np.abs(lm2d[:, L_WR, 0] - lm2d[:, R_WR, 0]))
        e_dx = interp_nan(np.abs(lm2d[:, L_EL, 0] - lm2d[:, R_EL, 0]))
        wz = 0.5 * (wz_l + wz_r)
        raw = -0.58 * z_norm(w_dx) - 0.22 * z_norm(e_dx) + 0.20 * z_norm(wz)
        amp_metric = float(np.percentile(w_dx, 92) - np.percentile(w_dx, 8))
        min_amp = 0.035

    elif signal_type == 'press_up':
        # 卧推 / 上斜哑铃卧推 / 推举：手腕相对肩越往上(-wy) + 肘角越伸直
        wy = 0.5 * (wy_l + wy_r)
        raw = 0.60 * z_norm(-wy) + 0.40 * z_norm(ang_avg)
        amp_metric = float(np.percentile(-wy, 92) - np.percentile(-wy, 8))
        min_amp = 0.05

    elif signal_type == 'pull':
        # 下拉 / 划船 / 引体：腕距肩越近 + 肘弯曲越大(-ang)
        d_l = interp_nan(np.linalg.norm(lm3d[:, L_WR] - lm3d[:, L_SH], axis=1))
        d_r = interp_nan(np.linalg.norm(lm3d[:, R_WR] - lm3d[:, R_SH], axis=1))
        is_single = bool(re.search(r'(单臂|single|one)', title or '', re.I))
        if is_single:
            if np.std(d_r) >= np.std(d_l):
                d_ws, ang = d_r, ang_r
                meta_note = 'pull(R)'
            else:
                d_ws, ang = d_l, ang_l
                meta_note = 'pull(L)'
        else:
            d_ws, ang = 0.5 * (d_l + d_r), ang_avg
        raw = -0.55 * z_norm(d_ws) - 0.45 * z_norm(ang)
        amp_metric = float(np.percentile(ang, 92) - np.percentile(ang, 8))
        min_amp = 15.0

    else:  # squat
        knee_l = np.array([angle_3d(lm3d[i, L_HP], lm3d[i, L_KN], lm3d[i, L_AN]) for i in range(n)])
        knee_r = np.array([angle_3d(lm3d[i, R_HP], lm3d[i, R_KN], lm3d[i, R_AN]) for i in range(n)])
        knee = 0.5 * (interp_nan(knee_l) + interp_nan(knee_r))
        hip_y = interp_nan(0.5 * (lm2d[:, L_HP, 1] + lm2d[:, R_HP, 1]))
        raw = 0.55 * z_norm(knee) + 0.45 * z_norm(-hip_y)
        amp_metric = float(np.percentile(knee, 92) - np.percentile(knee, 8))
        min_amp = 18.0

    sig = smooth_signal(raw, SAMPLE_FPS)
    return sig, amp_metric, min_amp, meta_note


def detect_reps_hysteresis(sig, fps=SAMPLE_FPS, low_thr=0.28, high_thr=0.68,
                           min_prom=0.36, min_gap=0.80, lead=0.0):
    """迟滞双阈值状态机检测完整动作完成点（防停顿、防调位置、防起手稳重误计）。"""
    n = len(sig)
    if n < 10:
        return [], np.zeros(n), 0.0

    # 用稳健分位数归一化到 [0, 1]
    lo = float(np.percentile(sig, 8))
    hi = float(np.percentile(sig, 92))
    span = hi - lo
    if span < 1e-4:
        return [], np.zeros(n), 0.0
    s01 = np.clip((sig - lo) / span, 0.0, 1.0)

    # 初始状态判断：如果段首就停在高位（如上斜卧推刚举起准备下放），必须先落入蓄力区才能计第1次
    init_hi = float(np.mean(s01[:min(5, n)])) > 0.62
    state = 'WAIT_RESET' if init_hi else 'ARMED'
    valley_val = float(s01[0])
    peak_i, peak_val = 0, -1.0
    events = []  # (peak_idx, peak_val, prom)

    for i in range(n):
        v = float(s01[i])
        if state == 'WAIT_RESET':
            if v <= low_thr:
                state = 'ARMED'
                valley_val = v
        elif state == 'ARMED':
            if v < valley_val:
                valley_val = v
            if v >= high_thr:
                state = 'PEAK'
                peak_i, peak_val = i, v
        elif state == 'PEAK':
            if v > peak_val:
                peak_i, peak_val = i, v
            # 回落超过阈值则正式确认本次发力峰值（防止顶峰停顿 M 型微抖拆成 2 次）
            if v <= low_thr or (peak_val - v >= 0.32):
                prom = peak_val - valley_val
                if prom >= min_prom:
                    events.append((peak_i, peak_val, prom))
                if v <= low_thr:
                    state = 'ARMED'
                    valley_val = v
                else:
                    state = 'WAIT_RESET'

    # 末尾刚好停在发力顶点时也确认
    if state == 'PEAK':
        prom = peak_val - valley_val
        if peak_val >= 0.75 and prom >= min_prom:
            events.append((peak_i, peak_val, prom))

    # 最小时间间隔合并（保留更高峰）
    filtered = []
    for idx, pv, prom in events:
        t = idx / fps
        if filtered and (t - filtered[-1][0] / fps) < min_gap:
            if pv > filtered[-1][1]:
                filtered[-1] = (idx, pv, prom)
        else:
            filtered.append((idx, pv, prom))

    # 尾端明显异常低峰过滤（例如最后调整位置时勉强碰线）
    if len(filtered) >= 3:
        med_prom = float(np.median([x[2] for x in filtered]))
        filtered = [x for x in filtered if x[2] >= max(min_prom, med_prom * 0.55)]

    beats_rel = []
    for idx, pv, prom in filtered:
        t = max(0.05, idx / fps + lead)
        # 量化到 30fps 整数帧
        t_q = round(round(t * FPS_OUT) / FPS_OUT, 3)
        beats_rel.append(t_q)

    # 计算置信度
    if not filtered:
        conf = 0.0
    else:
        proms = [x[2] for x in filtered]
        prom_sc = min(1.0, float(np.mean(proms)) / 0.72)
        if len(beats_rel) >= 2:
            gaps = np.diff(beats_rel)
            med_g = float(np.median(gaps)) or 1.0
            cv = float(np.std(gaps)) / med_g
            reg_sc = max(0.0, min(1.0, 1.0 - cv * 1.1))
        else:
            reg_sc = 0.55
        conf = round(0.60 * prom_sc + 0.40 * reg_sc, 3)

    return beats_rel, s01, conf


def draw_skeleton(img_bgr, lm2d_frame):
    out = img_bgr.copy()
    h, w = out.shape[:2]
    if not np.isfinite(lm2d_frame[:, 0]).any():
        return out
    for a, b in SKELETON_EDGES:
        if np.isfinite(lm2d_frame[a, 0]) and np.isfinite(lm2d_frame[b, 0]):
            if lm2d_frame[a, 3] > 0.35 and lm2d_frame[b, 3] > 0.35:
                pa = (int(lm2d_frame[a, 0] * w), int(lm2d_frame[a, 1] * h))
                pb = (int(lm2d_frame[b, 0] * w), int(lm2d_frame[b, 1] * h))
                cv2.line(out, pa, pb, (0, 210, 255), 2, cv2.LINE_AA)
    for k in (L_SH, R_SH, L_EL, R_EL, L_WR, R_WR):
        if np.isfinite(lm2d_frame[k, 0]) and lm2d_frame[k, 3] > 0.35:
            p = (int(lm2d_frame[k, 0] * w), int(lm2d_frame[k, 1] * h))
            cv2.circle(out, p, 4, (0, 94, 255), -1, cv2.LINE_AA)
    return out


def render_verify_image(out_png, shot_idx, title, sig_note, s01, beats_rel,
                        frames_rgb, lm2d, fps, low_thr, high_thr, conf):
    """生成「生物力学曲线 + 每次计数 (-0.25s / 0.00s骨骼 / +0.25s) 体检图」。"""
    W_PLOT, H_PLOT = 1080, 250
    plot = np.full((H_PLOT, W_PLOT, 3), 20, np.uint8)
    ml, mr, mt, mb = 48, 24, 38, 30
    pw, ph = W_PLOT - ml - mr, H_PLOT - mt - mb
    n = max(1, len(s01))
    dur = n / fps

    # 标题头
    cv2.putText(plot, f"Shot #{shot_idx}  [{sig_note}]  reps={len(beats_rel)}  conf={conf:.2f}  dur={dur:.1f}s",
                (ml, 24), cv2.FONT_HERSHEY_SIMPLEX, 0.62, (235, 240, 245), 1, cv2.LINE_AA)
    # 坐标框 + 阈值线
    cv2.rectangle(plot, (ml, mt), (ml + pw, mt + ph), (60, 65, 72), 1)
    y_hi = int(mt + (1.0 - high_thr) * ph)
    y_lo = int(mt + (1.0 - low_thr) * ph)
    cv2.line(plot, (ml, y_hi), (ml + pw, y_hi), (0, 120, 255), 1)
    cv2.line(plot, (ml, y_lo), (ml + pw, y_lo), (90, 160, 90), 1)
    cv2.putText(plot, f"HI {high_thr:.2f}", (4, y_hi + 4), cv2.FONT_HERSHEY_SIMPLEX, 0.36, (0, 140, 255), 1)
    cv2.putText(plot, f"LO {low_thr:.2f}", (4, y_lo + 4), cv2.FONT_HERSHEY_SIMPLEX, 0.36, (100, 190, 100), 1)

    # 曲线折线
    pts = []
    for i in range(n):
        x = int(ml + (i / max(1, n - 1)) * pw)
        y = int(mt + (1.0 - float(s01[i])) * ph)
        pts.append((x, y))
    if len(pts) >= 2:
        cv2.polylines(plot, [np.array(pts, np.int32)], False, (120, 255, 160), 2, cv2.LINE_AA)

    # 标记每个 beat
    for bi, bt in enumerate(beats_rel, 1):
        i = int(np.clip(round(bt * fps), 0, n - 1))
        x = int(ml + (i / max(1, n - 1)) * pw)
        y = int(mt + (1.0 - float(s01[i])) * ph)
        cv2.line(plot, (x, mt), (x, mt + ph), (0, 94, 255), 1)
        cv2.circle(plot, (x, y), 6, (0, 94, 255), -1, cv2.LINE_AA)
        cv2.putText(plot, f"#{bi} +{bt:.2f}s", (max(ml, x - 28), mt + ph + 19),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.42, (0, 175, 255), 1, cv2.LINE_AA)

    # 下半区：每次计数 (-0.25s | 0.00s 橙框+骨骼 | +0.25s)，每行排 2 次（共 6 格）
    if not beats_rel:
        os.makedirs(os.path.dirname(os.path.abspath(out_png)), exist_ok=True)
        cv2.imwrite(out_png, plot)
        return

    cell_w, cell_h, head = 180, 240, 22
    pairs_per_row = 2
    rows = int(math.ceil(len(beats_rel) / float(pairs_per_row)))
    grid_h = rows * (cell_h + head)
    canvas = np.full((H_PLOT + grid_h, W_PLOT, 3), 16, np.uint8)
    canvas[:H_PLOT, :W_PLOT] = plot

    offsets = [-0.25, 0.0, 0.25]
    for bi, bt in enumerate(beats_rel):
        r = bi // pairs_per_row
        c_pair = bi % pairs_per_row
        y0 = H_PLOT + r * (cell_h + head)
        for oi, off in enumerate(offsets):
            x0 = (c_pair * 3 + oi) * cell_w
            fi = int(np.clip(round((bt + off) * fps), 0, n - 1))
            bgr = cv2.cvtColor(frames_rgb[fi], cv2.COLOR_RGB2BGR)
            if oi == 1:
                bgr = draw_skeleton(bgr, lm2d[fi])
            fh, fw = bgr.shape[:2]
            sc = min((cell_w - 4) / float(fw), (cell_h - 4) / float(fh))
            nw, nh = max(1, int(fw * sc)), max(1, int(fh * sc))
            resz = cv2.resize(bgr, (nw, nh), interpolation=cv2.INTER_AREA)
            ox = x0 + (cell_w - nw) // 2
            oy = y0 + head + (cell_h - nh) // 2
            canvas[oy:oy + nh, ox:ox + nw] = resz
            if oi == 1:
                cv2.rectangle(canvas, (x0 + 1, y0 + 1), (x0 + cell_w - 2, y0 + head + cell_h - 2), (0, 94, 255), 2)
                lbl = f"#{bi+1} PEAK +{bt:.2f}s"
                col = (0, 165, 255)
            else:
                lbl = f"{off:+.2f}s"
                col = (180, 185, 190)
            cv2.putText(canvas, lbl, (x0 + 6, y0 + 15), cv2.FONT_HERSHEY_SIMPLEX, 0.42, col, 1, cv2.LINE_AA)

    os.makedirs(os.path.dirname(os.path.abspath(out_png)), exist_ok=True)
    cv2.imwrite(out_png, canvas)


def main():
    ap = argparse.ArgumentParser(description='骨骼生物力学动作行程帧级同步引擎')
    ap.add_argument('--video', default=None, help='项目 slug（自动定位 底片_<slug>.mp4 + videos/<slug>.json/rides.json）')
    ap.add_argument('--file', default=None, help='源视频路径')
    ap.add_argument('--rides', default=None, help='rides.json 路径')
    ap.add_argument('--meta', default=None, help='videos/<slug>.json 路径（用于读取动作名与同步信号覆盖）')
    ap.add_argument('--out', default=None, help='输出 reps.json 路径')
    ap.add_argument('--model', default='models/pose_landmarker_full.task', help='MediaPipe Pose .task 模型路径')
    ap.add_argument('--verify', action='store_true', help='输出每镜曲线+骨骼卡点体检图')
    ap.add_argument('--verify-dir', default=None, help='体检图输出目录')
    ap.add_argument('--shots', default=None, help='仅处理指定镜头号（逗号分隔，如 2,5,6）')
    ap.add_argument('--lead', type=float, default=0.0, help='全局微调偏移（秒，如 -0.05 略提前触发）')
    args = ap.parse_args()

    slug = args.video
    meta_path = args.meta or (f'videos/{slug}.json' if slug else None)
    meta = json.load(open(meta_path, encoding='utf-8')) if (meta_path and os.path.exists(meta_path)) else {}
    video_path = args.file or (meta.get('素材', {}).get('视频') if meta else (f'底片_{slug}.mp4' if slug else None))
    rides_path = args.rides or (f'videos/{slug}.rides.json' if slug else None)
    out_path = args.out or (f'videos/{slug}.reps.json' if slug else 'reps_sync.json')
    verify_dir = args.verify_dir or (f'tmp/sync_verify_{slug}' if slug else 'tmp/sync_verify')

    if not video_path or not os.path.exists(video_path):
        raise SystemExit(f'找不到视频: {video_path}')
    if not rides_path or not os.path.exists(rides_path):
        raise SystemExit(f'找不到 rides.json: {rides_path}')
    if not os.path.exists(args.model):
        raise SystemExit(f'找不到 Pose 模型: {args.model}')

    rides = json.load(open(rides_path, encoding='utf-8'))
    shots_meta = {int(k): v for k, v in (meta.get('镜头') or {}).items()}
    only = {int(x) for x in args.shots.split(',')} if args.shots else None

    opts = mp_vision.PoseLandmarkerOptions(
        base_options=mp_python.BaseOptions(model_asset_path=args.model),
        running_mode=mp_vision.RunningMode.VIDEO,
        num_poses=1,
        min_pose_detection_confidence=0.45,
        min_pose_presence_confidence=0.45,
        min_tracking_confidence=0.45,
    )

    shots_out = []
    print(f'== 骨骼帧级同步引擎 {os.path.basename(video_path)} (模型={os.path.basename(args.model)}) ==')
    for sh in rides.get('shots', []):
        idx = int(sh['index'])
        if only and idx not in only:
            continue
        sm = shots_meta.get(idx, {})
        if sm and sm.get('类型') == '展示':
            continue
        title = sm.get('标题') or f'镜头{idx}'
        sig_type = sm.get('同步信号') or infer_signal(title)
        lead = float(sm.get('同步微调', args.lead))
        s, e = float(sh['start']), float(sh['end'])

        frames, w, h = decode_segment_frames(video_path, s, e, fps=SAMPLE_FPS)
        # 每段新建独立 VIDEO-mode landmarker，避免跨镜时间戳与跟踪状态互相污染
        with mp_vision.PoseLandmarker.create_from_options(opts) as landmarker:
            lm2d, lm3d, det_ratio = extract_pose_series(landmarker, frames, fps=SAMPLE_FPS)

        if det_ratio < 0.25:
            print(f'  镜{idx:<2d} {title:<8s} 骨骼检出率过低({det_ratio:.0%})，跳过')
            continue

        sig, amp_metric, min_amp, sig_note = compute_biomech_signal(lm2d, lm3d, sig_type, title=title)
        low_thr = 0.28 if sig_type == 'press_down' else 0.36
        high_thr = 0.68
        if amp_metric < min_amp:
            beats_rel, s01, conf = [], np.zeros(len(sig)), 0.0
        else:
            beats_rel, s01, conf = detect_reps_hysteresis(
                sig, fps=SAMPLE_FPS, low_thr=low_thr, high_thr=high_thr, lead=lead
            )

        beats_abs = [round(round((s + b) * FPS_OUT) / FPS_OUT, 3) for b in beats_rel if 0.05 <= b <= (e - s - 0.05)]
        # 导出实时行程曲线（供 waterCount 模式 B 实时跟随）
        curve = [[round(i / SAMPLE_FPS, 3), round(float(s01[i]), 3)] for i in range(len(s01))]
        shots_out.append({
            'index': idx,
            'shot_index': idx,
            'title': title,
            'signal': sig_note,
            'start': round(s, 3),
            'end': round(e, 3),
            'pose_ratio': round(det_ratio, 3),
            'amp': round(amp_metric, 4),
            'count': len(beats_abs),
            'confidence': conf,
            'needs_review': bool(len(beats_abs) > 0 and (conf < 0.62 or det_ratio < 0.65)),
            'beats': beats_abs,
            'beats_rel': [round(b - s, 3) for b in beats_abs],
            'phase_curve': curve,
        })
        flag = ' [需复核]' if shots_out[-1]['needs_review'] else ''
        rel_str = ', '.join(f'+{b - s:.2f}s' for b in beats_abs)
        print(f'  镜{idx:<2d} {title:<8s} [{sig_note:<16s}] pose={det_ratio:4.0%}  '
              f'{len(beats_abs):2d} 次  conf={conf:.2f}{flag}  → {rel_str}')

        if args.verify:
            v_png = os.path.join(verify_dir, f'shot_{idx:02d}_verify.png')
            render_verify_image(
                v_png, idx, title, sig_note, s01, [b - s for b in beats_abs],
                frames, lm2d, SAMPLE_FPS, low_thr, high_thr, conf,
            )

    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    with open(out_path, 'w', encoding='utf-8') as f:
        json.dump({
            'engine': 'rep_sync_pose_v1',
            'video': os.path.basename(video_path),
            'rides_source': rides_path,
            'sample_fps': SAMPLE_FPS,
            'shots': shots_out,
        }, f, ensure_ascii=False, indent=2)
    print(f'\n→ 写入 {out_path}  (共校准 {len(shots_out)} 个动作镜)')
    if args.verify:
        print(f'→ 体检图已输出至 {verify_dir}')


if __name__ == '__main__':
    main()
