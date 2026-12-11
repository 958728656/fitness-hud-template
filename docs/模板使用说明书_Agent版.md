# 模板使用说明书（Agent 版）

> 目标读者：接手本目录的 AI Agent / 工程师。
> 读完这一页就能判断「能不能做、该改哪个文件、怎么验证」。
> 最后更新：2026-12-10。当前示例是 `push5`（5 动作 / 每段 6 次 / 69.633s / 2089 帧）。
> 说明：README / AGENTS 与当前代码已对齐；`back_day` / `rough60` 只作历史示例。
> 新视频流程：先出 `videos/<slug>.plan.md`（动作名/要点/金句/每镜动效）并等用户确认，再写 json/build；对外流程见 [使用说明书](使用说明书.md)。

---

## 0. 一句话

这是一个**训练视频 HUD 文字动效层渲染器**：读取一个已经剪好的底片 + 一份语义 JSON + 自动分析出的镜头/节拍，生成 `shots.json` / `content.json`，用 Chrome + GSAP 逐帧渲染透明 HUD，再由 ffmpeg 叠回底片并混入 BGM，输出 `成片_<slug>.mp4`。

它不是「全自动剪辑 AI」。它擅长的是：**给已有画面配可精确到帧的文字动效层**。

---

## 1. 30 秒速览

```
videos/<slug>.json        语义：标题/要点/金句/区域文案/每镜动效
videos/<slug>.rides.json  机器：镜头边界、每镜 beats、帧偏移
videos/<slug>.beats.json  可选：BGM 拍点（右上鼓点卡用）
videos/<slug>.reps.json   可选：动作行程候选（--use-reps）
        │
        ├─ python build.py --video <slug>
        ▼
shots.json  +  content.json        （生成物，不手改）
        │
        ├─ node render.mjs --still / --seg / --all
        ▼
样片.mp4 / 成片_<slug>.mp4          （HUD 逐帧截图 + ffmpeg 叠底片）
```

最短闭环：

```bash
cd "E:\总入口\新模板"
python build.py --video push5
node render.mjs --audit
node render.mjs --still --seg 1 --at 8 --out tmp_check.png
node render.mjs --seg 1 --out doc/样片_check.mp4
# 用户确认后才：
node render.mjs --all --out 成片_push5.mp4
```

> `npm run build` 已绑定 `push5`，可以直接用；换片时用 `python build.py --video <slug>`。

---

## 2. 能力边界（会 / 不会）

| 会 | 不会 |
|---|---|
| 给单个已剪底片叠加 HUD 文字层 | 从一堆原始素材里自动挑片段、自动拼接 |
| 按镜头切分、按动作 beats 驱动计数/进度 | 自动识别「这是高位下拉还是划船」的语义名 |
| 自动分析镜头边界、帧差运动曲线、BGM 拍点 | 自动判断「这一组到底做了几次」并 100% 可信 |
| 18 种区域动效（16 基础 + 2 新增）+ 7 种金句动效 | 内置 TTS、字幕对齐、语音克隆 |
| 逐帧精确到 30fps 的时间轴 | 自动生成分镜脚本/文案（文案可由外部 LLM 给） |
| 关键帧/样片/全片三种渲染粒度 | 多轨复杂合成（画中画、转场、调色） |
| 透明 HUD 层与底片解耦 | 自动匹配「动效库语义」（当前是规则/人工选择） |

**结论：素材检索、语义命名、次数确认、文案创作，仍然是上游人工或外部 Agent 的职责。**

---

## 3. 目录与文件地图

所有路径相对 `E:\总入口\新模板`。

| 路径 | 角色 | 可以怎么改 |
|---|---|---|
| `template.json` | 区域布局、画布、兜底素材、默认效果链 | 加区域/调位置/调画布时改 |
| `index.html` | DOM 骨架 + 全部区域 CSS（`.r-*`） | 新增区域/改样式时改 |
| `render.js` | 浏览器渲染引擎：buildRegions / fillRegions / buildTimeline | 加区域类型/修渲染 bug |
| `effects.js` | 动效原语实现 | 新增原语/修动效 |
| `render.mjs` | puppeteer 逐帧截图 + ffmpeg 合成 | 基本不改 |
| `analyze.py` | 场景切分 + 帧差运动曲线 → beats | 基本不改 |
| `build.py` | **单入口构建**：videos + rides → shots/content | 动作逻辑/默认动效级变更 |
| `videos/<slug>.json` | **视频语义数据，换视频只动这里** | 文案/要点/金句/每镜动效 |
| `videos/<slug>.rides.json` | analyze.py 产出的镜头边界 + beats | 不手改；重跑 analyze |
| `videos/<slug>.beats.json` | BGM 拍点（bpm + beats 秒） | 由 `tools/beat_analyze.py` 生成 |
| `videos/<slug>.reps.json` | 动作行程候选 | 由 `tools/reps.py` 生成，`--use-reps` 使用 |
| `shots.json` / `content.json` | build.py 生成物 | **不手改**，每次 build 重写 |
| `tools/probe.mjs` | DOM/时间轴探针 | 排查用 |
| `tools/repcheck.py` | 行程候选对比/应用 | 调动作切点时用 |
| `doc/` | 成片与样片 | 只放输出，不当源文件 |
| `底片*.mp4` / `音乐*.wav` | 底片与 BGM | 换素材时改 `videos/<slug>.素材` |

### 渲染时到底读哪几个文件？

- `render.js` 只认 **`template.json` / `content.json` / `shots.json`** 这三个文件名，不会读 `videos/<slug>.json`。
- 底片/BGM 的实际路径来自 `content.json.meta.视频` / `.BGM`；build 会从 `videos/<slug>.json` 的 `素材` 写进去。
- 所以换底片改 `videos/<slug>.json`，不要只改 `template.json` 的兜底素材。

---

## 4. 数据模型

### 4.1 `videos/<slug>.json`（语义层，最重要）

```json
{
  "meta": { "品牌": "PUSH", "企划": "今天练背", "帧率": 30, "强调色": "#c6ff00", "天数": "BACK DAY" },
  "素材": { "视频": "底片_push5.mp4", "BGM": "音乐_2min.wav" },
  "剪辑": { "剔除镜头": [], "帧偏移": 0 },
  "动作序列": ["单臂高位下拉", "单臂坐姿下拉", "坐姿划船", "器械下拉", "器械划船"],
  "章节卡": "PUSH / {天数}<br>今天练背<br>5 动作 · 6 次",
  "全局区域": { "左上": "背部训练", "左二": "今天练背", "右二": "计数" },
  "镜头": {
    "2": {
      "类型": "动作",
      "标题": "单臂高位下拉",
      "肌群": "背阔肌 · 大圆肌 · 肱二头肌",
      "计数": true,
      "提示": "沉肩 · 下压 · 控制回放",
      "对比": ["耸肩甩拉", "沉肩下压"],
      "要点": ["肩胛先下沉，再屈肘", "肘向下方拉，躯干不侧倾", "回放控制，不甩重量"],
      "金句": ["控住回放"],
      "金句时间": [6.467],
      "动效": { "左二": "handWrite", "右三": "sweepRing" }
    }
  }
}
```

字段要点：

- `类型`：`展示` 走章节卡配方（push5 展示镜头显式 `章节卡:false` + 金句开启）；`动作` 走常规配方（标题/要点/计数/金句/右三）。
- `金句时间` 是**该镜头内的相对秒**，不是全片秒。
- 展示镜头可选 `动作名单` + `名单时间`：**始终放在右侧单列**（`left 80.15%`、`top 19%`、`width 12.5%`、14px），首字与 BGM 卡片左边框对齐；从上到下逐条累积滑入，已出现的名字不退场；最多 10 行（19%–68.5%），不压左侧标题/金句，也不压底部 `06/06`。展示段金句固定在左侧 57%（动作段 53%）。push5 开场 5.87s 内排 5 个名字（0.3–3.5s），4.0s 金句出「开练！」，到第一组动作切镜时随段一起消失。不写 `动作名单` 时仍走普通标题。
- `动效` 可只写要覆盖的区域；`false` 表示隐藏该区域；未写的区域走 `build.py` 的默认轮换。
- `剪辑.剔除镜头` / `帧偏移` 用于把底片里的废镜头剪掉后保持时间轴对齐；改这两个必须重算所有段。
- `全局区域` 是各镜头共用兜底文案；镜头级 `区域`（如果写）覆盖它。

### 4.2 `rides.json`（机器层）

由 `analyze.py` 生成，通常包含：

- 每个镜头的 `from` / `to`（源视频秒）
- 该镜头的 `beats`（秒数组）
- 镜头序号、帧偏移后的有效区间

**不手改。** 镜头切分/节拍不准，重跑：

```bash
python analyze.py --video 新片.mp4 --out videos/<slug>.rides.json
```

### 4.3 `beats.json`（BGM 层）

```json
{ "bpm": 83.35, "beats": [0.71, 1.43, 2.15], "source": "音乐_2min.wav" }
```

```bash
python tools/beat_analyze.py --video push5
```

用途：右上 `BGM/BEAT` 鼓点卡、`ringPulse` 的卡边框/竖条跳动。没有这个文件，卡仍然显示，但不会跳动。

### 4.4 `reps.json`（行程层）

```bash
python tools/reps.py --file 底片.mp4 --start 8.5 --lead 0.8 --shot 2 --out videos/<slug>.reps.json
python build.py --video <slug> --use-reps
```

用途：用候选行程点覆盖动作镜头的 `beats`，让计数更贴近实际动作。行程检测是**候选**，上片前仍需人眼确认。

---

## 5. 区域系统

`template.json` 当前 13 个区域：

| id | 类型 | 内容 | 常用动效 |
|---|---|---|---|
| 左上 | kicker | 系列名/分类 | slideIn、slideInSkew、glitch、shakeIn |
| 左二 | 标题 | 动作名 | handWrite、glitch、staggerFill、shakeIn |
| 左三 | 副标 | 肌群/副标题 | fadeSwap、slideIn |
| 动作名单 | 文本 | 右侧动作名（展示镜头，首字对齐 BGM 左边框） | fadeSwap（多行逐个滑入并累积） |
| 对比 | 对比 | 错误/正确两行 | strikeSwap、fadeSwap |
| 左四 | 列表 | 3 条要点 | eqBounce、staggerFill |
| 左五 | 数字 | 次数数字 | countUp |
| 强调线 | 强调线 | 标题下划线 | lineDraw |
| 章节卡 | 章节卡 | 展示镜头的章节卡 | chapterCard |
| 右一 | 球 | 右上动效卡（BGM/BEAT） | ringPulse（当前强制）；ballDrop 是旧效果 |
| 右二 | 水位计数 | 圆形水位 + 百分比 | waterCount |
| 右三 | 圆环 | 进度环/节奏环 | sweepRing、eqGrid、ringScan、ringBeat |
| 金句 | 金句 | 左下大字金句 | quoteLoop/quoteSlam/quoteGlitch/quoteNeon/quoteSticker/quoteSticker3D/quoteLiquid |
| 底部 | 块进度 | 5 块动作进度条（push5） | stepProgress |

规则：

- CSS 类名按**类型**生成：`.r-title`、`.r-sub`、`.r-text`、`.r-quote`…；区域 ID 走 `data-region` 寻址，不是 `.r-<id>`。
- 区域文案来源：`content.json.区域` → 被 `ride.区域` 覆盖；`build.py` 已把 `镜头` 字段映射到区域。
- 左五只在 `计数:true` 且镜头有数字时出现（push5 显示 `6 次`，from=to=6 时定格不滚）；右二同理。
- 底部 `stepProgress` 跨镜头常驻，每进入一个动作镜头点亮下一块。
- 右三同一镜头只出一个效果；`build.py` 会在 `sweepRing / eqGrid / ringScan / ringBeat` 之间按镜头序号轮换。
- 右一当前由 build 强制 `ringPulse`，`videos/<slug>.json` 里写 `"右一": "ballDrop"` 不会生效。
- 金句：展示镜头也可以开；push5 全部 7 段都用 `quoteSticker3D`（落点 + 0.28s 衰减余震）。

---

## 6. 动效库

### 6.1 区域原语（18 种）

`slideIn` 平移入场 · `slideInSkew` 斜切滑入 · `countUp` 数字滚动 · `shakeIn` 抖动入场 · `staggerFill` 列表逐条 · `fadeSwap` 淡入替换（`lines`+`times` 多行逐个从左滑入；再加 `stack:true` 则从上到下累积、已出现的不退场，开场动作名单用；`cols:2` 切 5×2 双列） · `strikeSwap` 划线替换 · `glitch` 故障闪 · `eqBounce` 列表弹跳 · `eqGrid` 网格律动 · `sweepRing` 圆环扫描 · `ringPulse` 圆环/卡片鼓点脉冲 · `ringScan` 扫描弧 + SCAN 标签 · `ringBeat` 节拍环 + BEAT 标签 · `ballDrop` 小球下落 · `chapterCard` 章节卡 · `lineDraw` 线条绘制 · `handWrite` 手写标题

### 6.2 金句专用（7 种）

`quoteLoop` 循环浮入 · `quoteSlam` 重击落下 · `quoteGlitch` 故障金句 · `quoteNeon` 霓虹 · `quoteSticker` 贴纸 · `quoteSticker3D` 3D 贴纸（push5 当前） · `quoteLiquid` 液态

### 6.3 管线原语

`stepProgress` 底部块进度 · `waterCount` 水位计数 · `hide` 隐藏 · `show` 显示

### 6.4 怎么选

- 标题：`handWrite` / `glitch` / `staggerFill`
- 要点列表：`eqBounce` / `staggerFill`
- 对比：`strikeSwap`
- 数字：`countUp`
- 进度：`sweepRing` / `ringScan` / `ringBeat`
- 节奏/鼓点：`ringPulse`（右上卡）
- 金句：优先 `quoteSticker3D`；需要更凶用 `quoteSlam`，更冷用 `quoteNeon`

> 当前 `right-three` 已扩为 4 种；`effect_audit.py` 已按 18 原语统计。push5 当前 16/18，未用 `ballDrop`（右一强制 ringPulse）与 `chapterCard`（展示镜头 章节卡=false）。

---

## 7. 三种任务 playbook

### A. 只改文案/要点/金句（最常用）

```bash
# 1) 改 videos/push5.json 对应镜头字段
python build.py --video push5
node render.mjs --still --seg <段> --at <秒> --out tmp_文案检查.png
node render.mjs --seg <段> --out doc/样片_文案_<说明>.mp4
# 用户确认后
node render.mjs --all --out 成片_push5.mp4
```

段序号 0 基：0=展示，1..5=动作镜头，6=展示（push5）。

### B. 只改动效/布局

```bash
# 改 effects.js / render.js / index.html / template.json / build.py
python build.py --video push5
node render.mjs --audit
node render.mjs --still --seg <段> --at <秒> --out tmp_动效检查.png
node render.mjs --seg <段> --out doc/样片_动效_<说明>.mp4
# 用户确认后才 --all --out 成片_push5.mp4
```

规律：**2–3 张关键帧 + 1 段样片**就够判断；不要用全片验证小改动。

### C. 换新视频

```bash
# 1) 先把多段素材剪成一个底片（本工具不做拼接）
# 2) 分析镜头/节拍
python analyze.py --video 新片.mp4 --out videos/<slug>.rides.json
# 3) 复制 videos/push5.json → videos/<slug>.json，改文案/素材/动作序列
# 4) BGM 拍点（可选但推荐）
python tools/beat_analyze.py --video <slug>
# 5) 构建
python build.py --video <slug>
node render.mjs --audit
# 6) 先样片
node render.mjs --seg 0 --out doc/样片_<slug>_0.mp4
```

新视频 `动效` 可以留空，`build.py` 会按动作序号轮换默认池。确认画面/节奏后再固化每镜动效。

### D. 新增区域/新动效

1. `template.json` 加区域（id/类型/布局/效果链）。
2. `index.html` 加 `.r-<id>` 和内部 DOM 样式。
3. `render.js` 的 `buildRegions` / `fillRegions` 加区域构造与文案填充。
4. `effects.js` 加原语；必须在 `buildTimeline` 段级复位中清理它新增的类名/内联状态。
5. `build.py` 加该区域的默认效果/字段映射。
6. 用 `tools/probe.mjs --what list/svg/segs` 验证 DOM/时间轴。

### E. 只排查（不出片）

```bash
node tools/probe.mjs --what segs     # 段映射
node tools/probe.mjs --what steps    # 底部块进度
node tools/probe.mjs --what counts   # 计数进位
node tools/probe.mjs --what round2   # 跨段类名/闪环残留
node tools/probe.mjs --what svg      # 圆环/水位 SVG
node render.mjs --audit              # 区域溢出画布
```

---

## 8. 渲染契约与铁律

### 8.1 命令

| 命令 | 作用 |
|---|---|
| `python build.py --video <slug>` | 生成 `shots.json` + `content.json` |
| `python build.py --video <slug> --use-reps` | 用 `.reps.json` 覆盖动作镜头 beats |
| `node render.mjs --audit` | 只查各段区域是否溢出画布，不出片 |
| `node render.mjs --still --seg N --at S --out a.png` | 单帧 PNG |
| `node render.mjs --seg N --out a.mp4` | 单段/多段样片（0 基） |
| `node render.mjs --all --out 成片_<slug>.mp4` | 全片 |
| `node render.mjs --seg N --canvas 1280x720` | 临时换画布 |

`render.mjs` **没有 `--help`**；传 `--help` 会被当成无参调用并渲染第 0 段，别用它探测参数。

### 8.2 硬规则

1. **默认禁止直接 `--all`。** 先关键帧 + 样片，用户确认「可以/没问题/出全片」后才全片。
2. 全片前先 `--audit`。
3. `shots.json` / `content.json` 是生成物，不手改。
4. 时间是 30fps 整数帧；改 beats/时间必须保帧号有效位（`round(f*30)/30`）。
5. 零时长 `set` 在 t=0 不渲染，seek 用 `EPS=0.002`。
6. GSAP `'+=x'` 是相对**时间轴末尾**，不是相对当前效果；多效果同段要用绝对时间。
7. `render.js` 只认 `template.json` / `content.json` / `shots.json` 三个文件名。
8. DOM 跨段复用：段级复位必须清 `.on/.glitching/.burst/.sparks`、`.ring-scan/.ring-tag`、`.beat-bars` 等新增状态。

### 8.3 全片回归

```bash
ffmpeg -i 成片_push5.mp4 -map 0:v -f framemd5 - 2>/dev/null | tail -n +2 | awk '{print $4}' > new.framemd5
```

当前 1920×1080 / 30fps；push5 全片 2089 帧 / 69.633s（成片 `成片_push5.mp4`）。

---

## 9. 已知坑（踩过）

- `npm run build` 已绑定 `push5`；换片时用 `python build.py --video <slug>`。
- `node render.mjs --help` 会直接渲 `--seg 0`，生成 `样片.mp4`。
- 右一 `ballDrop` 是旧配置；build 对 push5 强制 `ringPulse`。改文案时不要被历史 json 的 `右一` 误导。
- 右一卡需要 `.beats.json` 才会跳动；没有 beats 文件时卡是静态的。
- 右一卡 right 小于 24% 会压到右三圆环；当前 `template.json` 用 right24/top30。
- 金句 `top` 低于 52% 且字号大于 40px 会压到左五「次数」；push5 用 top53%、left3.2%、34px，左五「次数」在 top66%，不重叠。
- 左五 `countUp` 在 `from=to=6` 时是定格数字，不会滚动；要与手动计数并存就保持 from=to。
- 列表动效必须按 `.pts li` 逐条，不能改回 `el.children`（否则 01/02/03 同时出现）。
- DOM 跨段复用会残留类名/内联样式；新增动效必须补 `buildTimeline` 复位。
- `--audit` 只查溢出，不查文字对不对、动效语义合不合适。
- `analyze.py` 只给镜头/运动曲线；不要指望它自动命名动作。
- `effect_audit.py` 已识别 18 原语（含 `ringScan/ringBeat`）；push5 当前 16/18，未用 `ballDrop/chapterCard` 属配置取舍，不用硬凑。

---

## 10. Agent 操作契约

接手时按这个顺序：

1. **先判断任务类型**：换视频 / 改文案 / 改动效 / 只排查。
2. **先读**：`videos/<slug>.json`、`videos/<slug>.rides.json`、`videos/<slug>.beats.json`，再看 `build.py` 当前 `DEFAULT_FX` 和特殊规则。
3. **不要先跑全片**。先 `build`，再 `--audit`，再 `--still`，再 `--seg`。
4. **改完必须验证**：关键帧看文字/层级/溢出；样片看动效节奏；`--audit` 看边界。
5. **报告要写清楚**：改了哪些文件、哪一段、哪一秒、用的命令、输出路径、还没验证什么。
6. **不要伪造完成**：没出全片就说「样片」；没确认次数就说「候选」。

推荐给用户的回报格式：

```
已改：videos/push5.json 镜头3 副标 + effects.js ringPulse
已验证：node render.mjs --still --seg 1 --at 8 → tmp_check.png
样片：doc/样片_xxx.mp4（11.4s）
未做：全片；等确认后再 --all
```

---

## 11. 当前示例：push5

| 项 | 值 |
|---|---|
| slug | `push5` |
| 底片 | `底片_push5.mp4`（单文件，69.6s） |
| BGM | `音乐_2min.wav` |
| 成片 | 69.633s / 2089 帧 / 1920×1080 / 30fps |
| 结构 | 展示 0–5.867s；动作 5.867–61.967s（5 段，每段 9.4–12.0s，各 6 次）；尾展示 61.967–69.633s |
| 动作 | 单臂高位下拉 / 单臂坐姿下拉 / 坐姿划船 / 器械下拉 / 器械划船 |
| 关键帧/样片 | 不保留旧样片；需要时按需生成（`node render.mjs --still` / `--seg N`） |
| 旧成片 | `整片.mp4`（back_day 基线，69.933s / 2098 帧） |

当前动效状态：

- 右上 `BGM/BEAT` 鼓点卡：`videos/push5.beats.json`（bpm 83.35，167 拍），`ringPulse` 常驻，跨镜头。
- 右三：`sweepRing / eqGrid / ringScan / ringBeat` 四选一（push5 依次 sweepRing → eqGrid → ringScan → ringBeat → sweepRing）。
- 左五「次数」：`countUp` 显示 `6 次`（from=to=6 定格），5 个动作镜头都开，展示镜头隐藏。
- 金句：左侧 3.2% / top53% / 34px 绿白字，`quoteSticker3D`；落点后 0.28s 衰减余震，详见 `doc/金句动效库.md`。
- 右一卡位置：`template.json` right24 / top30；`push5.json` 已写 `右一:ringPulse`。
- 展示镜头：`章节卡:false` + 金句开启，所以 chapterCard 当前不用。

---

## 12. 快速命令卡

```bash
cd "E:\总入口\新模板"

# 构建当前示例
python build.py --video push5

# 只查溢出
node render.mjs --audit

# 单帧
node render.mjs --still --seg 1 --at 8 --out tmp_check.png

# 单段样片（0 基）
node render.mjs --seg 1 --out doc/样片_check.mp4

# 全片（用户确认后）
node render.mjs --all --out 成片_push5.mp4

# BGM 拍点
python tools/beat_analyze.py --video push5

# 行程候选/应用
python tools/reps.py --file 底片_push5.mp4 --start 8.5 --lead 0.8 --shot 2 --out videos/push5.reps.json
python build.py --video push5 --use-reps

# 探针
node tools/probe.mjs --what segs
node tools/probe.mjs --what counts
node tools/probe.mjs --what round2
```

---

## 13. 维护这份文档

- 改动区域/动效/默认链后，同步更新第 5、6、9 节。
- 换当前示例后，同步更新第 11 节和 README/AGENTS 的「当前唯一示例」。
- 不要在这份文档里写「全自动」；能力边界以第 2 节为准。
