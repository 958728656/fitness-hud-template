#!/usr/bin/env python3
"""gen_sfx.py — 合成健身 HUD 专用微音效（零外部依赖，纯 Python 标准库）

产出到 assets/sfx/：
  tick.wav    计数进位：清脆低频脉冲 + 短促高音咔哒（约 90ms）
  whoosh.wav  金句冲入：带通滤波感扫频气声（约 260ms）
  cut.wav     切镜重音：克制低音 sub-hit（约 180ms）
  strike.wav  划掉对比：短促清脆划擦声（约 140ms）
"""
import math
import os
import random
import struct
import wave

SR = 48000


def write_wav(path, samples):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with wave.open(path, 'wb') as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        buf = bytearray()
        for s in samples:
            v = max(-1.0, min(1.0, s))
            iv = int(v * 32767)
            buf += struct.pack('<hh', iv, iv)
        wf.writeframes(bytes(buf))


def gen_tick():
    """清脆的计数进位提示：1400Hz 短促 click + 240Hz 微弱实感底"""
    dur = 0.095
    n = int(SR * dur)
    out = []
    for i in range(n):
        t = i / SR
        env1 = math.exp(-t * 58.0) * (1.0 - math.exp(-t * 1400.0))
        env2 = math.exp(-t * 32.0)
        freq1 = 1550.0 - 350.0 * (t / dur)
        s = 0.48 * env1 * math.sin(2 * math.pi * freq1 * t)
        s += 0.28 * env2 * math.sin(2 * math.pi * (260.0 - 90.0 * t / dur) * t)
        out.append(s)
    return out


def gen_whoosh():
    """柔和气声扫频：一阶低通平滑随机噪声 + 钟形包络"""
    dur = 0.26
    n = int(SR * dur)
    rng = random.Random(42)
    out = []
    lp1, lp2 = 0.0, 0.0
    for i in range(n):
        t = i / SR
        u = t / dur
        # 偏早达到峰值的平滑气声包络
        env = math.sin(math.pi * (u ** 0.72)) ** 1.6
        # 动态截止频率：由暗到亮再收束
        alpha = 0.04 + 0.22 * math.sin(math.pi * u)
        raw = rng.uniform(-1.0, 1.0)
        lp1 += alpha * (raw - lp1)
        lp2 += (alpha * 0.65) * (lp1 - lp2)
        # 带通感：lp1 - lp2 突出中高频气流感
        band = (lp1 - lp2) * 2.8
        # 叠一层极轻的 180Hz 气浪底
        sub = 0.14 * math.sin(2 * math.pi * (120.0 + 110.0 * u) * t)
        out.append(env * (0.65 * band + sub))
    return out


def gen_cut():
    """克制的切镜低频 sub-hit：140Hz → 48Hz 快速下潜 + 轻微起音"""
    dur = 0.19
    n = int(SR * dur)
    out = []
    phase = 0.0
    for i in range(n):
        t = i / SR
        u = t / dur
        freq = 48.0 + 115.0 * math.exp(-t * 28.0)
        phase += 2 * math.pi * freq / SR
        env = (1.0 - math.exp(-t * 900.0)) * math.exp(-t * 18.0)
        click = 0.18 * math.exp(-t * 160.0) * math.sin(2 * math.pi * 620.0 * t)
        out.append(0.62 * env * math.sin(phase) + click)
    return out


def gen_strike():
    """短促利落的划擦声：高频噪声快扫 + 900Hz 轻收尾"""
    dur = 0.14
    n = int(SR * dur)
    rng = random.Random(7)
    out = []
    prev = 0.0
    for i in range(n):
        t = i / SR
        u = t / dur
        env = math.sin(math.pi * u) * math.exp(-t * 10.0)
        raw = rng.uniform(-1.0, 1.0)
        hp = raw - 0.72 * prev
        prev = raw
        tone = 0.18 * math.exp(-t * 35.0) * math.sin(2 * math.pi * (920.0 + 480.0 * u) * t)
        out.append(0.32 * env * hp + tone)
    return out


def main():
    base = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'assets', 'sfx')
    items = [
        ('tick.wav', gen_tick()),
        ('whoosh.wav', gen_whoosh()),
        ('cut.wav', gen_cut()),
        ('strike.wav', gen_strike()),
    ]
    for name, samples in items:
        p = os.path.join(base, name)
        write_wav(p, samples)
        print('生成 %s  (%d samples / %.0fms)' % (p, len(samples), len(samples) / SR * 1000))


if __name__ == '__main__':
    main()
