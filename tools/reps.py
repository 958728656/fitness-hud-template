#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
reps.py — 从素材里找「完整行程」（灰度周期自相似检测，独立于任何剪辑软件）。

原理（不需要骨骼点）：
  一次完整动作 ≈ 起点和终点姿势相似，中间姿势明显不同。
  10fps 抽帧 → 灰度归一化 → 两两相关系数；
  从当前帧找「首个显著回正峰值、且中间明显不同」的最近帧 = 这一下的终点；
  从终点继续往后找，连成整组每一次。

升级特性（v2）：
  1) 首个局域峰优先（first-peak）：放心支持 0.5s–5.5s（快拉/大重量慢离心深蹲硬拉通吃），
     不会把两次 1.8s 动作误合并成一次 3.6s；
  2) 自动输出 confidence（0~1）和 needs_review 标记，低置信度提醒人工复核；
  3) 支持 --rides videos/<slug>.rides.json 批量模式：一次性扫描全片所有镜头，
     输出 build.py --use-reps 可直接消费的 shots 列表。

用法：
  # 单段/单文件
  python tools/reps.py --file 底片_652.mp4 --verbose
  python tools/reps.py --file 底片_push5.mp4 --start 5.87 --end 17.27 --shot 2 --out videos/push5.reps.json

  # 全片批量（按 rides.json 遍历所有镜头）
  python tools/reps.py --file 底片_push5.mp4 --rides videos/push5.rides.json --out videos/push5.reps.json
"""
import argparse
import json
import os
import re
import subprocess

import numpy as np

SAMPLE_FPS = 10.0
GW, GH = 90, 160


def _run(cmd):
    return subprocess.run(cmd, capture_output=True, text=True)


def probe(path):
    out = _run(["ffprobe", "-v", "error", "-select_streams", "v:0",
                "-show_entries", "stream=width,height,r_frame_rate",
                "-show_entries", "format=duration", "-of", "json", path]).stdout
    j = json.loads(out)
    dur = float(j["format"]["duration"])
    num, den = j["streams"][0]["r_frame_rate"].split("/")
    return dur, float(num) / float(den or 1), int(j["streams"][0]["width"]), int(j["streams"][0]["height"])


def detect_crop(path, t0=0.0):
    """用 cropdetect 找有效画面；没有黑边时返回全画幅。"""
    cmd = ["ffmpeg", "-nostdin", "-hide_banner"]
    if t0 > 0:
        cmd += ["-ss", f"{t0:.3f}"]
    cmd += ["-i", path, "-t", "1", "-vf", "cropdetect=24:2:0", "-f", "null", "-"]
    p = _run(cmd)
    text = (p.stderr or "") + (p.stdout or "")
    hits = re.findall(r"crop=(\d+):(\d+):(\d+):(\d+)", text)
    if not hits:
        return None
    w, h, x, y = map(int, hits[-1])
    return w, h, x, y


def read_gray(path, crop=None, fps=SAMPLE_FPS, t0=0.0, t1=None):
    vf = f"fps={fps},scale={GW}:{GH}:flags=area,format=gray"
    if crop:
        w, h, x, y = crop
        vf = f"crop={w}:{h}:{x}:{y}," + vf
    cmd = ["ffmpeg", "-nostdin", "-v", "error"]
    if t0 > 0:
        cmd += ["-ss", f"{t0:.3f}"]
    if t1 is not None and t1 > t0:
        cmd += ["-t", f"{t1 - t0:.3f}"]
    cmd += ["-i", path, "-an", "-vf", vf, "-f", "rawvideo", "-"]
    p = subprocess.run(cmd, capture_output=True, check=True)
    n = len(p.stdout) // (GW * GH)
    return np.frombuffer(p.stdout[: n * GW * GH], dtype=np.uint8).reshape(n, GH, GW).astype(np.float32)


def normalize(F):
    n = F.shape[0]
    X = F.reshape(n, -1)
    X = X - X.mean(axis=1, keepdims=True)
    return X / (X.std(axis=1, keepdims=True) + 1e-6)


def chain_cycles(X, min_s=5, max_s=55, sim_thr=0.74, dip_thr=0.025, t_offset=0.0):
    """寻找完整动作周期链：优先取首个满足显著回正且中段有明显变化的局部峰，
    兼容 0.6s 快节奏动作和 5.5s 大重量慢离心，避免把 2 次快动作误并成 1 次。"""
    n = X.shape[0]
    if n <= min_s + 2:
        return []
    C = (X @ X.T) / X.shape[1]
    cycles = []
    i = 0
    while i < n - min_s:
        lo = i + min_s
        hi = min(n - 1, i + max_s)
        seg = C[i, lo: hi + 1]
        if seg.size < 3:
            break
        # 优先寻找首个显著局部极大值，避免跳过第一次回正而命中双倍周期
        chosen = None
        for k in range(1, len(seg) - 1):
            val = float(seg[k])
            if val >= sim_thr and val >= seg[k - 1] and val >= seg[k + 1]:
                j_cand = lo + k
                mid = C[i, i + 3: max(i + 4, j_cand - 2)]
                dip_val = float(mid.min()) if mid.size else 1.0
                if dip_val <= val - dip_thr:
                    chosen = (j_cand, val, dip_val)
                    break
        # 若窗口边界恰好是最高峰且无内部局域峰，回退到窗口内 argmax
        if chosen is None:
            j_cand = lo + int(np.argmax(seg))
            val = float(seg.max())
            mid = C[i, i + 3: max(i + 4, j_cand - 2)]
            dip_val = float(mid.min()) if mid.size else 1.0
            if val >= sim_thr and dip_val <= val - dip_thr:
                chosen = (j_cand, val, dip_val)
        if chosen is not None:
            j, sim, dip_min = chosen
            cycles.append({
                "start": round(t_offset + i / SAMPLE_FPS, 3),
                "mid": round(t_offset + (i + j) / 2.0 / SAMPLE_FPS, 3),
                "end": round(t_offset + j / SAMPLE_FPS, 3),
                "dur": round((j - i) / SAMPLE_FPS, 3),
                "sim": round(sim, 4),
                "dip": round(1.0 - dip_min, 4),
            })
            i = j
        else:
            i += 1
    return cycles


def group_sets(cycles):
    sets = []
    for r in cycles:
        if not sets:
            sets.append([r])
            continue
        g = sets[-1]
        gap = r["start"] - g[-1]["end"]
        med = float(np.median([x["dur"] for x in g]))
        if gap <= max(2.2, med * 1.25) and abs(r["dur"] - med) <= max(0.55 * med, 0.5):
            g.append(r)
        else:
            sets.append([r])
    return sets


def calc_confidence(cycles):
    """综合相关性、中段动作幅度、周期一致性输出 0~1 置信度。"""
    if not cycles:
        return 0.0
    sims = [c["sim"] for c in cycles]
    dips = [c["dip"] for c in cycles]
    durs = [c["dur"] for c in cycles]
    sim_score = max(0.0, min(1.0, (float(np.mean(sims)) - 0.65) / 0.30))
    dip_score = max(0.0, min(1.0, float(np.mean(dips)) / 0.14))
    if len(durs) >= 2:
        med = float(np.median(durs)) or 1.0
        cv = float(np.std(durs)) / med
        reg_score = max(0.0, min(1.0, 1.0 - cv * 1.4))
    else:
        reg_score = 0.45
    conf = 0.40 * sim_score + 0.30 * dip_score + 0.30 * reg_score
    return round(float(conf), 3)


def analyze_frames(frames, t_offset=0.0, **kw):
    if frames.shape[0] < 12:
        return [], [], 0.0
    cycles = chain_cycles(normalize(frames), t_offset=t_offset, **kw)
    sets = group_sets(cycles)
    for si, g in enumerate(sets):
        for pos, r in enumerate(g):
            r["set_index"] = si
            r["set_size"] = len(g)
            r["set_pos"] = pos
    # 取主动作组（最长的一组）计算置信度
    main_set = max(sets, key=len) if sets else cycles
    conf = calc_confidence(main_set)
    return cycles, sets, conf


def analyze(path, crop="auto", t0=0.0, t1=None, **kw):
    dur, fps, w, h = probe(path)
    if crop == "auto":
        crop = detect_crop(path, t0=t0)
    frames = read_gray(path, crop, t0=t0, t1=t1)
    cycles, sets, conf = analyze_frames(frames, t_offset=t0, **kw)
    return {
        "file": os.path.basename(path),
        "path": path,
        "duration": round(dur, 3),
        "size": [w, h],
        "crop": crop,
        "sample_fps": SAMPLE_FPS,
        "cycles": cycles,
        "sets": sets,
        "count": len(cycles),
        "confidence": conf,
        "needs_review": bool(len(cycles) > 0 and conf < 0.62),
    }


def analyze_rides_batch(video_path, rides_path, crop="auto", phase="mid", lead=0.0, **kw):
    """按 rides.json 批量分析全片所有镜头，仅解码一次视频，输出 build.py --use-reps 兼容格式。"""
    rides = json.load(open(rides_path, encoding="utf-8"))
    dur, fps, w, h = probe(video_path)
    if crop == "auto":
        crop = detect_crop(video_path)
    all_frames = read_gray(video_path, crop)
    total_n = all_frames.shape[0]
    shots_out = []
    for sh in rides.get("shots", []):
        idx = sh["index"]
        s, e = float(sh["start"]), float(sh["end"])
        i0 = max(0, int(round(s * SAMPLE_FPS)))
        i1 = min(total_n, int(round(e * SAMPLE_FPS)))
        sub_frames = all_frames[i0:i1]
        cycles, sets, conf = analyze_frames(sub_frames, t_offset=s, **kw)
        # 优先采用最长连续组，避免段首准备动作混入计数
        best_set = max(sets, key=len) if sets else []
        beats = [round(r[phase] + lead, 3) for r in best_set]
        shots_out.append({
            "index": idx,
            "shot_index": idx,
            "start": round(s, 3),
            "end": round(e, 3),
            "count": len(beats),
            "all_cycles": len(cycles),
            "confidence": conf,
            "needs_review": bool(len(beats) > 0 and conf < 0.62),
            "beats": beats,
            "cycles": best_set,
        })
    return {
        "file": os.path.basename(video_path),
        "path": video_path,
        "rides_source": rides_path,
        "duration": round(dur, 3),
        "size": [w, h],
        "crop": crop,
        "sample_fps": SAMPLE_FPS,
        "phase": phase,
        "lead": lead,
        "shots": shots_out,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--file", required=True)
    ap.add_argument("--rides", default=None, help="批量模式：读取 rides.json 遍历全部镜头")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--verbose", action="store_true")
    ap.add_argument("--crop", default="auto", help="auto / none / w:h:x:y")
    ap.add_argument("--min-s", type=float, default=5, help="最短行程帧数（10fps，5=0.5s）")
    ap.add_argument("--max-s", type=float, default=55, help="最长行程帧数（10fps，55=5.5s，兼容大重量慢离心）")
    ap.add_argument("--sim", type=float, default=0.74)
    ap.add_argument("--dip", type=float, default=0.025)
    ap.add_argument("--start", type=float, default=0.0, help="只保留该秒之后的行程（过滤准备动作）")
    ap.add_argument("--end", type=float, default=None, help="只保留该秒之前的行程")
    ap.add_argument("--lead", type=float, default=0.0, help="完成点 = 相位点 + lead 秒")
    ap.add_argument("--phase", choices=["start", "mid", "end"], default="mid",
                    help="计数相位：mid=行程中点（拉/推到底），start/end=相似帧端点")
    ap.add_argument("--shot", type=int, default=None, help="对应 rides.json 的镜头序号")
    ap.add_argument("--out", default=None, help="写入 JSON 路径")
    args = ap.parse_args()

    crop = args.crop
    if crop == "none":
        crop = None
    elif crop != "auto":
        crop = tuple(map(int, crop.split(":")))

    kw = dict(min_s=int(args.min_s), max_s=int(args.max_s), sim_thr=args.sim, dip_thr=args.dip)

    if args.rides:
        res = analyze_rides_batch(args.file, args.rides, crop=crop, phase=args.phase, lead=args.lead, **kw)
        if args.out:
            os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
            with open(args.out, "w", encoding="utf-8") as f:
                json.dump(res, f, ensure_ascii=False, indent=2)
            print(f"→ {args.out}  ({len(res['shots'])} 个镜头)")
        if args.json:
            print(json.dumps(res, ensure_ascii=False, indent=2))
            return
        print(f"== 批量行程检测 {res['file']}  {res['duration']:.2f}s  crop={res['crop']} ==")
        for sh in res["shots"]:
            flag = " [需复核]" if sh["needs_review"] else ""
            print(f"  镜{sh['index']:<2d} {sh['start']:6.2f}→{sh['end']:6.2f}  "
                  f"主组 {sh['count']:2d} 次  conf={sh['confidence']:.2f}{flag}")
        return

    a = analyze(args.file, crop=crop, **kw)
    a["cycles"] = [r for r in a["cycles"] if r["start"] >= args.start and (args.end is None or r["end"] <= args.end)]
    a["sets"] = group_sets(a["cycles"])
    for si, g in enumerate(a["sets"]):
        for pos, r in enumerate(g):
            r["set_index"] = si
            r["set_size"] = len(g)
            r["set_pos"] = pos
    a["count"] = len(a["cycles"])
    main_set = max(a["sets"], key=len) if a["sets"] else a["cycles"]
    a["confidence"] = calc_confidence(main_set)
    a["needs_review"] = bool(a["count"] > 0 and a["confidence"] < 0.62)
    a["lead"] = args.lead
    a["beats"] = [round(r[args.phase] + args.lead, 3) for r in a["cycles"]]
    if args.shot is not None:
        a["shot_index"] = args.shot
    if args.out:
        os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump(a, f, ensure_ascii=False, indent=2)
        print("→", args.out, "  ", a["count"], "次  conf=%.2f" % a["confidence"])
    if args.json:
        print(json.dumps(a, ensure_ascii=False, indent=2))
        return
    print("== %s  %.2fs  crop=%s  行程 %d 次  conf=%.2f%s"
          % (a["file"], a["duration"], a["crop"], a["count"], a["confidence"],
             " [需复核]" if a["needs_review"] else ""))
    for si, g in enumerate(a["sets"]):
        print("  组 %d：%d 次  %.2f-%.2f" % (si + 1, len(g), g[0]["start"], g[-1]["end"]))
        if args.verbose:
            for r in g:
                print("      %5.2f-%5.2f  %.2fs  sim %.3f  dip %.3f"
                      % (r["start"], r["end"], r["dur"], r["sim"], r["dip"]))
    if a["count"]:
        print("  完成时间：" + ", ".join("%.1f" % r["end"] for r in a["cycles"]))


if __name__ == "__main__":
    main()
