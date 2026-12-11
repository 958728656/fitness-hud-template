#!/usr/bin/env python3
"""build.py — 单入口构建：视频语义数据 + 运动分析 → 渲染输入

用法
  python3 analyze.py --video 原片.mp4 --out videos/<slug>.rides.json   # 1) 自动识别镜头边界/节拍/行程
  python3 build.py --video <slug>                                      # 2) 生成 shots.json + content.json
  node render.mjs --all                                                # 3) 渲染并合成整片

设计（公共部分与视频数据分离）
  * 公共渲染链 index.html / render.js / effects.js / template.json / render.mjs 不感知具体视频；
  * 视频语义全部在 videos/<slug>.json：文案 / 计数 / 对比 / 要点 / 每镜头动效选择 / 剪辑帧偏移；
  * 运动分析（镜头边界、beats 行程点）在 videos/<slug>.rides.json，由 analyze.py 产出；
  * 动效策略 = 公共默认（DEFAULT_FX 轮换池，未指定时按动作序号取模，覆盖 18 种区域原语）
    + 视频级覆盖（「镜头.N.动效」字段显式指定）。
输出
  shots.json   渲染段表（时间轴 + 每段效果链）
  content.json 全局区域默认值 + 每镜头 rides 文案
"""
import argparse
import json
import os

FPS = 30

# ---- 公共默认动效策略：新视频未写「动效」字段时按动作序号轮换 ----
DEFAULT_FX = {
    '左上': ['slideInSkew', 'slideIn'],
    '左二': ['handWrite', 'staggerFill', 'shakeIn', 'glitch'],
    '左三': ['fadeSwap', 'fadeSwap', 'slideIn'],
    '左四': ['eqBounce', 'staggerFill'],
    '右一': ['ballDrop', 'ringPulse'],
}
# 恒定项（不轮换）：底部 stepProgress / 右二 waterCount（有计数时）/ 强调线 lineDraw / 章节卡仅展示镜头


def pick(pool, i):
    return pool[i % len(pool)]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--video', required=True, help='视频 slug，对应 videos/<slug>.json + videos/<slug>.rides.json')
    ap.add_argument('--rides', default=None, help='分析结果路径，默认 videos/<slug>.rides.json')
    ap.add_argument('--shots', default='shots.json')
    ap.add_argument('--content', default='content.json')
    ap.add_argument('--use-reps', action='store_true', help='优先读取 videos/<slug>.reps.json 的行程点')
    a = ap.parse_args()

    slug = a.video
    rides_path = a.rides or 'videos/%s.rides.json' % slug
    data = json.load(open(rides_path, encoding='utf-8'))
    v = json.load(open('videos/%s.json' % slug, encoding='utf-8'))
    beats_path = 'videos/%s.beats.json' % slug
    music_beats = []
    if os.path.exists(beats_path):
        music_beats = json.load(open(beats_path, encoding='utf-8')).get('beats', [])
    reps_path = 'videos/%s.reps.json' % slug
    reps_data = {}
    if a.use_reps and os.path.exists(reps_path):
        reps_data = json.load(open(reps_path, encoding='utf-8'))

    cut = v['剪辑']['剔除镜头']
    shift = v['剪辑']['帧偏移']
    cutmax = max(cut) if cut else 0
    action_seq = v['动作序列']
    chap = v['章节卡'].replace('{天数}', str(v['meta'].get('天数', '--')))
    base_region = v['全局区域']
    ride_region = v.get('每镜区域', {})   # 每个 ride 都要覆盖的视频级常量文案
    shots_map = {int(k): val for k, val in v['镜头'].items()}

    rides, segments = [], []
    ord_act = 0          # 动作镜头序号（0 基）：决定底部块条点亮位置与默认动效轮换
    valid_shots = [sh for sh in data['shots'] if sh['index'] not in cut]
    last_shot_idx = valid_shots[-1]['index'] if valid_shots else -1
    summary_items = []
    muscle_freq = {}
    canvas = v.get('meta', {}).get('画布') or {}
    is_portrait = (canvas.get('高', 1080) > canvas.get('宽', 1920))
    # 竖屏默认 4.8s 后要点/对比/强调线优雅上滑淡出清屏；也可在 meta.要点退场 指定秒数或设为 false 关闭
    auto_fade = v.get('meta', {}).get('要点退场', 4.8 if is_portrait else False)
    for sh in valid_shots:
        idx = sh['index']
        p = shots_map.get(idx)
        if not p:
            raise SystemExit('镜头 %d 缺少语义数据，请补 videos/%s.json → 镜头.%d' % (idx, slug, idx))
        is_pose = p.get('类型') == '展示'
        count = p.get('计数', False)

        f0, f1 = round(sh['start'] * FPS), round(sh['end'] * FPS)
        if idx > cutmax:
            f0, f1 = f0 - shift, f1 - shift
        s, e = round(f0 / FPS, 3), round(f1 / FPS, 3)

        beats = []
        for b in sh.get('beats') or []:
            bf = round(b * FPS) - (shift if idx > cutmax else 0)
            beats.append(round(bf / FPS, 3))
        if not count:
            beats = []                     # 展示镜头/无行程：转折点是摆动噪声，清空
        phase_curve = None
        if a.use_reps and count and reps_data:
            rb = None
            rc = None
            if reps_data.get('shot_index') == idx:
                rb = reps_data.get('beats')
                rc = reps_data.get('phase_curve')
            for x in reps_data.get('shots', []):
                if x.get('index') == idx or x.get('shot_index') == idx:
                    rb = x.get('beats')
                    rc = x.get('phase_curve')
            if rb:
                beats = [round(float(b) - (shift if idx > cutmax else 0), 3) for b in rb]
                phase_curve = rc
                print('  镜%d 用 reps 引擎的 %d 个行程点%s' % (idx, len(beats), ' (+实时曲线)' if rc else ''))
        ride_id = 'ride-shot%d' % idx
        n = len(beats)
        rel = [round(b - s, 3) for b in beats]
        if not is_pose:
            summary_items.append({
                'name': p['标题'],
                'reps': n,
                'label': p.get('组次') or (('%d 次' % n) if n else '完成'),
            })
            for m_raw in str(p.get('肌群') or '').replace('、', '·').replace('/', '·').split('·'):
                m_tok = m_raw.strip()
                if m_tok:
                    muscle_freq[m_tok] = muscle_freq.get(m_tok, 0) + 1

        rides.append({
            'id': ride_id,
            '动作': p['标题'],
            'start': s,
            'end': e,
            'reps': n,
            '计数上限': n,
            'beats': beats,
            '区域': {
                '左上': ride_region.get('左上', base_region['左上']),
                '左二': p['标题'],
                '左三': p['肌群'],
                '对比': list(p.get('对比') or ['', '']),
                '左四': p.get('要点') or [],
                '章节卡': (p.get('章节卡') or chap).replace('{天数}', str(v['meta'].get('天数', '--'))),
                '底部': action_seq,
            },
        })

        all_done = False
        if is_pose:
            if idx == last_shot_idx and ord_act > 0:
                step_idx = ord_act
                all_done = True
            else:
                step_idx = -1
        else:
            step_idx = ord_act
            ord_act += 1
        show_bottom = p.get('动效', {}).get('底部') is not False
        seg_dur = round(e - s, 3)
        step_fx = {'region': '底部', 'effect': 'stepProgress', 'idx': step_idx, 'duration': seg_dur, 'at': 0}
        if all_done:
            step_fx['allDone'] = True
        fx = [step_fx] if show_bottom else []

        if is_pose:
            # ---- 展示镜头：章节卡/收尾总结卡，隐藏动作类区域 ----
            fx += [
                {'region': '左上', 'effect': 'slideIn', 'y': -14, 'duration': 0.4, 'at': 0},
                {'region': '左三', 'effect': 'slideIn', 'y': 12, 'duration': 0.4, 'at': 0.5},
                {'region': '对比', 'effect': 'hide', 'at': 0},
                {'region': '左四', 'effect': 'hide', 'at': 0},
                {'region': '左五', 'effect': 'hide', 'at': 0},
                {'region': '强调线', 'effect': 'hide', 'at': 0},
                {'region': '右一', 'effect': 'ringPulse',
                 'beats': 4,
                 'beatTimes': [round(b - s, 3) for b in music_beats if s <= b < e],
                 'persist': True, 'at': 0, 'duration': seg_dur},
                {'region': '右二', 'effect': 'hide', 'at': 0},
                {'region': '右三', 'effect': 'hide', 'at': 0},
            ]
            # 展示镜头可选「动作名单」：始终右侧单列 14px，首字与 BGM 卡片左边框对齐
            if p.get('动作名单'):
                fx.append({'region': '动作名单', 'effect': 'fadeSwap',
                           'lines': p['动作名单'], 'times': p.get('名单时间'),
                           'xFrom': -120, 'duration': 0.42,
                           'cols': 1, 'side': '右',
                           'stack': True, 'at': 0.12})
            else:
                fx.append({'region': '动作名单', 'effect': 'hide', 'at': 0})
            # 收尾展示段默认弹出训练总结卡（可通过 动效.总结卡=false 关闭）
            sum_cfg = p.get('动效', {}).get('总结卡')
            is_outro_sum = (idx == last_shot_idx and len(summary_items) > 0 and not p.get('动作名单'))
            if (sum_cfg is True) or (sum_cfg is None and is_outro_sum):
                total_sec = int(round(e))
                sorted_muscles = [k for k, _ in sorted(muscle_freq.items(), key=lambda kv: (-kv[1], kv[0]))]
                rides[-1]['区域']['总结卡'] = {
                    'action_count': len(summary_items),
                    'total_reps': sum(it['reps'] for it in summary_items),
                    'duration_str': '%02d:%02d' % (total_sec // 60, total_sec % 60),
                    'items': summary_items,
                    'muscles': sorted_muscles[:5],
                }
                fx.append({'region': '总结卡', 'effect': 'summaryCard', 'at': 0.22, 'duration': seg_dur})
            else:
                fx.append({'region': '总结卡', 'effect': 'hide', 'at': 0})
            # 标题仍保留（展示镜头用 staggerFill）
            fx.append({'region': '左二', 'effect': 'staggerFill',
                       'stagger': 0.12, 'at': 0.1})
            # 展示镜头默认不出金句；写了 金句（+金句时间）才出
            if p.get('金句'):
                fx.append({'region': '金句', 'effect': p.get('动效', {}).get('金句') or 'quoteSticker3D',
                           'lines': p['金句'], 'times': p.get('金句时间'),
                           'interval': p.get('金句间隔', 2.8),
                           'duration': seg_dur, 'at': 0})
            else:
                fx.append({'region': '金句', 'effect': 'hide', 'at': 0})
            if p.get('动效', {}).get('章节卡') is not False:
                fx.append({'region': '章节卡', 'effect': 'chapterCard', 'at': 0.25})
            else:
                fx.append({'region': '章节卡', 'effect': 'hide', 'at': 0})
            if not show_bottom:
                fx.append({'region': '底部', 'effect': 'hide', 'at': 0})
        else:
            # ---- 动作镜头：公共默认轮换 + 视频级覆盖；右二 计数 / 底部 块条 恒定 ----
            ch = p.get('动效', {})
            fx.append({'region': '动作名单', 'effect': 'hide', 'at': 0})
            fx.append({'region': '总结卡', 'effect': 'hide', 'at': 0})

            kick = ch.get('左上') or pick(DEFAULT_FX['左上'], step_idx)
            if kick == 'slideInSkew':
                fx.append({'region': '左上', 'effect': kick, 'at': 0, 'skewX': -12, 'x': -34, 'duration': 0.45})
            else:
                fx.append({'region': '左上', 'effect': kick, 'at': 0, 'y': -14, 'duration': 0.4})

            title = ch.get('左二') or pick(DEFAULT_FX['左二'], step_idx)
            tpar = {'at': 0.12}
            if title == 'handWrite':
                tpar['underline'] = False
            elif title == 'glitch':
                tpar = {'at': 0.1, 'duration': 0.45}
            elif title == 'shakeIn':
                tpar = {'at': 0.15}
            elif title == 'staggerFill':
                tpar = {'at': 0.12, 'stagger': 0.12}
            fx.append({'region': '左二', 'effect': title, **tpar})

            sub = ch.get('左三') or pick(DEFAULT_FX['左三'], step_idx)
            if sub == 'fadeSwap':
                fx.append({'region': '左三', 'effect': 'fadeSwap',
                           'lines': [p['肌群'], p['提示']],
                           'hold': 1.6, 'at': 0.5})
            elif sub == 'slideInSkew':
                fx.append({'region': '左三', 'effect': 'slideInSkew',
                           'x': -34, 'skewX': -10, 'duration': 0.4, 'at': 0.55})
            elif sub == 'handWrite':
                fx.append({'region': '左三', 'effect': 'handWrite', 'at': 0.55})
            elif sub == 'glitch':
                fx.append({'region': '左三', 'effect': 'glitch', 'duration': 0.45, 'at': 0.55})
            elif sub == 'shakeIn':
                fx.append({'region': '左三', 'effect': 'shakeIn', 'at': 0.55})
            else:
                # slideIn 及未知值统一回退，保证不会把未实现的原语塞进时间轴
                fx.append({'region': '左三', 'effect': 'slideIn', 'y': 12,
                           'duration': 0.4, 'at': 0.55})

            if ch.get('对比', True):
                fx.append({'region': '对比', 'effect': 'strikeSwap', 'at': 1.5})
            else:
                fx.append({'region': '对比', 'effect': 'hide', 'at': 0})

            point = ch.get('左四') or pick(DEFAULT_FX['左四'], step_idx)
            if point == 'eqBounce':
                fx.append({'region': '左四', 'effect': 'eqBounce', 'at': 0.85})
            else:
                fx.append({'region': '左四', 'effect': 'staggerFill', 'stagger': 0.3, 'at': 0.75})

            # 左下数字位：countUp 到本镜实际组数；可用 镜头.N.动效.左五=false 关掉
            if count and n and ch.get('左五', True) not in (False, 'hide', 'off'):
                fx.append({'region': '左五', 'effect': 'show', 'at': 0})
                fx.append({'region': '左五', 'effect': 'countUp', 'el': '#statV',
                           'from': n, 'to': n, 'duration': 0.2, 'at': 0.15})
            else:
                fx.append({'region': '左五', 'effect': 'hide', 'at': 0})
            # 右中复合位：4 种轮换，同一镜只出一个；可用 镜头.N.动效.右三 指定
            right = ch.get('右三') or \
                ('sweepRing', 'eqGrid', 'ringScan', 'ringBeat')[step_idx % 4]
            fx.append({'region': '右三', 'effect': 'show', 'at': 0})
            if right == 'eqGrid':
                fx.append({'region': '右三', 'effect': 'hide', 'el': '#ringWrap', 'at': 0})
                fx.append({'region': '右三', 'effect': 'show', 'el': '#gridCells', 'at': 0})
                fx.append({'region': '右三', 'effect': 'eqGrid', 'el': '#gridCells',
                           'stagger': 0.05, 'color': 'accent',
                           'bg': 'accentDim', 'opacity': 0.95, 'at': 0.2})
            elif right in ('ringScan', 'ringBeat'):
                fx.append({'region': '右三', 'effect': 'show', 'el': '#ringWrap', 'at': 0})
                fx.append({'region': '右三', 'effect': 'hide', 'el': '#gridCells', 'at': 0})
                fx.append({'region': '右三', 'effect': right,
                           'beats': rel, 'beatTimes': [round(b - s, 3) for b in music_beats if s <= b < e],
                           'duration': round(e - s, 3), 'at': 0})
            else:
                fx.append({'region': '右三', 'effect': 'show', 'el': '#ringWrap', 'at': 0})
                fx.append({'region': '右三', 'effect': 'hide', 'el': '#gridCells', 'at': 0})
                if n:
                    fx.append({'region': '右三', 'effect': 'sweepRing', 'beats': rel, 'total': n,
                               'duration': round(e - s, 3), 'at': 0})
                else:
                    fx.append({'region': '右三', 'effect': 'hide', 'at': 0})

            fx.append({'region': '强调线', 'effect': 'lineDraw', 'duration': 0.8, 'at': 0.8})
            if auto_fade and seg_dur > float(auto_fade) + 1.2:
                fade_at = round(float(auto_fade), 3)
                fx.append({'region': '左四', 'effect': 'fadeOut', 'y': -12, 'duration': 0.48, 'at': fade_at})
                fx.append({'region': '强调线', 'effect': 'fadeOut', 'y': -12, 'duration': 0.42, 'at': fade_at})
                if ch.get('对比', True):
                    fx.append({'region': '对比', 'effect': 'fadeOut', 'y': -10, 'duration': 0.42, 'at': fade_at})
            qlines = p.get('金句') or [p['要点'][0], p['要点'][1], p['要点'][2],
                                       '别想太多，先做满这一组']
            seen = set()
            qlines = [x for x in qlines if not (x in seen or seen.add(x))]
            qfx = ch.get('金句') or 'quoteSticker3D'
            fx.append({'region': '金句', 'effect': qfx, 'lines': qlines,
                       'times': p.get('金句时间'),
                       'interval': p.get('金句间隔', 2.8),
                       'duration': round(e - s, 3), 'at': 0})
            fx.append({'region': '章节卡', 'effect': 'hide', 'at': 0})

            beat_times = [round(b - s, 3) for b in music_beats if s <= b < e]
            ball = ch.get('右一') or 'ringPulse'
            if ball == 'ballDrop':
                ball = 'ringPulse'   # 右上动效卡固定跟鼓点，贯穿全片
            fx.append({'region': '右一', 'effect': 'ringPulse', 'beats': n,
                       'beatTimes': beat_times, 'persist': True, 'at': 0,
                       'duration': round(e - s, 3)})

            if count:
                wc_fx = {'region': '右二', 'effect': 'waterCount', 'beats': rel, 'peak': 1.42, 'at': 0}
                wc_mode = v.get('meta', {}).get('水位模式', 'live')
                if phase_curve and wc_mode != 'snap':
                    wc_fx['curve'] = phase_curve
                fx.append(wc_fx)
            else:
                fx.append({'region': '右二', 'effect': 'hide', 'at': 0})

        segments.append({
            'id': 'seg-shot%d' % idx,
            'from': s,
            'to': e,
            'ride': ride_id,
            'loop': False,
            'effects': fx,
        })

    if len(action_seq) != ord_act:
        raise SystemExit('动作序列 %d 项 ≠ 动作镜头 %d 个，请核对 videos/%s.json 的「动作序列」与「镜头.类型」'
                         % (len(action_seq), ord_act, slug))

    content = {
        'meta': {**v['meta'], '视频': v['素材']['视频'], 'BGM': v['素材'].get('BGM')},
        '区域': base_region,
        'rides': rides,
        '动作要点库': v.get('要点库', {}),
    }
    json.dump(content, open(a.content, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)

    shots = json.load(open(a.shots, encoding='utf-8')) if os.path.exists(a.shots) else {'meta': {}, 'segments': []}
    shots['meta'] = {**shots.get('meta', {}), **content['meta']}
    shots['meta']['行程数'] = len(segments)
    shots['segments'] = segments
    json.dump(shots, open(a.shots, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)

    print('rides: %d   segments: %d   总时长 %.3fs (%d 帧)'
          % (len(rides), len(segments), segments[-1]['to'], round(segments[-1]['to'] * FPS)))
    for r, sg in zip(rides, segments):
        used = [e['effect'] for e in sg['effects'] if e['effect'] not in ('hide',)]
        print('  镜头%-2d %6.2f→%6.2f  %-8s %-6s %s'
              % (int(sg['id'].replace('seg-shot', '')),
                 sg['from'], sg['to'], r['动作'],
                 '计数%d' % r['计数上限'] if r['beats'] else '无计数',
                 '/'.join(used)))

    # 18 原语覆盖自检：只统计真正出现在 shots.json 里的独立效果（金句/管线原语另算）
    covered = {e['effect'] for sg in segments for e in sg['effects']} - {'hide'}
    all_prims = ['slideIn', 'slideInSkew', 'countUp', 'shakeIn', 'staggerFill', 'fadeSwap',
                 'strikeSwap', 'glitch', 'eqBounce', 'eqGrid', 'sweepRing', 'ringPulse',
                 'ringScan', 'ringBeat', 'ballDrop', 'chapterCard', 'lineDraw', 'handWrite']
    missing = [x for x in all_prims if x not in covered]
    print('\n区域原语覆盖 %d/%d: %s' % (len(covered & set(all_prims)), len(all_prims),
                                     ' '.join(sorted(covered & set(all_prims)))))
    if missing:
        print('未作为独立效果出现: %s（push5 中 ballDrop 被强制 ringPulse、展示镜头章节卡关闭）'
              % ' '.join(missing))


if __name__ == '__main__':
    main()
