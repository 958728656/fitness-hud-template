#!/usr/bin/env node
/**
 * 固定风格短视频发布套件生成器：成片确认后一键生成
 *   1) 封面_<slug>.png        (1080×1920 9:16 封面，核心文字落在中心 3:4 安全区)
 *   2) 封面_<slug>_3x4.png    (1080×1440 3:4 封面，适配小红书/抖音主页/B站竖卡)
 *   3) videos/<slug>.publish.md（流量导向标题、正文、分层标签、置顶评论话术）
 *
 * 用法：
 *   node tools/publish.mjs --video chest_v --day 653
 *   node tools/publish.mjs --video chest_v --day 653 --at 83.0 --no-md
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import { fileURLToPath } from 'url';
import { execFileSync } from 'child_process';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const arg = (k, def = null) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : def; };

if (args.includes('--help') || args.includes('-h') || !arg('video')) {
  console.log(`用法：
  node tools/publish.mjs --video <slug> [--day 653] [--at 83.0] [--title 主标] [--sub 副标] [--no-md]

说明：
  读取 videos/<slug>.json（及 rides/reps），在固定风格模板 cover.html 上渲染：
    - 封面_<slug>.png      (1080×1920, 9:16)
    - 封面_<slug>_3x4.png  (1080×1440, 3:4)
    - videos/<slug>.publish.md（多平台高点击标题、正文、分层标签与互动话术）`);
  process.exit(0);
}

const SLUG = arg('video');
const NO_MD = args.includes('--no-md');
const vPath = path.join(ROOT, 'videos', `${SLUG}.json`);
if (!fs.existsSync(vPath)) throw new Error(`找不到配置文件：${vPath}`);

const v = JSON.parse(fs.readFileSync(vPath, 'utf8'));
const ridesPath = path.join(ROOT, 'videos', `${SLUG}.rides.json`);
const repsPath = path.join(ROOT, 'videos', `${SLUG}.reps.json`);
const rides = fs.existsSync(ridesPath) ? JSON.parse(fs.readFileSync(ridesPath, 'utf8')) : { shots: [] };
const reps = fs.existsSync(repsPath) ? JSON.parse(fs.readFileSync(repsPath, 'utf8')) : null;
const pub = v['发布'] || {};

/* 1. 聚合动作、次数、肌群与时长 */
const cut = new Set((v['剪辑'] || {})['剔除镜头'] || []);
const repsByShot = new Map();
if (reps && Array.isArray(reps.shots)) {
  for (const s of reps.shots) repsByShot.set(Number(s.index ?? s.shot_index), (s.beats || []).length);
}
const actionShots = [];
const muscleSet = new Set();
let totalReps = 0;
let outroShot = null;

for (const sh of (rides.shots || [])) {
  if (cut.has(sh.index)) continue;
  const cfg = (v['镜头'] || {})[String(sh.index)];
  if (!cfg) continue;
  if (cfg['类型'] === '展示') {
    if (actionShots.length > 0) outroShot = sh;
    continue;
  }
  const n = repsByShot.has(sh.index) ? repsByShot.get(sh.index) : (sh.beats || []).length;
  totalReps += n;
  for (const tok of String(cfg['肌群'] || '').replace(/[、/]/g, '·').split('·')) {
    const t = tok.trim();
    if (t) muscleSet.add(t);
  }
  actionShots.push({
    index: sh.index,
    title: cfg['标题'] || '',
    muscle: cfg['肌群'] || '',
    tip: cfg['提示'] || '',
    points: cfg['要点'] || [],
    contrast: cfg['对比'] || [],
    reps: n,
    start: sh.start,
    end: sh.end,
  });
}

const totalDur = Math.round(rides.duration || (rides.shots?.at(-1)?.end || 0));
const dayNum = arg('day') ?? pub['坚持天数'] ?? v.meta?.['坚持天数'] ?? '001';
const coverAt = Number(arg('at') ?? pub['封面时间'] ?? (outroShot ? ((outroShot.start + outroShot.end) / 2).toFixed(2) : 5.0));
const accent = v.meta?.['强调色'] || '#ff5e00';
const planName = v.meta?.['企划'] || '今日训练';
const dayTag = v.meta?.['天数'] || 'WORKOUT';
const brand = v.meta?.['品牌'] || 'PUSH';
const groupLabel = (v['全局区域'] || {})['左上'] || '力量训练';

const titleMain = arg('title') || pub['封面主标'] || planName;
const titleAccent = arg('sub') || pub['封面副标'] || `${actionShots.length}个动作练透`;
const kicker = pub['封面角标'] || `${groupLabel} · 动作细节全拆解`;
const bgPos9 = pub['背景位置_9x16'] || '50% 22%';
const bgPos34 = pub['背景位置_3x4'] || '50% 16%';
const chips = pub['封面标签'] || [
  { b: String(actionShots.length).padStart(2, '0'), text: '个动作' },
  ...(totalReps ? [{ b: String(totalReps), text: '次实拍' }] : []),
  { text: '要点拆解', ghost: true },
];

/* 2. 找 Chrome */
function findChrome() {
  const home = os.homedir();
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(home, 'AppData\\Local\\Google\\Chrome\\Application\\chrome.exe'),
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean);
  for (const p of candidates) if (fs.existsSync(p)) return p;
  throw new Error('找不到 Chrome/Edge，请设置 CHROME_PATH');
}

/* 3. 提取封面底图 */
const srcVideo = path.join(ROOT, v['素材']['视频']);
if (!fs.existsSync(srcVideo)) throw new Error(`找不到底片：${srcVideo}`);
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cover_gen_'));
const rawFrame = path.join(tmpDir, 'hero.png');
execFileSync('ffmpeg', [
  '-y', '-ss', String(coverAt), '-i', srcVideo,
  '-frames:v', '1', '-q:v', '1', rawFrame,
], { stdio: 'ignore' });

/* 4. 本地静态服务 + Puppeteer 渲染 9:16 与 3:4 封面 */
const mime = { '.html': 'text/html; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg' };
const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  let f = null;
  if (urlPath === '/cover.html') f = path.join(ROOT, 'cover.html');
  else if (urlPath === '/hero.png') f = rawFrame;
  if (!f || !fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': mime[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const out9 = path.join(ROOT, `封面_${SLUG}.png`);
const out34 = path.join(ROOT, `封面_${SLUG}_3x4.png`);
const browser = await puppeteer.launch({
  executablePath: findChrome(),
  headless: 'new',
  args: ['--no-sandbox', '--disable-gpu', '--font-render-hinting=none'],
});

async function snap(width, height, ratio, bgPos, outPath) {
  const page = await browser.newPage();
  await page.setViewport({ width, height, deviceScaleFactor: 1 });
  await page.goto(`http://127.0.0.1:${port}/cover.html`, { waitUntil: 'networkidle0' });
  await page.evaluate((payload) => window.applyCoverData(payload), {
    ratio,
    accent,
    bg: '/hero.png',
    bgPos,
    day: dayNum,
    brandTop: `${brand} / ${dayTag}`,
    brandSub: pub['系列副标'] || '健身打卡实录',
    kicker,
    titleMain,
    titleAccent,
    chips,
  });
  await page.evaluate(async () => {
    const img = document.getElementById('bgImg');
    if (!img.complete) await new Promise(r => { img.onload = r; img.onerror = r; });
    if (document.fonts && document.fonts.ready) await document.fonts.ready;
  });
  await page.screenshot({ path: outPath, type: 'png' });
  await page.close();
}

try {
  await snap(1080, 1920, '9x16', bgPos9, out9);
  await snap(1080, 1440, '3x4', bgPos34, out34);
  console.log(`封面(9:16) → ${path.basename(out9)}  (1080×1920, 第${dayNum}天, t=${coverAt}s)`);
  console.log(`封面(3:4)  → ${path.basename(out34)}  (1080×1440, 第${dayNum}天, t=${coverAt}s)`);
} finally {
  await browser.close();
  server.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

/* 5. 生成流量导向发布方案 videos/<slug>.publish.md */
if (!NO_MD) {
  const mdPath = path.join(ROOT, 'videos', `${SLUG}.publish.md`);
  const topMuscles = [...muscleSet].slice(0, 5);
  const actionListLines = actionShots.map((a, i) => {
    const cue = a.contrast.length === 2 ? `避坑「${a.contrast[0]}」→ 记住「${a.contrast[1]}」` : (a.tip || a.points[0] || '');
    return `${i + 1}. **${a.title}**（${a.reps ? `${a.reps}次` : '完成'}）— ${cue}`;
  }).join('\n');
  const shortTags = actionShots.map(a => `#${a.title}`).join(' ');
  const durStr = `${Math.floor(totalDur / 60)}分${String(totalDur % 60).padStart(2, '0')}秒`;

  const md = `# 短视频发布方案：${planName}（坚持健身第${dayNum}天）

> 生成自 \`videos/${SLUG}.json\` · 成片 \`成片_${SLUG}.mp4\`（${durStr}，${actionShots.length} 动作 / ${totalReps} 次）

---

## 1. 固定风格封面（已生成）

| 版本 | 文件 | 分辨率 | 适用平台 |
|---|---|---|---|
| **9:16 竖屏封面** | \`封面_${SLUG}.png\` | 1080×1920 | 抖音主封面 / 视频号 / Reels（核心字已落在中心 3:4 安全区） |
| **3:4 信息流封面** | \`封面_${SLUG}_3x4.png\` | 1080×1440 | 小红书 / 抖音主页 3:4 瀑布流 / B站竖屏卡 |

- **系列视觉锤**：左上固定燃血边框 **「第 ${dayNum} 天」** + 四角 HUD 准星线 + 下半屏巨字标题（绝不遮挡面部与肌肉主体）
- **封面取帧时间**：底片 \`${coverAt}s\`（如需换帧可运行：\`node tools/publish.mjs --video ${SLUG} --day ${dayNum} --at <秒> --no-md\`）

---

## 2. 高点击率标题备选（按流量模型分 3 类）

### A. 坚持打卡反差流（主推：最易引发好奇与关注，适合抖音 / 视频号）
1. **坚持健身第${dayNum}天｜${planName}全记录，${actionShots.length}个动作把${topMuscles[0] || '目标肌群'}直接练爆！**
2. **自律第${dayNum}天：没有花里胡哨，${actionShots.length}个动作练透${groupLabel}（附避坑要点）**

### B. 干货收藏教程流（最易触发「收藏+完播」，适合小红书 / B站）
3. **练完胸总感觉肩膀代偿？坚持健身第${dayNum}天，${actionShots.length}个动作把发力细节拆给你看！**
4. **【建议收藏】${planName}保姆级跟练模板：${actionShots.length}个动作顺序+易错点一次讲透｜Day ${dayNum}**

### C. 简短情绪冲刺流（适合抖音极简标题）
5. **健身第${dayNum}天🔥 ${actionShots.length}个动作榨干${groupLabel}，最后一个动作直接力竭！**

---

## 3. 正文文案（可直接复制发布）

### 抖音 / 视频号精简高互动版
\`\`\`text
坚持健身第${dayNum}天🔥 今天安排「${groupLabel}」，全程${actionShots.length}个动作不划水，重点把每个动作的避坑点都标在画面里了👇

${actionListLines.replace(/\*\*/g, '')}

练完泵感直接拉满💪 建议先点赞收藏，下次练胸直接照着顺序练！
👇评论区聊聊：你练胸最容易借力的是哪个动作？或者今天练了哪一块？
\`\`\`

### 小红书干货收藏版
\`\`\`text
坚持健身第${dayNum}天打卡！✅
很多人练胸练完只有肩膀酸、胸肌没感觉，其实问题往往出在「沉肩、肘位、顶峰控制」这几个小细节上。今天把整套${groupLabel}的 ${actionShots.length} 个动作 + 避坑口诀整理进视频里，跟着练一遍就能找到明显泵感：

${actionListLines}

📌 动作顺序逻辑：复合推举先上重量 → 孤立夹胸挤爆中缝 → 三头收尾彻底榨干
⏱ 视频时长：${durStr}（前几秒看避坑要点，后面专注看发力轨迹）

记得【点赞+收藏】防走丢！你坚持健身第几天了？评论区一起打卡🔥
\`\`\`

---

## 4. 分层流量标签（直接复制）

- **抖音 / 视频号（选 5–8 个精准词，勿堆砌）**：
  \`#健身第${dayNum}天 #健身打卡 #练胸 #胸肌训练 #力量训练 #健身干货 #自律 #每天坚持锻炼\`

- **小红书（泛词 + 垂直词 + 动作词，10–12 个）**：
  \`#健身打卡 #坚持健身第${dayNum}天 #练胸日 #胸肌训练 #三头肌训练 #健身新手 #增肌减脂 #动作教学 ${shortTags}\`

---

## 5. 发布提流实操清单（评论区 & 完播率）

1. **发后 1 分钟内自抢「置顶评论」**（撬动评论率与二次停留）：
   > 「今天是坚持健身第${dayNum}天！需要这套动作组次安排的兄弟评论区扣 1，或者说说你最难找发力感的动作，我逐条回👇」
2. **封面选定**：抖音上传时直接选 \`封面_${SLUG}.png\`（主页 3:4 预览会自动稳稳落在安全框内）；小红书首图直接上传 \`封面_${SLUG}_3x4.png\`。
3. **音频提醒**：成片已自带原声 + BGM + 计数微音效，上传时平台原声保持 100%，不要额外叠平台 BGM 避免打架。
`;

  fs.writeFileSync(mdPath, md, 'utf8');
  console.log(`发布方案   → videos/${SLUG}.publish.md`);
}
