# AGENTS.md — 新会话上下文速览（文字动效项目）

> 本文件给新会话/AI 助手用：30 秒了解本项目是什么、流程怎么走、找哪个文件。
> 完整 Agent 使用说明（能力边界 / 数据模型 / playbook / 已知坑）：[docs/模板使用说明书_Agent版.md](docs/模板使用说明书_Agent版.md)。
> 对外使用流程（视频目录 → 方案 → 确认 → 成片）：[docs/使用说明书.md](docs/使用说明书.md)。
> 最后更新：2026-12-10（当前示例改为 push5；清理旧素材与旧配置）

## 一句话

给训练视频叠加 HUD 文字动效层：镜头语义识别 → `build.py` 生成渲染配置 → GSAP 时间轴逐帧截图 → ffmpeg 叠底片 + BGM 合成 `成片_<slug>.mp4`。
当前示例：`videos/push5.json`（5 动作 × 6 次 + 首尾展示镜头，成片 `成片_push5.mp4`，69.63s / 2089 帧，含 BGM + 金句）；`videos/back_day.json` 是旧示例（69.93s / 2098 帧，基线 `整片.mp4`）。
**默认画布 1920×1080（16:9）**，动效层按 544×408 设计稿等比放大（`--k = 舞台高/408`）；底片非 16:9 时默认 `pad` 补边，`crop` 可裁满。

## 渲染流程铁律（2026-12-08 用户确认，必须遵守）

**默认禁止直接 `node render.mjs --all`。** 任何文案/动效/布局改动，先出「改动点关键帧 + 样片」，等用户明确确认「没问题」后，才允许渲染全片。

**新视频/新目录先出方案：** 收到视频目录后，先产出 `videos/<slug>.plan.md`（动作名 / 要点讲解 / 金句 / 每镜动效），用户确认前不写 `videos/<slug>.json`、不 build、不渲染。流程见 `docs/使用说明书.md`。

1. **关键帧**：只截改动镜头、改动时间点，2–3 张
   `node render.mjs --still --seg <段序号> --at <秒> --out 预览_<说明>.png`
2. **样片**：只渲改动段，9–20 秒
   `node render.mjs --seg <段序号> --out 样片_<说明>.mp4`
3. **等用户确认**：用户回复「可以 / 没问题 / 出全片」之前，不跑 `--all`。
4. **全片**：确认后才 `node render.mjs --all --out 成片_<slug>.mp4`；渲染前先 `node render.mjs --audit`。
5. **发布套件（成片确认无误后自动产出）**：成片没问题后，运行 `node tools/publish.mjs --video <slug> --day <坚持天数>`，一键生成固定风格双比例封面（`封面_<slug>.png` 9:16 + `封面_<slug>_3x4.png` 3:4，左上带「第XX天」）以及流量导向发布方案 `videos/<slug>.publish.md`（高点击标题、正文、分层标签、置顶评论话术）。

不要用全片验证小改动，不要连续多次全片；改多处时先把所有改动做完，再一次出关键帧/样片。

## 流程（换视频 = 3 步；改文案/动效 = 2 步）

`<slug>` 为视频标识（当前是 `push5`；`npm run build` 已绑定 push5，换片请直接 `python build.py --video <slug>`；整片请 `node render.mjs --all --out 成片_<slug>.mp4`，不带 `--out` 会覆盖 `整片.mp4` 基线）。

```
# A. 换新视频
1) python tools/assemble.py --dir <原始目录> --slug <slug> --hook       # 多片段目录自动去废头尾 + 开场 Hook 拼底片（单条长片直接 analyze.py）
   python tools/beat_analyze.py --video <slug>                          # BGM 拍点 → videos/<slug>.beats.json（ringPulse 跟随鼓点）
   python tools/rep_sync.py --video <slug>                              # MediaPipe 骨骼追踪：帧级精准动作计数 + 实时水位曲线 → videos/<slug>.reps.json
2) 建 videos/<slug>.json（先出 videos/<slug>.plan.md 等确认后再写）
3) python build.py --video <slug> --use-reps # 生成 shots.json + content.json
   node render.mjs --seg 1                   # 先出样本段给用户看（段 0=展示，段 1=第一个动作）
   # 用户确认后才：node render.mjs --all --out 成片_<slug>.mp4   # 渲染 + 合成
   # 成片确认无误后：node tools/publish.mjs --video <slug> --day <坚持天数>   # 生成固定风格封面 + 标题/正文/标签发布方案

# B. 改当前视频的文案/动效（最常用）
1) 改 videos/push5.json 对应镜头字段
2) python build.py --video push5
3) 先出改动点关键帧 + 样片（见「渲染流程铁律」），用户确认后再 npm run render

# C. 只看某一段样片 / 单帧 / 溢出审计
node render.mjs --seg 1                     # 段序号（0 基；0=展示，1..5=动作）→ 样片_1.mp4
node render.mjs --still --seg 1 --at 2      # → 预览.png（调文案最快）
node render.mjs --audit                     # 只查区域是否溢出画布
```

## 文件地图（谁负责什么、什么时候可以改）

| 文件 | 角色 | 修改时机 |
|---|---|---|
| `index.html` | DOM 骨架 + 全部区域 CSS（`.r-*`） | 新增/改区域样式时 |
| `render.js` | 渲染引擎：fetch 三个 json → buildRegions / fillRegions / buildTimeline | 加区域类型/修渲染 bug 时 |
| `effects.js` | 18 种区域动效原语 + 7 种金句原语 + stepProgress/waterCount 等 | 新增原语/修动效 bug 时 |
| `template.json` | 区域集布局与类型（区域名：左上、左二、左三、动作名单、对比、左四、左五、右一、右二、右三、强调线、章节卡、金句、底部） | 加区域/调布局时 |
| `render.mjs` | puppeteer 逐帧截图 + ffmpeg 合成（`--all` 整片 / `--seg N` 样片 / `--still` 单帧 / `--audit` 溢出审计） | 基本不改 |
| `analyze.py` | 素材分析：场景切分 + 帧差运动曲线找行程转折点 → beats（`--reps` 可叠加 reps 候选） | 基本不改 |
| `tools/assemble.py` | 原始视频目录自动组装：识别旋转/去废头尾/开场 Hook 拼底片，生成 `底片_<slug>.mp4`、`rides.json`、`beats.json` 与 `plan.md` 骨架 | 新视频目录进来时 |
| `tools/reps.py` | 动作行程初检（供 `assemble.py` 调用）：自动去黑边 + 灰度周期检测 | 自动切段用 |
| `tools/rep_sync.py` | **骨骼动作实时同步引擎**：MediaPipe 33 点姿态追踪，精准判定动作次数并导出 15fps 实时相位曲线 → `videos/<slug>.reps.json` | 动作计数与水位同步 |
| `tools/gen_sfx.py` | 微音效合成器：零依赖生成 `assets/sfx/{tick,whoosh,cut,strike}.wav` | 重建音效资产时 |
| `build.py` | **单入口构建**：视频 json + rides → shots.json（段表+效果链）+ content.json（区域默认+每镜 rides） | 动作逻辑级变更时 |
| `videos/<slug>.json` | **视频语义数据（换视频只动这里）**：meta/素材/剪辑帧偏移/动作序列/章节卡/每镜区域/全局区域/要点库 + 每镜头 文案与动效选择 | 改文案/动效/计数 |
| `videos/<slug>.plan.md` | **方案表（确认前）**：动作名/要点/金句/每镜动效；确认后内容并入 json | 新视频、改内容前 |
| `videos/<slug>.rides.json` | analyze.py 产出的镜头边界 + beats（不手改） | 重新 analyze 时 |
| `shots.json` / `content.json` | **生成物，勿手改**（build.py 会重写；render.js 只认这两个文件名 + template.json） | 不手改 |
| `tools/probe.mjs` | 通用调试探针：`--what steps/round2/svg/list/counts/segs`（DOM/时间轴核验，不渲染出片） | 排查用 |
| `tools/effect_audit.py` | 动效覆盖审计：读 `shots.json` 统计真实原语次数、每镜左侧指纹、重复组合 | 改完 `videos/<slug>.json` 后 |
| `tools/beat_analyze.py` | BGM 节拍分析：librosa 提取 BPM/拍点 → `videos/<slug>.beats.json`，供 `ringPulse` 跟随鼓点 | 换 BGM 时 |
| `cover.html` / `tools/publish.mjs` | **固定风格封面 & 发布套件**：成片确认后一键产出 `封面_<slug>.png`（9:16）+ `封面_<slug>_3x4.png`（3:4，含「第XX天」系列标识）与 `videos/<slug>.publish.md`（标题/正文/标签） | 成片确认后自动跑 |

## 动效语义（当前定稿，改动前先与用户确认）

- **恒定项**（不轮换）：底部「块进度」stepProgress（push5 为 5 块 = 序号+动作名，每进入一个动作镜头点亮下一块，展示镜头整块隐藏）；右二「水位计数」waterCount（有计数的动作镜头恒定，按 beats 进位）；强调线 lineDraw（动作镜头恒定）；**左五「次数」countUp**（有计数时显示 `n 次`；push5 为 from=to=6 的定格数字，展示/无计数隐藏）；**右一 ringPulse**（push5 显式固定，ballDrop 分支不启用）。
- **轮换项**：左上/左二/左三/左四 每镜头按动作序号取模（`build.py` 的 `DEFAULT_FX`）；**右三** 4 路轮换 `sweepRing` / `eqGrid` / `ringScan` / `ringBeat`（push5 顺序：seg2 sweepRing、seg3 eqGrid、seg4 ringScan、seg5 ringBeat、seg6 sweepRing）。新视频不写「动效」字段即自动轮换。
- **覆盖**：`videos/<slug>.json` 的 `镜头.N.动效`（如 `{"左二": "glitch", "章节卡": false}`）显式指定；push5 已全部显式固化。`右三` 可写 `sweepRing/eqGrid/ringScan/ringBeat` 四选一。
- **18 区域原语**：slideIn、slideInSkew、countUp、shakeIn、staggerFill、fadeSwap、strikeSwap、glitch、eqBounce、eqGrid、sweepRing、ringPulse、ringScan、ringBeat、ballDrop、chapterCard、lineDraw、handWrite；另有 7 种金句原语（quoteSticker3D 等）与管线附加原语 stepProgress/waterCount/show/hide。当前 push5 覆盖 16/18：ballDrop 未用（右一强制 ringPulse）、chapterCard 未用（展示镜头 章节卡=false），以 `python -X utf8 tools/effect_audit.py` 输出为准。
- 类型分派：`镜头.类型` = `展示` → 章节卡配方（push5 展示镜头显式 `章节卡:false` + 金句开启）；`动作` → 常规配方。push5 5 个动作镜头均 `计数:6`；无计数的动作自动隐藏圆环/水位。
- 金句：push5 全部 7 段都走 `quoteSticker3D`（展示镜头也有）；动效为「落点 + 0.28s 衰减余震」，详见 `doc/金句动效库.md`。
- back_day 历史：源用 `底片_剪辑.mp4`、动作镜头前移 49 帧；push5 未剪底片，`剪辑.帧偏移: 0`，不要再套 49 帧。

## 渲染契约与已知坑（写新代码前必读）

- `render.js` 只认 `template.json / content.json / shots.json` 三个文件名；`fillRegions` 合并顺序 = content.json.区域 → ride.区域覆盖。
- DOM 跨段复用：`buildTimeline` 有段级复位（清除 `.on`/`.glitching` 类与 `.burst/.sparks` 内联样式），新增原语若改动全局类名/内联状态必须自查复位。
- 列表（`左四`）的 `staggerFill/eqBounce` 必须按 `.pts li` 逐条入场，不能改回 `el.children`（`el.children` 只有 `<ul>`，会导致 01/02/03 同时出现）。
- GSAP `'+=x'` 相对定位相对**时间轴末尾**而非当前效果——多动效同段时用绝对时间。
- 零时长 `set` 在 t=0 不渲染：seek 一律用 EPS=0.002。
- 时间是整数帧运算（30fps，`round(f*30)/30`），改 beats/时间前后要保帧号有效位。
- 整片回归验证用 framemd5 逐帧比对：
  ```bash
  ffmpeg -i 成片_push5.mp4 -map 0:v -f framemd5 - 2>/dev/null | tail -n +2 | awk '{print \$4}' > new.framemd5
  ```
  （`整片.mp4` 是 back_day 基线：1920×1080 / 30fps / 2098 帧 / 69.933s；当前示例 `成片_push5.mp4`：2089 帧 / 69.633s。对 back_day 回归时把输入换成 `整片.mp4`；旧 544×408 demo 仅作历史对照）

## 排查路径

- 内容文案不对 → 改 `videos/push5.json` 对应镜头 → `python build.py --video push5` → `node render.mjs --seg N` 看样片。
- 计数进位/数字不对 → `node tools/probe.mjs --what counts`。
- 跨段状态残留（类名/闪环）→ `node tools/probe.mjs --what round2` 或 `--what list`。
- 块条状态 → `--what steps`；SVG 结构 → `--what svg`；段映射总览 → `--what segs`。
- 识别（beats/镜头边界）不对 → 重跑 `analyze.py`（参数见其 docstring），结果只进 `videos/<slug>.rides.json`。
