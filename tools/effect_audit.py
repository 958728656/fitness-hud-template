#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""动效覆盖审计：直接读 shots.json，统计真实独立效果、每镜左侧指纹、重复组合。
用法：python tools/effect_audit.py [--video push5]   # --video 只用于提示，不参与计算
不读视频、不渲染；用于改完 videos/<slug>.json 后自查。"""
import json
import os
import sys
from collections import Counter, defaultdict

if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8')

PRIMS = ['slideIn', 'slideInSkew', 'countUp', 'shakeIn', 'staggerFill', 'fadeSwap',
         'strikeSwap', 'glitch', 'eqBounce', 'eqGrid', 'sweepRing', 'ringPulse',
         'ringScan', 'ringBeat', 'ballDrop', 'chapterCard', 'lineDraw', 'handWrite']


def main():
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    shots_path = os.path.join(here, 'shots.json')
    if not os.path.exists(shots_path):
        raise SystemExit('缺少 shots.json，先运行 python build.py --video push5')
    shots = json.load(open(shots_path, encoding='utf-8'))
    segs = shots['segments']

    counts = Counter()
    per_shot = []
    action_fps = defaultdict(list)
    display_fps = defaultdict(list)
    for sg in segs:
        fx = [e['effect'] for e in sg.get('effects', []) if e.get('effect') != 'hide']
        counts.update(fx)
        left = {e['region']: e['effect'] for e in sg.get('effects', [])
                if e.get('region') in ('左二', '左三', '左四') and e.get('effect') != 'hide'}
        fp = tuple(left.get(r, '-') for r in ('左二', '左三', '左四'))
        is_action = 'stepProgress' in fx
        (action_fps if is_action else display_fps)[fp].append(sg['id'])
        per_shot.append((sg['id'], left, fx, is_action))

    print('== 每镜左侧指纹（左二 / 左三 / 左四）==')
    for sid, left, fx, is_action in per_shot:
        print('%-10s %-12s %-12s %-12s  | %s%s' % (
            sid, left.get('左二', '-'), left.get('左三', '-'),
            left.get('左四', '-'), ' '.join(fx),
            '' if is_action else '   [展示镜头]'))

    print('\n== 独立效果次数 ==')
    for name, n in counts.most_common():
        print('%-14s %d' % (name, n))

    used = {x for x in counts if x in PRIMS}
    missing = [x for x in PRIMS if x not in used]
    print('\n== 18 原语覆盖 %d/18 ==' % len(used))
    print('已用: ' + ' '.join(sorted(used)))
    print('未用: ' + (' '.join(missing) if missing else '（无）'))
    if 'countUp' in missing:
        print('说明: countUp 仍可能由「计数」区域在运行时调用，但不是 shots.json 里的独立效果。')
    hints = []
    if 'ballDrop' in missing:
        hints.append('ballDrop 未用：右一被 build 强制 ringPulse（push5.json 的 右一=ringPulse）')
    if 'chapterCard' in missing:
        hints.append('chapterCard 未用：展示镜头显式 章节卡=false')
    for h in hints:
        print('提示: ' + h)

    dup = {fp: ids for fp, ids in action_fps.items() if len(ids) > 1}
    print('\n== 动作镜头重复指纹 ==')
    if not dup:
        print('（无）')
    for fp, ids in dup.items():
        print('%s  ← %s' % (' / '.join(fp), ' '.join(ids)))

    print('\n== 建议 ==')
    if dup:
        print('重复组合优先换其中一个区域；不要为了 18/18 硬塞不适配的原语。')
    if missing:
        print('未用原语若没有语义匹配的区域，保留即可；需要时再加专用区域（如 L4 数字位 / 网格容器）。')


if __name__ == '__main__':
    main()
