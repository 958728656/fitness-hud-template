#!/usr/bin/env python3
"""beat_analyze.py — 分析 BGM 节拍，输出视频级节拍表

用法:
  python tools/beat_analyze.py --video back_day
输出:
  videos/<slug>.beats.json  {"bpm": 83.35, "beats": [0.046, 0.766, ...]}
"""
import argparse
import json

import librosa
import numpy as np


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--video', required=True, help='视频 slug，对应 videos/<slug>.json')
    ap.add_argument('--out', default=None)
    a = ap.parse_args()

    v = json.load(open('videos/%s.json' % a.video, encoding='utf-8'))
    audio = v['素材'].get('BGM') or v['素材'].get('音乐')
    y, sr = librosa.load(audio, sr=22050, mono=True)
    tempo, beats = librosa.beat.beat_track(y=y, sr=sr, units='time', trim=False)
    out = {
        'bpm': round(float(np.atleast_1d(tempo)[0]), 2),
        'beats': [round(float(b), 3) for b in beats],
    }
    path = a.out or 'videos/%s.beats.json' % a.video
    json.dump(out, open(path, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    print('%s: bpm=%.2f beats=%d -> %s' % (a.video, out['bpm'], len(out['beats']), path))


if __name__ == '__main__':
    main()
