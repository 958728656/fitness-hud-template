#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
assemble.py — 从「健身拍摄目录」一步拼装成片底片 + 精准时间轴 + 联系表 + 方案骨架。

解决「多条零散手机素材 → 统一底片 + 精准 beats + 方案确认」的端到端入口闭环：
  1) 扫描目录下所有视频（自然排序或按拍摄时间），探测规格与音轨；
  2) 调用 reps.py 自动识别动作段/展示段，按完整行程边界去废头尾（不切半次），
     支持 --max-reps N 统一裁剪每组次数；
  3) 可选 --hook：从各动作爆发中点抽取 0.65s 片段（可吸附 BGM 强拍）拼成开场高能快闪；
  4) 统一归一化（1920x1080 / 30fps CFR / yuv420p / 48kHz 立体声 / 默认 blur-pad 去黑边）并拼接为 底片_<slug>.mp4；
  5) 精准生成 videos/<slug>.assembly.json + videos/<slug>.rides.json（零场景切分误差、片段级 beats 偏移映射）+ beats.json；
  6) 自动抽取每镜 3x3 联系表并生成 videos/<slug>.plan.md 方案骨架，等待人工/AI 填文案并确认后再 build/render。

用法：
  python tools/assemble.py --dir E:\\素材\\今天练背 --slug back2 --bgm 音乐_2min.wav --hook
  python tools/assemble.py --dir E:\\素材\\今天练背 --slug back2 --max-reps 6 --fit blur
  python tools/assemble.py --dir E:\\素材\\今天练背 --slug back2 --dry-run
"""
import argparse
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile

import cv2
import numpy as np

# 允许直接复用同目录下的 reps.py
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import reps as reps_mod  # noqa: E402

VIDEO_EXTS = {'.mp4', '.mov', '.mkv', '.webm', '.m4v', '.avi'}
AUDIO_EXTS = {'.wav', '.mp3', '.m4a', '.flac', '.aac'}
POSE_HINTS = re.compile(r'(intro|open|outro|end|show|pose|title|hook|开场|收尾|展示|片头|片尾|封面)', re.I)

DEFAULT_RIGHT3 = ('sweepRing', 'eqGrid', 'ringScan', 'ringBeat')
DEFAULT_LEFT_POOL = [
    ('slideInSkew', 'handWrite', 'slideInSkew', 'eqBounce'),
    ('slideIn', 'glitch', 'fadeSwap', 'staggerFill'),
    ('slideInSkew', 'staggerFill', 'slideInSkew', 'eqBounce'),
    ('slideIn', 'shakeIn', 'fadeSwap', 'staggerFill'),
]


def nat_key(s):
    return [int(t) if t.isdigit() else t.lower() for t in re.split(r'(\d+)', os.path.basename(s))]


def run_cmd(cmd, check=True):
    p = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if check and p.returncode != 0:
        err = p.stderr.decode('utf-8', 'ignore')[-1200:]
        raise RuntimeError(f"命令失败 ({p.returncode}): {' '.join(cmd[:6])}...\n{err}")
    return p


def probe_media(path):
    p = run_cmd([
        'ffprobe', '-v', 'error', '-print_format', 'json',
        '-show_format', '-show_streams', path,
    ])
    j = json.loads(p.stdout.decode('utf-8', 'ignore'))
    v = next((s for s in j.get('streams', []) if s.get('codec_type') == 'video'), None)
    a = next((s for s in j.get('streams', []) if s.get('codec_type') == 'audio'), None)
    if not v:
        raise RuntimeError(f'无视频流: {path}')
    num, den = (v.get('r_frame_rate') or '30/1').split('/')
    fps = float(num) / float(den or 1)
    # 处理手机竖拍 rotation 元数据
    rot = 0
    for sd in v.get('side_data_list') or []:
        if 'rotation' in sd:
            rot = abs(int(round(float(sd['rotation']))))
    w, h = int(v['width']), int(v['height'])
    if rot in (90, 270):
        w, h = h, w
    nb_frames = int(v.get('nb_frames') or 0)
    dur = float(j.get('format', {}).get('duration') or 0.0)
    return {
        'width': w, 'height': h, 'fps': round(fps, 3),
        'duration': dur, 'nb_frames': nb_frames, 'has_audio': a is not None,
    }


def analyze_bgm_beats(audio_path):
    if not audio_path or not os.path.exists(audio_path):
        return None
    try:
        import librosa
        y, sr = librosa.load(audio_path, sr=22050, mono=True)
        tempo, beats = librosa.beat.beat_track(y=y, sr=sr, units='time', trim=False)
        return {
            'bpm': round(float(np.atleast_1d(tempo)[0]), 2),
            'beats': [round(float(b), 3) for b in beats],
            'source': os.path.basename(audio_path),
        }
    except Exception as e:
        print(f'[warn] BGM 节拍分析跳过: {e}')
        return None


def make_video_filter(src_w, src_h, W, H, fit, fps):
    same_aspect = src_w > 0 and src_h > 0 and abs((src_w / src_h) - (W / H)) < 0.025
    if same_aspect:
        vf = f"fps={fps},scale={W}:{H},setsar=1,format=yuv420p"
    elif fit == 'crop':
        vf = f"fps={fps},scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H},setsar=1,format=yuv420p"
    elif fit == 'pad':
        vf = f"fps={fps},scale={W}:{H}:force_original_aspect_ratio=decrease,pad={W}:{H}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,format=yuv420p"
    else:
        vf = (
            f"fps={fps},split[b1][b2];"
            f"[b1]scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H},"
            f"gblur=sigma=24,eq=brightness=-0.12:saturation=0.85[bg];"
            f"[b2]scale={W}:{H}:force_original_aspect_ratio=decrease[fg];"
            f"[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1,format=yuv420p"
        )
    return vf


def encode_segment(src_path, t_in, n_frames, out_path, src_info, W, H, fps, fit, flash_in=False):
    """将单段素材归一化编码为统一规格的 MP4（精确帧数 + 48kHz 立体声）。"""
    dur = n_frames / float(fps)
    vf = make_video_filter(src_info['width'], src_info['height'], W, H, fit, fps)
    if flash_in:
        vf = f"{vf},fade=t=in:st=0:d=0.08:color=white"

    cmd = ['ffmpeg', '-y', '-v', 'error', '-ss', f'{t_in:.4f}', '-t', f'{dur + 0.12:.4f}', '-i', src_path]
    if src_info['has_audio']:
        af = f"aformat=sample_rates=48000:channel_layouts=stereo,atrim=0:{dur:.4f},asetpts=PTS-STARTPTS"
        if ';' in vf:
            fc = f"[0:v]{vf}[vout];[0:a]{af}[aout]"
        else:
            fc = f"[0:v]{vf}[vout];[0:a]{af}[aout]"
    else:
        cmd += ['-f', 'lavfi', '-t', f'{dur:.4f}', '-i', 'anullsrc=r=48000:cl=stereo']
        fc = f"[0:v]{vf}[vout];[1:a]aformat=sample_rates=48000:channel_layouts=stereo,atrim=0:{dur:.4f}[aout]"

    cmd += [
        '-filter_complex', fc,
        '-map', '[vout]', '-map', '[aout]',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p',
        '-frames:v', str(n_frames),
        '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2',
        '-shortest', out_path,
    ]
    run_cmd(cmd)


def build_contact_sheet(video_path, start, end, out_png, label_prefix, cols=3, rows=3):
    """为单个镜头生成 3x3 联系表，供 AI/人工快速看清完整行程与器械。"""
    n = cols * rows
    dur = max(0.2, end - start)
    cell_w, cell_h, head = 426, 240, 24
    sheet = np.full((rows * (cell_h + head), cols * cell_w, 3), 18, np.uint8)
    for i in range(n):
        t = start + dur * (i + 0.5) / n
        p = subprocess.run([
            'ffmpeg', '-v', 'error', '-ss', f'{t:.3f}', '-i', video_path,
            '-frames:v', '1', '-vf', f'scale={cell_w}:{cell_h}:force_original_aspect_ratio=decrease',
            '-f', 'image2pipe', '-vcodec', 'mjpeg', '-',
        ], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        if not p.stdout:
            continue
        img = cv2.imdecode(np.frombuffer(p.stdout, np.uint8), cv2.IMREAD_COLOR)
        if img is None:
            continue
        r, c = i // cols, i % cols
        x, y = c * cell_w, r * (cell_h + head)
        ih, iw = img.shape[:2]
        ox, oy = x + (cell_w - iw) // 2, y + head + (cell_h - ih) // 2
        sheet[oy:oy + ih, ox:ox + iw] = img
        txt = f"{label_prefix}  +{t - start:4.1f}s ({t:5.1f}s)"
        cv2.putText(sheet, txt, (x + 6, y + 17), cv2.FONT_HERSHEY_SIMPLEX, 0.48, (140, 255, 160), 1, cv2.LINE_AA)
    os.makedirs(os.path.dirname(out_png), exist_ok=True)
    cv2.imwrite(out_png, sheet)


def write_plan_skeleton(plan_path, slug, out_video, bgm_name, shots, total_dur, sheets_dir):
    """生成符合 docs/使用说明书.md 第 4 节规范的方案表骨架，待 AI 读联系表填文案并确认。"""
    action_cnt = sum(1 for s in shots if s['kind'] == '动作')
    lines = [
        f"# {slug} 视频方案（草稿 · 待确认）",
        "",
        "> 由 `tools/assemble.py` 自动拼装并生成骨架。请结合联系表确认/补充动作名、肌群、要点、对比与金句。",
        "> **铁律：方案未确认前，不写 `videos/{slug}.json`、不 build、不渲染全片。**".format(slug=slug),
        "",
        "## 1. 视频信息",
        "",
        f"- **slug**：`{slug}`",
        f"- **成片底片**：`{os.path.basename(out_video)}`（{total_dur:.2f}s / {round(total_dur * 30)} 帧）",
        f"- **镜头数**：{len(shots)} 段（其中动作段 {action_cnt} 个）",
        f"- **BGM**：`{bgm_name or '未指定'}`",
        f"- **联系表目录**：`{sheets_dir}`",
        "",
        "## 2. 逐镜方案表",
        "",
        "| 段 | 时间 | 类型 | 源素材 | 动作名 / 标题 | 副标 / 肌群 | 次数(置信度) | 要点（3 条） | 对比 | 金句（时间） | 建议动效 |",
        "|---|---|---|---|---|---|---|---|---|---|---|",
    ]
    act_ord = 0
    for seg_i, sh in enumerate(shots):
        t_str = f"{sh['start']:.2f}–{sh['end']:.2f}"
        src_name = sh.get('source_label') or os.path.basename(sh.get('source', ''))
        if sh['kind'] == '展示':
            if seg_i == 0:
                title = "【待填：开场企划名】"
                sub = f"{action_cnt} 个动作"
                fx_txt = "左二=staggerFill；动作名单=fadeSwap（右侧单列）"
            elif seg_i == len(shots) - 1:
                title = "练完收工"
                sub = f"{action_cnt} 动作"
                fx_txt = "左二=staggerFill；总结卡=summaryCard（右侧战报）"
            else:
                title = "【待填：章节标题】"
                sub = "—"
                fx_txt = "左二=staggerFill"
            lines.append(f"| {seg_i} | {t_str} | 展示 | {src_name} | {title} | {sub} | — | — | — | 【待填】 | {fx_txt} |")
        else:
            l1, l2, l3, l4 = DEFAULT_LEFT_POOL[act_ord % len(DEFAULT_LEFT_POOL)]
            r3 = DEFAULT_RIGHT3[act_ord % len(DEFAULT_RIGHT3)]
            act_ord += 1
            flag = "⚠️" if sh.get('needs_review') else ""
            cnt_txt = f"{len(sh['beats'])}次 ({sh.get('confidence', 0):.2f}{flag})"
            fx_txt = f"左上={l1}；左二={l2}；左三={l3}；左四={l4}；右三={r3}"
            lines.append(
                f"| {seg_i} | {t_str} | 动作 | {src_name} | 【待填动作名】 | 【待填肌群】 | {cnt_txt} | "
                f"【要点1；要点2；要点3】 | 【错 / 对】 | 【金句1(0.5)；金句2(2.8)；…】 | {fx_txt} |"
            )
    lines += [
        "",
        "## 3. 待你拍板",
        "",
        "1. 动作名与训练部位是否准确？",
        "2. 标 ⚠️ 的镜头计数次数是否需要增删？",
        "3. 强调色 / 风格皮肤是否保持默认荧光绿（`#c6ff00`）？",
        "4. 确认后请回复「可以 / 按这版生成配置」。",
        "",
    ]
    os.makedirs(os.path.dirname(os.path.abspath(plan_path)), exist_ok=True)
    with open(plan_path, 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines))


def parse_canvas(s):
    m = re.match(r'^(\d+)\s*[xX×]\s*(\d+)$', s.strip())
    if not m:
        raise SystemExit(f'画布格式无效: {s}（例：1920x1080）')
    return int(m.group(1)), int(m.group(2))


def main():
    ap = argparse.ArgumentParser(description='从健身视频目录自动剪辑拼装底片并生成 rides/assembly/plan 骨架')
    ap.add_argument('--dir', required=True, help='包含原始健身视频的目录')
    ap.add_argument('--slug', required=True, help='项目标识（例：back2）')
    ap.add_argument('--bgm', default=None, help='BGM 音频路径（默认自动扫描目录内音频）')
    ap.add_argument('--out', default=None, help='输出底片路径（默认 底片_<slug>.mp4）')
    ap.add_argument('--canvas', default='1920x1080', help='目标画布（默认 1920x1080）')
    ap.add_argument('--fps', type=int, default=30, help='目标帧率（默认 30 CFR）')
    ap.add_argument('--fit', choices=['blur', 'pad', 'crop'], default='blur', help='非 16:9 适配模式（默认 blur 去黑边）')
    ap.add_argument('--sort', choices=['name', 'mtime'], default='name', help='目录视频排序方式')
    ap.add_argument('--trim', dest='trim', action='store_true', default=True, help='按行程边界自动去废头尾（默认开）')
    ap.add_argument('--no-trim', dest='trim', action='store_false')
    ap.add_argument('--max-reps', type=int, default=None, help='每组动作最多保留几次（例：6；按第 N 次结束点裁剪）')
    ap.add_argument('--lead-in', type=float, default=0.55, help='第一下动作前保留缓冲秒数')
    ap.add_argument('--lead-out', type=float, default=0.65, help='最后一下动作后保留缓冲秒数')
    ap.add_argument('--hook', action='store_true', help='自动在最前生成 3–4 秒高能鼓点 Hook 快闪段')
    ap.add_argument('--hook-clips', type=int, default=4, help='Hook 最多抽取几个动作镜头（默认 4）')
    ap.add_argument('--plan', dest='plan', action='store_true', default=True, help='自动生成联系表与 plan.md 骨架')
    ap.add_argument('--no-plan', dest='plan', action='store_false')
    ap.add_argument('--dry-run', action='store_true', help='仅分析目录和裁剪规划，不执行视频编码')
    args = ap.parse_args()

    if not os.path.isdir(args.dir):
        raise SystemExit(f'目录不存在: {args.dir}')

    W, H = parse_canvas(args.canvas)
    fps = args.fps
    slug = args.slug
    out_video = args.out or f'底片_{slug}.mp4'

    # 1. 扫描目录视频与音频
    entries = [os.path.join(args.dir, f) for f in os.listdir(args.dir)]
    videos = [p for p in entries if os.path.isfile(p) and os.path.splitext(p)[1].lower() in VIDEO_EXTS]
    if not videos:
        raise SystemExit(f'目录里没有找到视频文件: {args.dir}')
    if args.sort == 'mtime':
        videos.sort(key=lambda p: os.path.getmtime(p))
    else:
        videos.sort(key=nat_key)

    bgm_path = args.bgm
    if not bgm_path:
        audios = sorted([p for p in entries if os.path.isfile(p) and os.path.splitext(p)[1].lower() in AUDIO_EXTS], key=nat_key)
        if audios:
            bgm_path = audios[0]
            print(f'[auto] 发现目录内音频作 BGM: {bgm_path}')

    bgm_info = analyze_bgm_beats(bgm_path) if bgm_path else None
    if bgm_info and not args.dry_run:
        os.makedirs('videos', exist_ok=True)
        beats_out = f'videos/{slug}.beats.json'
        with open(beats_out, 'w', encoding='utf-8') as f:
            json.dump(bgm_info, f, ensure_ascii=False, indent=1)
        print(f'[bgm] bpm={bgm_info["bpm"]}  beats={len(bgm_info["beats"])} → {beats_out}')

    # 2. 分析每条素材：规格 + reps 周期 + 裁剪区间规划
    print(f'\n[1/4] 扫描 {len(videos)} 条视频并检测动作行程 ...')
    planned = []
    for idx, vp in enumerate(videos, 1):
        info = probe_media(vp)
        name = os.path.basename(vp)
        is_pose_hint = bool(POSE_HINTS.search(os.path.splitext(name)[0]))
        rep_res = None
        main_set = []
        if not is_pose_hint and info['duration'] >= 3.5:
            rep_res = reps_mod.analyze(vp)
            sets = rep_res.get('sets') or []
            main_set = max(sets, key=len) if sets else []
        is_action = (not is_pose_hint) and len(main_set) >= 2 and (rep_res.get('confidence', 0) >= 0.42)

        t_in, t_out = 0.0, info['duration']
        beats_local = []
        conf = rep_res.get('confidence', 0.0) if rep_res else 0.0
        if is_action:
            if args.max_reps and len(main_set) > args.max_reps:
                main_set = main_set[:args.max_reps]
            if args.trim:
                t_in = max(0.0, main_set[0]['start'] - args.lead_in)
                t_out = min(info['duration'], main_set[-1]['end'] + args.lead_out)
            beats_local = [round(r['mid'] - t_in, 3) for r in main_set if t_in <= r['mid'] <= t_out]

        n_frames = max(fps, int(round((t_out - t_in) * fps)))
        dur_quant = round(n_frames / float(fps), 3)
        kind = '动作' if is_action else '展示'
        planned.append({
            'source': os.path.abspath(vp),
            'source_label': name,
            'info': info,
            'kind': kind,
            't_in': round(t_in, 3),
            't_out': round(t_in + dur_quant, 3),
            'n_frames': n_frames,
            'dur': dur_quant,
            'beats_local': beats_local,
            'main_set': main_set,
            'confidence': conf,
            'needs_review': bool(is_action and conf < 0.62),
        })
        trim_note = f"裁 {t_in:.1f}–{t_in + dur_quant:.1f}s (原 {info['duration']:.1f}s)" if (t_in > 0.1 or dur_quant < info['duration'] - 0.3) else f"全长 {dur_quant:.1f}s"
        print(f"  [{idx:02d}] {name:<24s} {info['width']}x{info['height']}  {kind}  "
              f"{trim_note:<26s} reps={len(beats_local)} conf={conf:.2f}")

    # 3. 规划可选开场 Hook 快剪（从动作段爆发中点抽取短镜头）
    hook_plan = []
    if args.hook:
        action_clips = [p for p in planned if p['kind'] == '动作' and p['main_set']]
        picks = action_clips[:args.hook_clips]
        if picks:
            # 若有 BGM 拍点，用相邻强拍间隔做每切时长（默认 0.65s = 20帧）
            beat_step = 0.65
            if bgm_info and len(bgm_info['beats']) >= 2:
                gaps = np.diff(bgm_info['beats'][:12])
                med_gap = float(np.median(gaps))
                beat_step = max(0.45, min(0.95, med_gap))
            step_frames = max(12, int(round(beat_step * fps)))
            for k, ac in enumerate(picks):
                # 取第 2 下（或中间那一下）的发力中点
                rep_mid = ac['main_set'][min(1, len(ac['main_set']) - 1)]['mid']
                h_in = max(0.0, min(ac['info']['duration'] - step_frames / fps, rep_mid - (step_frames / fps) * 0.5))
                hook_plan.append({
                    'source': ac['source'],
                    'source_label': f"HOOK/{ac['source_label']}",
                    'info': ac['info'],
                    't_in': round(h_in, 3),
                    'n_frames': step_frames,
                    'flash_in': k > 0,
                })
            print(f"\n[hook] 已规划开场快闪：{len(hook_plan)} 切 × {step_frames} 帧 = {len(hook_plan) * step_frames / fps:.2f}s")

    if args.dry_run:
        print('\n[dry-run] 仅预览规划，未执行编码。去掉 --dry-run 即正式拼装。')
        return

    # 4. 归一化编码各片段并拼接
    print(f'\n[2/4] 归一化编码并拼接 → {out_video} (画布 {W}×{H} / {fps}fps / fit={args.fit}) ...')
    tmp_dir = tempfile.mkdtemp(prefix=f'assemble_{slug}_')
    concat_files = []
    shots_out = []
    assembly_clips = []
    cur_frame = 0
    shot_idx = 1

    try:
        # 4a. 开场 Hook 合并为第 1 镜（展示段）
        if hook_plan:
            hook_start_f = cur_frame
            hook_sub_files = []
            for k, hp in enumerate(hook_plan):
                seg_file = os.path.join(tmp_dir, f'hook_{k:02d}.mp4')
                encode_segment(hp['source'], hp['t_in'], hp['n_frames'], seg_file,
                               hp['info'], W, H, fps, args.fit, flash_in=hp['flash_in'])
                hook_sub_files.append(seg_file)
                concat_files.append(seg_file)
                cur_frame += hp['n_frames']
            s_sec = round(hook_start_f / float(fps), 3)
            e_sec = round(cur_frame / float(fps), 3)
            shots_out.append({
                'index': shot_idx, 'start': s_sec, 'end': e_sec,
                'duration': round(e_sec - s_sec, 3),
                'kind': '展示', 'beats': [], 'confidence': 1.0, 'needs_review': False,
                'source_label': f'自动开场Hook({len(hook_plan)}切)',
            })
            assembly_clips.append({
                'shot': shot_idx, 'kind': '展示', 'hook': True,
                'sources': [h['source'] for h in hook_plan],
                'start': s_sec, 'end': e_sec,
            })
            shot_idx += 1

        # 4b. 正式各镜头
        for k, pl in enumerate(planned):
            seg_file = os.path.join(tmp_dir, f'clip_{k:02d}.mp4')
            print(f"  编码 [{k + 1}/{len(planned)}] {pl['source_label']} ({pl['n_frames']} 帧) ...")
            encode_segment(pl['source'], pl['t_in'], pl['n_frames'], seg_file,
                           pl['info'], W, H, fps, args.fit, flash_in=False)
            concat_files.append(seg_file)
            s_sec = round(cur_frame / float(fps), 3)
            cur_frame += pl['n_frames']
            e_sec = round(cur_frame / float(fps), 3)
            beats_global = [round(s_sec + b, 3) for b in pl['beats_local'] if 0.05 <= b <= (e_sec - s_sec - 0.05)]
            shots_out.append({
                'index': shot_idx, 'start': s_sec, 'end': e_sec,
                'duration': round(e_sec - s_sec, 3),
                'kind': pl['kind'],
                'beats': beats_global,
                'confidence': pl['confidence'],
                'needs_review': pl['needs_review'],
                'source': pl['source'],
                'source_label': pl['source_label'],
            })
            assembly_clips.append({
                'shot': shot_idx, 'kind': pl['kind'],
                'file': pl['source'], 'in': pl['t_in'], 'out': pl['t_out'],
                'start': s_sec, 'end': e_sec, 'reps': len(beats_global),
                'confidence': pl['confidence'],
            })
            shot_idx += 1

        # 4c. 无损 concat demuxer 拼接
        list_txt = os.path.join(tmp_dir, 'concat.txt')
        with open(list_txt, 'w', encoding='utf-8') as f:
            for cf in concat_files:
                safe = cf.replace('\\', '/').replace("'", "'\\''")
                f.write(f"file '{safe}'\n")
        run_cmd([
            'ffmpeg', '-y', '-v', 'error', '-f', 'concat', '-safe', '0',
            '-i', list_txt, '-c', 'copy', '-movflags', '+faststart', out_video,
        ])
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)

    total_dur = round(cur_frame / float(fps), 3)

    # 5. 写入 assembly.json 与 rides.json
    os.makedirs('videos', exist_ok=True)
    assembly_path = f'videos/{slug}.assembly.json'
    rides_path = f'videos/{slug}.rides.json'
    with open(assembly_path, 'w', encoding='utf-8') as f:
        json.dump({
            'slug': slug, 'output': out_video,
            'canvas': {'w': W, 'h': H, 'fps': fps, 'fit': args.fit},
            'bgm': bgm_path, 'duration': total_dur, 'frames': cur_frame,
            'clips': assembly_clips,
        }, f, ensure_ascii=False, indent=2)

    rides_shots = [{
        'index': sh['index'], 'start': sh['start'], 'end': sh['end'],
        'duration': sh['duration'], 'beats': sh['beats'],
        'confidence': sh['confidence'], 'needs_review': sh['needs_review'],
    } for sh in shots_out]
    with open(rides_path, 'w', encoding='utf-8') as f:
        json.dump({
            'video': out_video, 'fps': fps, 'duration': total_dur,
            'source': 'assemble.py', 'shots': rides_shots,
        }, f, ensure_ascii=False, indent=2)
    print(f'[3/4] 写入 {assembly_path} + {rides_path}  (总时长 {total_dur:.2f}s / {cur_frame} 帧)')

    # 6. 生成联系表 + plan.md 方案骨架
    if args.plan:
        sheets_dir = os.path.join('tmp', f'ingest_{slug}', 'sheets')
        print(f'[4/4] 生成 {len(shots_out)} 张 3×3 联系表 → {sheets_dir} ...')
        for sh in shots_out:
            png = os.path.join(sheets_dir, f"shot_{sh['index']:02d}.png")
            build_contact_sheet(out_video, sh['start'], sh['end'], png, f"S{sh['index']:02d}")
        plan_path = f'videos/{slug}.plan.md'
        write_plan_skeleton(plan_path, slug, out_video, os.path.basename(bgm_path) if bgm_path else None,
                            shots_out, total_dur, sheets_dir)
        print(f'      方案骨架 → {plan_path}')
        print(f'\n完成！下一步：读 {sheets_dir} 联系表补全 {plan_path} 并请用户确认。')


if __name__ == '__main__':
    main()
