#!/usr/bin/env python3
"""analyze.py — 素材分析：镜头切分 + 完整行程识别

原理
  健身动作在顶点/底点时身体速度≈0，行程中段速度最快。
  画面帧差能量正比于运动速度，因此帧差曲线的「局部极小」= 动作转折点。
  相邻两个转折点 = 半个行程；跨两个转折点 = 一个完整行程（顶点→底点→顶点）。

用法
  python3 analyze.py --video 测试视频_4x3_crop.mp4 --out rides.json

依赖
  仅 ffmpeg + 标准库，无需 PIL/numpy
"""
import argparse
import json
import subprocess

W, H = 48, 36  # 分析分辨率：足够判断运动，且解码极快


def scene_cuts(video, thresh):
    """ffmpeg 场景检测 → 镜头切换点（秒）"""
    p = subprocess.run(
        ['ffmpeg', '-i', video, '-vf', "select='gt(scene,%s)',showinfo" % thresh,
         '-f', 'null', '-'],
        stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, universal_newlines=True)
    cuts = []
    for line in p.stderr.splitlines():
        if 'pts_time:' in line:
            try:
                cuts.append(round(float(line.split('pts_time:')[1].split()[0]), 3))
            except (IndexError, ValueError):
                pass
    return sorted(set(cuts))


def motion_curve(video):
    """逐帧帧差能量（SAD），用于近似「画面运动速度」"""
    raw = subprocess.run(
        ['ffmpeg', '-v', 'error', '-i', video,
         '-vf', 'scale=%d:%d,format=gray' % (W, H), '-f', 'rawvideo', '-'],
        stdout=subprocess.PIPE, check=True).stdout
    n = W * H
    frames = len(raw) // n
    curve, prev = [], None
    for i in range(frames):
        fr = raw[i * n:(i + 1) * n]
        curve.append(0.0 if prev is None else float(sum(abs(a - b) for a, b in zip(fr, prev))))
        prev = fr
    return curve


def smooth(curve, k=5):
    """滑动平均，压掉单帧噪声（人手抖动、压缩噪点）"""
    half = k // 2
    out = []
    for i in range(len(curve)):
        s = curve[max(0, i - half): i + half + 1]
        out.append(sum(s) / len(s))
    return out


def find_turns(curve, fps, a, b, min_gap, edge):
    """在 [a,b) 内找运动能量的局部极小 → 动作转折点（顶点/底点）"""
    i0, i1 = int((a + edge) * fps), int((b - edge) * fps)
    i0, i1 = max(2, i0), min(len(curve) - 2, i1)
    win = max(2, int(0.2 * fps))
    cands = []
    for i in range(i0 + 1, i1):
        ls = curve[max(i0, i - win):i]
        rs = curve[i + 1:min(i1, i + win + 1)]
        if not ls or not rs:
            continue
        if curve[i] <= min(ls) and curve[i] <= min(rs):
            cands.append(i)
    out = []
    for i in cands:
        if out and (i - out[-1]) < min_gap * fps:
            if curve[i] < curve[out[-1]]:
                out[-1] = i
        else:
            out.append(i)
    return out


def pick_beats(tt, s, e, min_rep, max_rep):
    """从转折点序列中挑出「行程完成点」链（waterCount 的进位点）。

    经验回源自镜头 7 的人工标定（4 次进位：32.367/34.633/36.767/38.967）：
      * turns 呈「完成点 / 高位点」交替；两条 parity 链节奏同样均匀，
        纯能量信号无法分辨相位，必须借助剪辑习惯：
        动作完成后要放回收尾再切镜头 → 合法完成链末点后 0.4~1.6s 内
        还会存在一个转折点（放回），而在收缩顶点直接切走的情况罕见；
      * 链内相邻完成点间隔必须 ∈ [min_rep, max_rep]，断裂处截断；
      * 取末点最贴近段尾的子链参与评分。
    返回 (beats, parity)；无法判定时 beats 为空表。
    """
    if len(tt) < 3:
        return [], None
    gaps2 = [tt[i + 2] - tt[i] for i in range(len(tt) - 2)]
    valid = [g for g in gaps2 if min_rep <= g <= max_rep]
    if not valid:
        return [], None
    best_s, best_p, best_c = -1e9, None, []
    for parity in (0, 1):
        chain = tt[parity::2]
        if len(chain) < 2:
            continue
        subs, cur = [], [chain[0]]
        for i in range(1, len(chain)):
            if min_rep <= chain[i] - cur[-1] <= max_rep:
                cur.append(chain[i])
            else:
                subs.append(cur)
                cur = [chain[i]]
        subs.append(cur)
        # 取末点最贴近段尾的子链
        sub = max(subs, key=lambda c: -abs(e - c[-1]))
        if len(sub) < 2:
            continue
        tail = e - sub[-1]
        follower = any(sub[-1] < t <= sub[-1] + 1.6 for t in tt)
        score = (1.0 if follower else 0.0) - abs(tail - 0.6) * 0.3 + len(sub) * 0.05
        if score > best_s:
            best_s, best_p, best_c = score, parity, sub
    return best_c, best_p


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--video', required=True)
    ap.add_argument('--out', default='rides.json')
    ap.add_argument('--fps', type=float, default=30)
    ap.add_argument('--scene', type=float, default=0.22, help='场景检测阈值')
    ap.add_argument('--min-rep', type=float, default=1.6, help='最短完整行程（秒）')
    ap.add_argument('--max-rep', type=float, default=7.0, help='最长完整行程（秒）')
    ap.add_argument('--edge', type=float, default=0.25, help='镜头边界忽略区（秒）')
    ap.add_argument('--turn-gap', type=float, default=0.55, help='两个转折点最小间隔（秒）')
    ap.add_argument('--reps', default=None, help='reps.py 产出的 JSON，按 shot_index 覆盖 beats')
    a = ap.parse_args()

    fps = a.fps
    cuts = scene_cuts(a.video, a.scene)
    curve = smooth(motion_curve(a.video))
    dur = len(curve) / fps
    print('镜头切点:', cuts)
    print('总帧数 %d  时长 %.2fs' % (len(curve), dur))

    bounds = [0.0] + cuts + [dur]
    shots = []
    for k in range(len(bounds) - 1):
        s, e = bounds[k], bounds[k + 1]
        if e - s < 1.0:
            continue
        turns = find_turns(curve, fps, s, e, a.turn_gap, a.edge)
        tt = [round(i / fps, 3) for i in turns]
        reps = []
        for j in range(0, len(tt) - 2, 2):
            r0, r1 = tt[j], tt[j + 2]
            if a.min_rep <= r1 - r0 <= a.max_rep:
                reps.append([r0, r1])
        beats, phase = pick_beats(tt, s, e, a.min_rep, a.max_rep)
        shots.append({
            'index': k + 1,
            'start': round(s, 3),
            'end': round(e, 3),
            'duration': round(e - s, 3),
            'turns': tt,
            'reps': reps,
            'beats': [round(b, 3) for b in beats],
            'phase': phase,
        })
        print('镜头%-2d %6.2f→%6.2f (%.2fs)  转折点%2d  完整行程%2d  beats=%s(phase=%s)'
              % (k + 1, s, e, e - s, len(tt), len(reps), [round(b, 2) for b in beats], phase))

    out = {'video': a.video, 'fps': fps, 'duration': round(dur, 3),
           'scene_cuts': cuts, 'shots': shots}
    if a.reps:
        import os
        if not os.path.exists(a.reps):
            raise SystemExit('找不到 reps 文件：%s' % a.reps)
        rj = json.load(open(a.reps, encoding='utf-8'))
        by_idx = {}
        if rj.get('shot_index') is not None:
            by_idx[rj['shot_index']] = rj.get('beats') or []
        for x in rj.get('shots', []):
            by_idx[x.get('index') or x.get('shot_index')] = x.get('beats') or []
        for sh in shots:
            if sh['index'] in by_idx and by_idx[sh['index']]:
                sh['beats'] = [round(float(b), 3) for b in by_idx[sh['index']]]
                print('镜头%-2d 用 reps 的 %d 个行程点' % (sh['index'], len(sh['beats'])))
    with open(a.out, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, indent=2)
    print('→ 写入', a.out)


if __name__ == '__main__':
    main()