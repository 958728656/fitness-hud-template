# Fitness HUD Template · 健身训练视频 HUD 动效管线

给原始健身训练视频一键叠加电影级 HUD 文字动效层，支持 **16:9 横屏 & 9:16 原生竖屏**、**原始多片段目录自动去废头尾 + 开场 Hook 拼片**、**MediaPipe 33 点骨骼动作实时计数同步**、**原声 + BGM + 同步微音效混音**，以及成片后的**固定风格双比例封面（含「第XX天」打卡标识）+ 短视频流量发布方案**。

> 本模板为 **AI Agent 原生友好架构**：用 Claude Code / Cursor / Codex / Antigravity / Windsurf 打开本目录即可自动读取 [AGENTS.md](AGENTS.md) 与 [CLAUDE.md](CLAUDE.md) 按铁律执行或二次魔改。
> - 完整操作流程：[docs/使用说明书.md](docs/使用说明书.md)
> - Agent 能力边界与开发手册：[docs/模板使用说明书_Agent版.md](docs/模板使用说明书_Agent版.md)

---

## 一、快速开始（5 分钟配好环境）

### 1. 基础环境
- **Node.js** 18+
- **Python** 3.10+
- **ffmpeg**（需加入系统 `PATH`）
- **Chrome 或 Edge 浏览器**（自动探测，也可用环境变量 `CHROME_PATH` 指定）

### 2. 安装依赖
```bash
git clone https://github.com/958728656/fitness-hud-template.git
cd fitness-hud-template

npm install
pip install -r requirements.txt
```

### 3. 验证安装
```bash
node render.mjs --help
node tools/publish.mjs --help
```

> 仓库已内置轻资产：`assets/sfx/*.wav`（4 种同步微音效）、`models/pose_landmarker_full.task`（MediaPipe 骨骼模型）与 1 首示例 BGM（`音乐_2min.wav`），克隆即可离线运行。

---

## 二、用 AI Agent 直接开干（推荐用法）

用任意支持代码/终端的 AI Agent 打开本项目目录，直接发下面任一句：

### 场景 A：把今天拍的健身素材目录做成成片 + 封面 + 发布方案
```text
先读 AGENTS.md。这是我今天的训练素材目录：<你的视频文件夹路径>，
竖屏 9:16，主题色用燃血橙（或你想要的颜色），今天是坚持健身第 100 天。
先帮我分析素材、识别动作并产出方案表给我确认，不要直接出全片。
```

### 场景 B：在模板基础上二次魔改风格
```text
先读 AGENTS.md 和 docs/模板使用说明书_Agent版.md。
我想把模板改造成自己的风格：
1. 主题强调色改成冷青蓝 #00e5ff
2. 封面右上角品牌改成我自己的名字「XXX / 训练日志」
3. 动作要点字号再大一点
改完后先出关键帧给我看效果。
```

---

## 三、完整命令行管线

```bash
# 1) 多片段原始目录自动去废头尾 + 开场 Hook 拼接底片（单条长片直接用 analyze.py）
python -X utf8 tools/assemble.py --dir <原始视频目录> --slug my_vlog --hook

# 2) 提取 BGM 鼓点（供右上角 BEAT 卡跟随律动）
python -X utf8 tools/beat_analyze.py --video my_vlog

# 3) MediaPipe 骨骼追踪：帧级精准动作计数 + 15fps 实时水位曲线
python -X utf8 tools/rep_sync.py --video my_vlog

# 4) 确认 videos/my_vlog.plan.md 方案后，写好 videos/my_vlog.json 并构建
python -X utf8 build.py --video my_vlog --use-reps
node render.mjs --audit

# 5) 先出关键帧与单段样片确认视觉（铁律：未确认不跑 --all）
node render.mjs --still --seg 1 --at 2.8 --out 预览_要点.png
node render.mjs --seg 1 --out 样片_1.mp4

# 6) 确认没问题后渲染完整成片（含原声/BGM/同步微音效与响度归一化）
node render.mjs --all --out 成片_my_vlog.mp4

# 7) 生成固定风格双比例封面（9:16 + 3:4，带「第XX天」）+ 短视频流量发布方案
node tools/publish.mjs --video my_vlog --day 100
```

---

## 四、核心文件地图

| 文件 / 目录 | 作用 |
|---|---|
| `index.html` / `render.js` / `effects.js` / `template.json` | HUD 渲染引擎（18 种区域原语 + 7 种金句原语 + 9:16 竖屏自适应 + 4.8s 自动清屏 + 实时水位计数 + 收尾总结卡） |
| `render.mjs` | 无头浏览器逐帧截透明层 + ffmpeg 音画合成器（`--audit` / `--still` / `--seg` / `--all` / `--fit blur\|pad\|crop`） |
| `build.py` | 单入口构建：读 `videos/<slug>.json` + `rides/reps/beats` → 生成 `shots.json` 与 `content.json` |
| `tools/assemble.py` | 原始视频目录自动组装（自动纠正旋转、去废头尾、开场 Hook 混剪、出方案骨架） |
| `tools/rep_sync.py` | MediaPipe 33 点骨骼动作计数与实时相位曲线同步引擎 |
| `tools/beat_analyze.py` | librosa BGM 鼓点提取 |
| `tools/publish.mjs` + `cover.html` | 固定风格双比例封面（9:16 + 3:4，含「第XX天」）与流量导向标题/正文/标签生成器 |
| `tools/effect_audit.py` / `tools/probe.mjs` | 动效原语覆盖审计 & DOM/时间轴调试探针 |
| `videos/chest_v.json` / `videos/push5.json` | 9:16 竖屏 & 16:9 横屏参考范本配置 |
| `AGENTS.md` / `CLAUDE.md` | Agent 协作铁律与架构速览 |

---

## 五、核心特性一览

- **横竖双画布自适应**：`1920×1080` 横屏与 `1080×1920` 原生竖屏自动切换专属版式；竖屏自带轻透黑幕 + 前 4.8s 展示粗黑体要点与避坑对比、随后优雅上滑清屏把画面还给肌肉细节。
- **全局一键换肤**：只需修改 `videos/<slug>.json` 中 `meta.强调色`（如 `#ff5e00` 燃血橙、`#c6ff00` 荧光绿、`#00e5ff` 电光青），全片 HUD 与封面自动同步衍生明暗色阶。
- **帧级骨骼动作同步**：用 MediaPipe 方向性生物力学信号驱动右下角实时水位计数，解决传统像素帧差半拍偏移、停顿误计与镜面翻转问题。
- **收尾战报卡 + 全亮进度条**：自动汇总动作数、总次数、时长与高频肌群标签，底部动作块条全部点亮扫光。
- **固定系列封面 + 流量发布套件**：成片确认后 2 秒生成统一风格 9:16 & 3:4 封面和可直接复制的抖音/小红书/视频号标题、正文、分层标签与置顶评论话术。
