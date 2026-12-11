/**
 * render.mjs — 动效层渲染（单段 / 整片 / 静帧 / 审计）
 *
 * 轨道 A：Chrome 只渲染「动效层」，背景透明，逐帧截图（不解码视频）
 * 轨道 B：ffmpeg 直接读取原视频
 * 合成：ffmpeg overlay，动效层叠在视频上
 *
 * 对齐策略（--all 整片）：
 *   每帧 k 一律对应视频时刻 k/FPS；段首全局帧 K_i = round(段起点×FPS)。
 *   帧进入新段时才重建时间轴段内偏移 t = k/FPS − 段起点。
 *   由此 PNG 序列与视频帧号严格一一对应，无累计漂移、无重复帧。
 *
 * 画布：
 *   默认读 template.json → meta.画布（可被 content.json 的 meta 覆盖）。
 *   动效层按 544×408 设计稿等比缩放（CSS --k = 画布高/408），
 *   所以 16:9 1080p 与 4:3 408p 的版式比例一致，只是分辨率不同。
 *
 * 用法：
 *   node render.mjs --seg 0 --out 单段.mp4          # 单段
 *   node render.mjs --all  --out 整片.mp4            # 全片连渲
 *   node render.mjs --still --seg 5 --at 2           # 单帧 PNG（调文案/动效最快）
 *   node render.mjs --audit                          # 只查各段区域是否溢出画布
 *   node render.mjs --seg 0 --canvas 1280x720        # 临时换画布
 *
 * Windows：
 *   Chrome 自动探测；也可 CHROME_PATH="C:\...\chrome.exe" node render.mjs ...
 *   临时帧目录用系统 tmp，不再写 /tmp。
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log(`用法：
  node render.mjs --audit                                  # 多帧溢出 + 区域重叠审计
  node render.mjs --still --seg N --at S --out 预览.png     # 单帧预览（0 基）
  node render.mjs --seg N --out 样片.mp4                    # 单段样片（含原声/BGM/SFX）
  node render.mjs --all --out 成片_<slug>.mp4               # 整片渲染（确认后再跑）

可选参数：
  --canvas WxH       覆盖画布分辨率（默认读 template.json，1920x1080）
  --fit blur|pad|crop 画面适配模式（blur=模糊补边去黑边，pad=黑边，crop=裁满）
  --fps 30           帧率
  --no-sfx           关闭 HUD 同步微音效
  --no-orig-audio    不混入底片原声
  --keep             保留临时帧目录`);
  process.exit(0);
}
const arg = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : d; };

const ROOT = process.cwd();
const FPS = Number(arg('fps', 30));
const EPS = 0.002;   /* 时间轴起点微偏：零时长 set 在 t=0 不渲染，避开该边界 */
const ALL = args.includes('--all');
const STILL = args.includes('--still');
const AUDIT = args.includes('--audit');
const KEEP = args.includes('--keep');
const NO_SFX = args.includes('--no-sfx');
const NO_ORIG_AUDIO = args.includes('--no-orig-audio');
const FIT_ARG = arg('fit', null);
const SEG = Number(arg('seg', 0));
const AT = Number(arg('at', 1));
const OUT = arg('out', STILL ? '预览.png' : ALL ? '整片.mp4' : '样片.mp4');
const CANVAS_ARG = arg('canvas', null);
const FRAMES = path.join(os.tmpdir(), `motion_frames_${process.pid}`);

/* ---------- 0. Chrome 探测（跨平台） ---------- */
function findChrome() {
  const home = os.homedir();
  const cands = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(home, 'AppData', 'Local', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(home, 'AppData', 'Local', 'Chromium', 'Application', 'chrome.exe'),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const p of cands) if (fs.existsSync(p)) return p;
  const w = process.platform === 'win32'
    ? spawnSync('where', ['chrome.exe'], { encoding: 'utf8' })
    : spawnSync('which', ['google-chrome'], { encoding: 'utf8' });
  if (w.status === 0) {
    const p = w.stdout.split(/\r?\n/).map(s => s.trim()).find(Boolean);
    if (p && fs.existsSync(p)) return p;
  }
  throw new Error('找不到 Chrome。请安装 Chrome，或设 CHROME_PATH 指向 chrome.exe');
}
const CHROME = findChrome();

function parseCanvas(s) {
  const m = /^(\d+)\s*[xX×]\s*(\d+)$/.exec(String(s || '').trim());
  return m ? { 宽: Number(m[1]), 高: Number(m[2]) } : null;
}

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.json': 'application/json', '.mp4': 'video/mp4', '.wav': 'audio/wav',
  '.png': 'image/png', '.css': 'text/css', '.woff2': 'font/woff2',
};

/* ---------- 1. 静态服务器（端口交给系统分配，避免 8123 被占） ---------- */
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split('?')[0]);
  if (rel === '/favicon.ico') { res.writeHead(204); res.end(); return; }
  const p = path.join(ROOT, rel === '/' ? '/index.html' : rel);
  fs.readFile(p, (e, d) => {
    if (e) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(p)] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(d);
  });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const PORT = server.address().port;

/* ---------- 2. 打开页面 ---------- */
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  protocolTimeout: 600000,
  args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio', '--hide-scrollbars'],
  defaultViewport: { width: 544, height: 408, deviceScaleFactor: 1 },
});
const page = await browser.newPage();
page.on('pageerror', e => console.error('[页面错误]', e.message));
page.on('console', m => { if (m.type() === 'error') console.error('[console]', m.text()); });

await page.goto(`http://127.0.0.1:${PORT}/index.html`, {
  waitUntil: 'domcontentloaded', timeout: 60000,
});
await page.waitForFunction(
  () => typeof SHOTS !== 'undefined' && SHOTS.length > 0 && document.querySelector('.r-watercount'),
  { timeout: 30000 });

/* ---------- 3. 段信息、画布、时间轴构建 ---------- */
const meta = await page.evaluate(() => ({
  n: SHOTS.length,
  segs: SHOTS.map(s => ({ id: s.id, from: s.from, to: s.to, effects: s.effects || [] })),
  video: (CONTENT.meta && CONTENT.meta.视频) || TPL.素材.视频,
  bgm: (CONTENT.meta && CONTENT.meta.BGM) || TPL.素材.BGM || null,
  audio: (CONTENT.meta && CONTENT.meta.音频) || (TPL.meta && TPL.meta.音频) || {},
  canvas: (CONTENT.meta && CONTENT.meta.画布) || (TPL.meta && TPL.meta.画布) || null,
  fit: (CONTENT.meta && CONTENT.meta.适配) || (TPL.meta && TPL.meta.适配) || 'blur',
}));
if (FIT_ARG) meta.fit = FIT_ARG;

const canvas = parseCanvas(CANVAS_ARG) || parseCanvas(`${meta.canvas?.宽}x${meta.canvas?.高}`) || { 宽: 544, 高: 408 };
meta.canvas = canvas;
if (canvas.宽 !== 544 || canvas.高 !== 408) {
  await page.setViewport({ width: canvas.宽, height: canvas.高, deviceScaleFactor: 1 });
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
}
await page.evaluate(() => document.fonts.ready);
console.log(`画布 ${canvas.宽}×${canvas.高}  Chrome ${CHROME}`);
if (process.env.DEBUG_LAYOUT) {
  console.log(await page.evaluate(() => {
    const fx = document.querySelector('.fx-layer');
    const t = document.querySelector('.r-title');
    const s = document.querySelector('.r-sub');
    const r = el => { const b = el.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)]; };
    return {
      k: getComputedStyle(document.documentElement).getPropertyValue('--k'),
      inner: [innerWidth, innerHeight],
      fx: r(fx), fxZoom: getComputedStyle(fx).zoom, fxTf: getComputedStyle(fx).transform,
      title: getComputedStyle(t).fontSize, titleRect: r(t),
      sub: getComputedStyle(s).fontSize, subRect: r(s),
    };
  }));
}

await page.evaluate(() => {
  const v = document.querySelector('#srcVideo');
  v.pause(); v.muted = true; v.style.display = 'none';
  v.removeAttribute('src'); v.load();   /* 断开视频，避免下载/解码阻塞 */
  document.querySelector('#bgm')?.pause();
  document.querySelector('.ctl').style.display = 'none';   /* 成片不渲 UI 控制按钮 */
  document.querySelector('.decor').style.display = 'none'; /* 不把装饰底板烧进动效层 */
  document.querySelector('.stage').style.background = 'transparent';
  document.body.style.background = 'transparent';
  document.documentElement.style.background = 'transparent';
});

/* 在页内为第 i 段重建时间轴（fillRegions + buildTimeline） */
async function buildTimelineFor(i) {
  await page.evaluate(i => {
    const seg = SHOTS[i];
    const ride = CONTENT.rides.find(r => r.id === seg.ride) || {};
    fillRegions(TPL, CONTENT.区域, seg, ride);
    if (master) master.kill();
    master = buildTimeline(seg, ride, TPL);
    master.pause();
    master.time(0);
  }, i);
}

/* ---------- 4. 区域溢出 + 互撞审计（多帧事件点采样，只读不出片） ---------- */
function auditSampleTimes(seg) {
  const dur = Math.max(0.2, seg.to - seg.from);
  const raw = [Math.min(1.2, dur * 0.4), Math.min(3.0, dur * 0.75), Math.max(0.2, dur - 0.45)];
  for (const fx of seg.effects || []) {
    if (Array.isArray(fx.times) && fx.times.length) {
      if (fx.region === '金句') {
        fx.times.forEach(t => raw.push(t + 0.85));
      } else {
        raw.push(fx.times[fx.times.length - 1] + 0.55);
      }
    }
    if (fx.effect === 'summaryCard') raw.push((fx.at || 0.22) + 1.2);
    if (fx.effect === 'strikeSwap') raw.push((fx.at || 1.5) + 0.9);
  }
  const uniq = [];
  raw.map(t => Math.max(EPS, Math.min(dur - 0.05, t)))
    .sort((a, b) => a - b)
    .forEach(t => { if (!uniq.length || t - uniq[uniq.length - 1] >= 0.45) uniq.push(Number(t.toFixed(2))); });
  return uniq;
}

async function audit() {
  let badTotal = 0;
  let overlapTotal = 0;
  const IGNORE_PAIR = new Set(['强调线|左四', '左四|强调线']);
  for (let i = 0; i < meta.segs.length; i++) {
    const seg = meta.segs[i];
    await buildTimelineFor(i);
    const times = auditSampleTimes(seg);
    const seenOver = new Set();
    const seenHit = new Set();
    for (const t of times) {
      await page.evaluate(t => { stopDriver(); master.pause(); master.time(t); }, t);
      await new Promise(r => setTimeout(r, 35));
      const res = await page.evaluate(() => {
        const W = innerWidth, H = innerHeight, boxes = [];
        document.querySelectorAll('.region').forEach(el => {
          const cs = getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.05) return;
          const r = el.getBoundingClientRect();
          if (r.width < 2 || r.height < 2) return;
          boxes.push({
            region: el.dataset.region,
            left: Math.round(r.left), top: Math.round(r.top),
            right: Math.round(r.right), bottom: Math.round(r.bottom),
            w: Math.round(r.width), h: Math.round(r.height),
          });
        });
        return { W, H, boxes };
      });
      for (const b of res.boxes) {
        if (b.left < -2 || b.top < -2 || b.right > res.W + 2 || b.bottom > res.H + 2) {
          if (!seenOver.has(b.region)) {
            seenOver.add(b.region);
            badTotal++;
            console.log(`溢出 ${seg.id} @+${t}s:`, JSON.stringify({ ...b, W: res.W, H: res.H }));
          }
        }
      }
      for (let a = 0; a < res.boxes.length; a++) {
        for (let b = a + 1; b < res.boxes.length; b++) {
          const A = res.boxes[a], B = res.boxes[b];
          const pairKey = `${A.region}|${B.region}`;
          if (IGNORE_PAIR.has(pairKey) || seenHit.has(pairKey)) continue;
          const iw = Math.min(A.right, B.right) - Math.max(A.left, B.left);
          const ih = Math.min(A.bottom, B.bottom) - Math.max(A.top, B.top);
          if (iw > 4 && ih > 4) {
            const inter = iw * ih;
            const ratio = inter / Math.max(1, Math.min(A.w * A.h, B.w * B.h));
            if (ratio >= 0.15) {
              seenHit.add(pairKey);
              overlapTotal++;
              console.log(`重叠 ${seg.id} @+${t}s: ${A.region} × ${B.region} (${Math.round(ratio * 100)}%)`);
            }
          }
        }
      }
    }
  }
  console.log((badTotal || overlapTotal)
    ? `审计发现 ${badTotal} 处溢出 / ${overlapTotal} 处重叠`
    : `审计通过：${meta.segs.length} 段多帧采样无溢出、无区域重叠`);
}

if (AUDIT) {
  await audit();
  await browser.close();
  server.close();
  process.exit(0);
}

/* ---------- 5. 静帧模式（调文案/动效的最快回路） ---------- */
if (STILL) {
  const s = meta.segs[SEG];
  if (!s) throw new Error(`--seg ${SEG} 超出范围（共 ${meta.segs.length} 段）`);
  const dur = s.to - s.from;
  const t = Math.max(EPS, Math.min(AT, dur));
  await buildTimelineFor(SEG);
  await page.evaluate(t => { stopDriver(); master.pause(); master.time(t); }, t);
  await new Promise(r => setTimeout(r, 120));
  await page.screenshot({ path: OUT, omitBackground: true });
  console.log(`静帧 → ${OUT}  （段 ${s.id} +${t.toFixed(2)}s）`);
  await browser.close();
  server.close();
  process.exit(0);
}

/* ---------- 6. 逐帧截图 ---------- */
fs.rmSync(FRAMES, { recursive: true, force: true });
fs.mkdirSync(FRAMES, { recursive: true });

const pad = n => String(n).padStart(5, '0');
const shot = k =>
  page.screenshot({ path: path.join(FRAMES, `f${pad(k)}.png`), omitBackground: true });
let curSegIdx = -1;   /* 当前已构建时间轴的段索引（--all 复用） */

let lastLog = -1;
function log(k, total, extra) {
  if (k - lastLog >= 120 || k === total) {
    lastLog = k;
    console.log(`  帧 ${k}/${total}${extra || ''}`);
  }
}

if (ALL) {
  /* 整片：全局帧号 = 视频帧号，段首重建时间轴 */
  const vFrames = meta.segs.reduce((m, s) => Math.max(m, Math.round(s.to * FPS)), 0);
  console.log(`整片连渲：${meta.segs.length} 段  ${meta.segs[0].from}s → ${meta.segs.at(-1).to}s  共 ${vFrames} 帧`);

  const K = meta.segs.map(s => Math.round(s.from * FPS));   /* 每段起始全局帧 */
  for (let k = 0; k < vFrames; k++) {
    let i = K.length - 1;
    while (i > 0 && K[i] > k) i--;
    const s = meta.segs[i];
    if (i !== curSegIdx) {
      await buildTimelineFor(i);
      curSegIdx = i;
    }
    const dur = s.to - s.from;
    const t = Math.max(EPS, Math.min(k / FPS - s.from, dur));
    await page.evaluate(t => {
      stopDriver();
      master.pause();
      master.time(t);
    }, t);
    await new Promise(r => setTimeout(r, 40));
    await shot(k);
    log(k, vFrames, `  [${s.id} +${t.toFixed(2)}s]`);
  }
} else {
  await buildSeg(SEG);
}

async function buildSeg(i) { /* 单段模式（保留原能力） */
  const s = meta.segs[i];
  if (!s) throw new Error(`--seg ${i} 超出范围（共 ${meta.segs.length} 段）`);
  const dur = s.to - s.from;
  const total = Math.round(dur * FPS);
  console.log(`段 ${s.id}  ${s.from}s → ${s.to}s  ${dur.toFixed(2)}s / ${total} 帧`);
  await buildTimelineFor(i);
  for (let f = 0; f < total; f++) {
    const t = Math.max(EPS, Math.min(f / FPS, dur));
    await page.evaluate(t => {
      stopDriver();
      master.pause();
      master.time(t);
    }, t);
    await new Promise(r => setTimeout(r, 40));
    await page.screenshot({ path: path.join(FRAMES, `f${pad(f)}.png`), omitBackground: true });
    if (f % 45 === 0 || f === total) console.log(`  ${f}/${total}`);
  }
}

await browser.close();
server.close();

/* ---------- 7. ffmpeg 合成（支持 Blur-Pad + 原声混合 + BGM 淡出 + 帧同步微 SFX） ---------- */
function probeMedia(file) {
  const p = spawnSync('ffprobe', [
    '-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file,
  ], { encoding: 'utf8' });
  if (p.status !== 0) return { width: 0, height: 0, hasAudio: false, duration: 0 };
  try {
    const j = JSON.parse(p.stdout);
    const v = (j.streams || []).find(s => s.codec_type === 'video');
    const a = (j.streams || []).find(s => s.codec_type === 'audio');
    return {
      width: v ? Number(v.width) : 0,
      height: v ? Number(v.height) : 0,
      hasAudio: Boolean(a),
      duration: Number(j.format?.duration || 0),
    };
  } catch {
    return { width: 0, height: 0, hasAudio: false, duration: 0 };
  }
}

function collectSfxEvents(winStart, winDur) {
  const sfxDir = path.join(ROOT, 'assets', 'sfx');
  const files = {
    tick: path.join(sfxDir, 'tick.wav'),
    whoosh: path.join(sfxDir, 'whoosh.wav'),
    cut: path.join(sfxDir, 'cut.wav'),
    strike: path.join(sfxDir, 'strike.wav'),
  };
  const cfg = meta.audio || {};
  if (NO_SFX || cfg.sfx === false) return { files: {}, events: [] };
  const segList = ALL ? meta.segs.map((s, idx) => ({ s, idx })) : [{ s: meta.segs[SEG], idx: SEG }];
  const events = [];
  const push = (kind, tGlobal, gain) => {
    if (!fs.existsSync(files[kind])) return;
    const tRel = tGlobal - winStart;
    if (tRel >= 0.01 && tRel <= winDur - 0.08) {
      events.push({ kind, ms: Math.round(tRel * 1000), gain });
    }
  };
  for (const { s, idx } of segList) {
    if (idx > 0) push('cut', s.from, 0.28);
    for (const fx of s.effects || []) {
      if (fx.effect === 'waterCount' && Array.isArray(fx.beats)) {
        fx.beats.forEach(bt => push('tick', s.from + bt, 0.34));
      } else if (fx.region === '金句' && fx.effect !== 'hide') {
        const ts = Array.isArray(fx.times) && fx.times.length ? fx.times : [0.4];
        ts.forEach(t => push('whoosh', s.from + t, 0.24));
      } else if (fx.effect === 'strikeSwap') {
        push('strike', s.from + (typeof fx.at === 'number' ? fx.at : 1.5), 0.22);
      }
    }
  }
  return { files, events };
}

function videoFilter(srcInfo) {
  const { 宽: W, 高: H } = canvas;
  const sameAspect = srcInfo.width > 0 && srcInfo.height > 0 &&
    Math.abs((srcInfo.width / srcInfo.height) - (W / H)) < 0.025;
  if (sameAspect) {
    return `[0:v]scale=${W}:${H},setsar=1[bg];[bg][1:v]overlay=0:0:format=auto[v]`;
  }
  if (meta.fit === 'crop') {
    return `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1[bg];[bg][1:v]overlay=0:0:format=auto[v]`;
  }
  if (meta.fit === 'pad') {
    return `[0:v]scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1[bg];[bg][1:v]overlay=0:0:format=auto[v]`;
  }
  /* 默认 blur：毛玻璃模糊底消黑边，兼顾 4:3 / 9:16 手机素材 */
  return `[0:v]split[b1][b2];` +
    `[b1]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},gblur=sigma=24,eq=brightness=-0.12:saturation=0.85[bgblur];` +
    `[b2]scale=${W}:${H}:force_original_aspect_ratio=decrease[fg];` +
    `[bgblur][fg]overlay=(W-w)/2:(H-h)/2,setsar=1[bg];` +
    `[bg][1:v]overlay=0:0:format=auto[v]`;
}

function buildFfArgs() {
  const srcInfo = probeMedia(meta.video);
  const winStart = ALL ? 0 : meta.segs[SEG].from;
  const frames = ALL
    ? meta.segs.reduce((m, s) => Math.max(m, Math.round(s.to * FPS)), 0)
    : Math.round((meta.segs[SEG].to - meta.segs[SEG].from) * FPS);
  const winDur = frames / FPS;

  const a = ['-y'];
  if (ALL) {
    a.push('-i', meta.video);
  } else {
    a.push('-ss', String(winStart), '-t', String(winDur), '-i', meta.video);
  }
  a.push('-framerate', String(FPS), '-i', path.join(FRAMES, 'f%05d.png'));

  let nextIdx = 2;
  let bgmIdx = -1;
  if (meta.bgm && fs.existsSync(meta.bgm)) {
    if (!ALL) a.push('-ss', String(winStart), '-t', String(winDur));
    a.push('-i', meta.bgm);
    bgmIdx = nextIdx++;
  }

  const { files: sfxFiles, events: sfxEvents } = collectSfxEvents(winStart, winDur);
  const byKind = new Map();
  for (const ev of sfxEvents) {
    if (!byKind.has(ev.kind)) byKind.set(ev.kind, []);
    byKind.get(ev.kind).push(ev);
  }
  const kindInputIdx = new Map();
  for (const kind of byKind.keys()) {
    a.push('-i', sfxFiles[kind]);
    kindInputIdx.set(kind, nextIdx++);
  }

  const filters = [videoFilter(srcInfo)];
  const audioTracks = [];
  const cfg = meta.audio || {};
  const bgmGain = Number(cfg.bgm增益 ?? 0.85);
  const origGain = Number(cfg.原声增益 ?? 0.28);
  const useOrig = srcInfo.hasAudio && !NO_ORIG_AUDIO && cfg.原声 !== false && origGain > 0;
  const needFadeOut = (ALL || SEG === meta.segs.length - 1) && winDur > 2.0;
  const fadeDur = Math.min(1.2, winDur * 0.2);
  const fadeSt = Math.max(0, winDur - fadeDur).toFixed(3);

  if (bgmIdx >= 0) {
    let chain = `[${bgmIdx}:a]aformat=sample_rates=48000:channel_layouts=stereo,volume=${bgmGain}`;
    if (needFadeOut) chain += `,afade=t=out:st=${fadeSt}:d=${fadeDur.toFixed(3)}`;
    filters.push(`${chain}[abgm]`);
    audioTracks.push('[abgm]');
  }

  if (useOrig) {
    let chain = `[0:a]aformat=sample_rates=48000:channel_layouts=stereo,highpass=f=80,volume=${origGain}`;
    if (needFadeOut) chain += `,afade=t=out:st=${fadeSt}:d=${fadeDur.toFixed(3)}`;
    filters.push(`${chain}[aorig]`);
    audioTracks.push('[aorig]');
  }

  if (sfxEvents.length) {
    const sfxTags = [];
    let si = 0;
    for (const [kind, list] of byKind.entries()) {
      const inp = kindInputIdx.get(kind);
      if (list.length === 1) {
        const tag = `[s${si++}]`;
        filters.push(`[${inp}:a]aformat=sample_rates=48000:channel_layouts=stereo,volume=${list[0].gain},adelay=${list[0].ms}|${list[0].ms}${tag}`);
        sfxTags.push(tag);
      } else {
        const splits = list.map((_, k) => `[sp_${kind}_${k}]`);
        filters.push(`[${inp}:a]aformat=sample_rates=48000:channel_layouts=stereo,asplit=${list.length}${splits.join('')}`);
        list.forEach((ev, k) => {
          const tag = `[s${si++}]`;
          filters.push(`${splits[k]}volume=${ev.gain},adelay=${ev.ms}|${ev.ms}${tag}`);
          sfxTags.push(tag);
        });
      }
    }
    if (sfxTags.length === 1) {
      filters.push(`${sfxTags[0]}anull[asfx]`);
    } else {
      filters.push(`${sfxTags.join('')}amix=inputs=${sfxTags.length}:duration=longest:dropout_transition=0:normalize=0[asfx]`);
    }
    audioTracks.push('[asfx]');
  }

  let hasOutAudio = false;
  if (audioTracks.length) {
    hasOutAudio = true;
    const post = ALL
      ? 'loudnorm=I=-14:TP=-1.5:LRA=11,alimiter=limit=0.95'
      : 'alimiter=limit=0.95';
    if (audioTracks.length === 1) {
      filters.push(`${audioTracks[0]}${post}[aout]`);
    } else {
      filters.push(`${audioTracks.join('')}amix=inputs=${audioTracks.length}:duration=first:dropout_transition=0:normalize=0,${post}[aout]`);
    }
  }

  const filterFile = path.join(FRAMES, 'filter.txt');
  fs.writeFileSync(filterFile, filters.join(';\n'), 'utf8');
  console.log(`合成配置：适配=${meta.fit}  原声=${useOrig ? '开' : '关'}  BGM=${bgmIdx >= 0 ? '开' : '关'}  SFX=${sfxEvents.length} 处`);

  a.push('-filter_complex_script', filterFile, '-map', '[v]');
  if (hasOutAudio) a.push('-map', '[aout]', '-c:a', 'aac', '-b:a', '192k');
  a.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-frames:v', String(frames), '-shortest', OUT);
  return a;
}

const ff = spawnSync('ffmpeg', buildFfArgs(), { stdio: 'inherit' });

if (ff.status === 0) {
  console.log('成片 →', OUT);
  if (!KEEP) fs.rmSync(FRAMES, { recursive: true, force: true });
} else {
  console.error('ffmpeg 合成失败', ff.status, '（帧已保留：' + FRAMES + '）');
  process.exitCode = 1;
}
