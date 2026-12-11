/* tools/probe.mjs — 通用调试探针（合并原 probe_steps / probe_round2 / probe_svg / probe_list / debug_counts / debug_all）
   用法：
     node tools/probe.mjs --what steps    底部块条跨镜头状态（展示→动作→定稿）
     node tools/probe.mjs --what round2   新增区域（圆环/对比/强调线/章节卡）跨镜头状态
     node tools/probe.mjs --what svg      圆环/强调线 SVG 子结构检查
     node tools/probe.mjs --what list     左四 hide 残留验证（段切换复位）
     node tools/probe.mjs --what counts   waterCount 进位时刻数字（确定性，不靠 OCR）
     node tools/probe.mjs --what segs     整片段映射 + 各拍点水位计数可见性 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : d; };
const WHAT = arg('what', 'steps');

const ROOT = process.cwd();
const PORT = 8160;
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json',
  '.mp4': 'video/mp4', '.wav': 'audio/wav', '.png': 'image/png', '.css': 'text/css',
  '.mjs': 'text/javascript',
};

/* ---------- 公共 bootstrap：静态服务 + 页面 + 全局变量就绪 ---------- */
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split('?')[0]);
  const p = path.join(ROOT, rel === '/' ? '/index.html' : rel);
  fs.readFile(p, (e, d) => {
    if (e) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(d);
  });
});
await new Promise(r => server.listen(PORT, r));

/* 与 render.mjs 同一套 Chrome 探测，避免 macOS 路径写死在 Windows 上失败 */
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

const browser = await puppeteer.launch({
  executablePath: findChrome(),
  headless: true, protocolTimeout: 600000,
  args: ['--hide-scrollbars'],
  defaultViewport: { width: 544, height: 408 },
});
const page = await browser.newPage();
page.on('pageerror', e => console.error('[页面错误]', e.message));
await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(
  () => typeof SHOTS !== 'undefined' && SHOTS.length > 0
    && document.querySelector('.r-watercount') && document.querySelector('.r-ring'),
  { timeout: 30000 });

const goto = (id, t) => page.evaluate((id, t) => {
  const seg = SHOTS.find(s => s.id === id);
  const ride = CONTENT.rides.find(r => r.id === seg.ride) || {};
  fillRegions(TPL, CONTENT.区域, seg, ride);
  if (master) master.kill();
  master = buildTimeline(seg, ride, TPL);
  master.pause(); master.time(0.002); master.time(t);
}, id, t);

/* ---------- 模式：steps（底部块条跨镜头状态） ---------- */
const steps = async () => {
  const out = await page.evaluate(() => {
    const step = (id, t) => {
      const seg = SHOTS.find(s => s.id === id);
      const ride = CONTENT.rides.find(r => r.id === seg.ride) || {};
      fillRegions(TPL, CONTENT.区域, seg, ride);
      if (master) master.kill();
      master = buildTimeline(seg, ride, TPL);
      master.pause(); master.time(0.002); master.time(t);
      const el = document.querySelector('.r-progress');
      const sts = [...el.querySelectorAll('.st')];
      return {
        seg: id,
        no: el.querySelector('#stepNo')?.textContent,
        label: el.querySelector('#rideLabel')?.textContent,
        states: sts.map(s => (s.classList.contains('cur') ? 'CUR' : s.classList.contains('done') ? 'done' : '·')),
        names: sts.map(s => s.querySelector('span')?.textContent),
      };
    };
    const first = SHOTS[0].id;
    const action = SHOTS.find(s => (s.effects || []).some(e => e.effect === 'stepProgress'))?.id || SHOTS[1].id;
    const last = SHOTS[SHOTS.length - 1].id;
    return [step(first, 4.0), step(action, 5.0), step(last, 3.0)];
  });
  for (const r of out) {
    console.log(`${r.seg}  no=${r.no}  label=${r.label}`);
    console.log(`         blocks: ${r.states.join(' ')}`);
    if (r.names.length) console.log(`         names : ${r.names.join(' / ')}`);
  }
};

/* ---------- 模式：round2（圆环/对比/强调线/章节卡跨镜头状态） ---------- */
const round2 = async () => {
  const out = await page.evaluate(() => {
    const probe = (id, t) => {
      const seg = SHOTS.find(s => s.id === id);
      const ride = CONTENT.rides.find(r => r.id === seg.ride) || {};
      fillRegions(TPL, CONTENT.区域, seg, ride);
      if (master) master.kill();
      master = buildTimeline(seg, ride, TPL);
      master.pause(); master.time(0.002); master.time(t);
      const g = sel => {
        const e = document.querySelector(sel); if (!e) return null;
        const cs = getComputedStyle(e), r = e.getBoundingClientRect();
        return { op: +cs.opacity, vis: cs.visibility, h: Math.round(r.height) };
      };
      const ringProg = document.querySelector('.r-ring .prog');
      const linePath = document.querySelector('.r-line path');
      return {
        seg: id, t,
        chap: g('.r-chap'), cmp: g('.r-cmp'), line: g('.r-line'), list: g('.r-list'),
        ringW: ringProg ? Math.round(326.73 - parseFloat(getComputedStyle(ringProg).strokeDashoffset)) : null,
        pct: document.querySelector('.r-ring .pct-v')?.textContent,
        lineOff: linePath ? Math.round(parseFloat(getComputedStyle(linePath).strokeDashoffset)) : null,
        cmpTxt: (document.querySelector('.r-cmp .ot')?.textContent || '') + ' → ' +
                (document.querySelector('.r-cmp .new')?.textContent || ''),
        diag: {
          rings: document.querySelectorAll('.r-ring').length,
          circles: document.querySelectorAll('.r-ring circle').length,
          progHit: !!document.querySelector('.r-ring .prog'),
          paths: document.querySelectorAll('.r-line path').length,
          pathHit: !!document.querySelector('.r-line path'),
        },
        cmpRect: (() => {
          const e = document.querySelector('.r-cmp'); if (!e) return null;
          const r = e.getBoundingClientRect();
          return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)];
        })(),
        cmpKids: (() => {
          const pick = sel => {
            const e = document.querySelector('.r-cmp ' + sel); if (!e) return null;
            const cs = getComputedStyle(e), r = e.getBoundingClientRect();
            return { op: cs.opacity, vis: cs.visibility, disp: cs.display, color: cs.color,
                     rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)],
                     txt: (e.textContent || '').slice(0, 12) };
          };
          return { old: pick('.old'), ot: pick('.ot'), neu: pick('.new'), slash: pick('.slash') };
        })(),
        stepNo: document.querySelector('#stepNo')?.textContent,
        glitch: document.querySelector('.r-title')?.classList.contains('on'),
      };
    };
    return SHOTS.map(s => probe(s.id, Math.min(4.0, Math.max(0.5, (s.to - s.from) * 0.55))));
  });
  for (const r of out) {
    console.log(`\n${r.seg} @${r.t}s  stepNo=${r.stepNo}  glitch=${r.glitch}`);
    console.log(`  章节卡 ${r.chap.op}/${r.chap.vis} h=${r.chap.h}   对比 ${r.cmp.op}/${r.cmp.vis} rect=${JSON.stringify(r.cmpRect)}   "${r.cmpTxt}"`);
    console.log(`  强调线 ${r.line.op}/${r.line.vis} dashOffset=${r.lineOff}   要点 ${r.list.op}/${r.list.vis}   圆环 ${r.ringW}/326.7 (${r.pct}%)`);
    console.log(`  diag ${JSON.stringify(r.diag)}`);
    if (r.cmpKids) console.log(`  对比子元素 ${JSON.stringify(r.cmpKids)}`);
  }
};

/* ---------- 模式：svg（圆环/强调线 SVG 子结构） ---------- */
const svg = async () => {
  const r = await page.evaluate(() => {
    const ring = document.querySelector('.r-ring'), line = document.querySelector('.r-line');
    const cs = ring ? getComputedStyle(ring) : null;
    return {
      ringHTML: ring ? ring.innerHTML.slice(0, 240) : 'NULL',
      ringQ: !!document.querySelector('.r-ring .prog'),
      ringBox: ring ? [Math.round(ring.getBoundingClientRect().width), Math.round(ring.getBoundingClientRect().height)] : null,
      ringCls: ring ? ring.className : null,
      lineHTML: line ? line.innerHTML.slice(0, 180) : 'NULL',
      lineQ: !!document.querySelector('.r-line path'),
      lineBox: line ? [Math.round(line.getBoundingClientRect().width), Math.round(line.getBoundingClientRect().height)] : null,
      lineCls: line ? line.className : null,
    };
  });
  console.log('圆环 class:', r.ringCls, '尺寸:', r.ringBox);
  console.log('圆环 innerHTML:', r.ringHTML);
  console.log('  .prog 命中:', r.ringQ);
  console.log('强调线 class:', r.lineCls, '尺寸:', r.lineBox);
  console.log('强调线 innerHTML:', r.lineHTML);
  console.log('  path 命中:', r.lineQ);
};

/* ---------- 模式：list（左四 hide 残留验证） ---------- */
const list = async () => {
  const ids = await page.evaluate(() => ({
    display: SHOTS[SHOTS.length - 1].id,
    action: SHOTS.find(s => (s.effects || []).some(e => e.effect === 'stepProgress'))?.id || SHOTS[1].id,
  }));
  await goto(ids.display, 3.0);           /* 展示镜头：左四 hide */
  const afterHide = await page.evaluate(() => {
    const pick = el => {
      if (!el) return null;
      const c = getComputedStyle(el);
      return { op: c.opacity, vis: c.visibility, text: (el.textContent || '').slice(0, 16) };
    };
    const list = document.querySelector('.r-list');
    return { list: pick(list), ul: pick(list && list.querySelector('.pts')), li: pick(list && list.querySelector('.pts li')) };
  });
  await goto(ids.action, 2.2);           /* 动作镜头：左四 staggerFill 已完成 */
  const afterShow = await page.evaluate(() => {
    const pick = el => {
      if (!el) return null;
      const c = getComputedStyle(el);
      return { op: c.opacity, vis: c.visibility, text: (el.textContent || '').slice(0, 16) };
    };
    const list = document.querySelector('.r-list');
    return { list: pick(list), ul: pick(list && list.querySelector('.pts')), li: pick(list && list.querySelector('.pts li')) };
  });
  for (const [k, v] of Object.entries({ afterHide, afterShow })) {
    console.log(`[${k}] list=${JSON.stringify(v.list)}`);
    console.log(`          ul=${JSON.stringify(v.ul)}  li=${JSON.stringify(v.li)}`);
  }
};

/* ---------- 模式：counts（waterCount 进位时刻数字） ---------- */
const counts = async () => {
  const info = await page.evaluate(() => {
    const v = document.querySelector('#srcVideo');
    v.pause(); v.muted = true; v.style.display = 'none';
    v.removeAttribute('src'); v.load();
    document.querySelector('#bgm')?.pause();
    document.querySelector('.stage').style.background = 'transparent';
    const seg = SHOTS.find(s => (s.effects || []).some(e => e.effect === 'waterCount')) || SHOTS[1];
    const ride = CONTENT.rides.find(r => r.id === seg.ride) || {};
    fillRegions(TPL, CONTENT.区域, seg, ride);
    if (master) master.kill();
    master = buildTimeline(seg, ride, TPL);
    master.pause(); master.time(0.002);
    const eff = (seg.effects || []).find(e => e.effect === 'waterCount') || {};
    return { id: seg.id, beats: eff.beats || [], dur: seg.to - seg.from };
  });
  const marks = [0, ...info.beats.map(b => b + 0.02), info.dur - 0.05];
  console.log(`${info.id}  beats=${info.beats.length}  dur=${info.dur.toFixed(3)}s`);
  for (const t of marks) {
    const txt = await page.evaluate(t => {
      stopDriver();
      master.pause();
      master.time(t);
      return document.querySelector('.r-watercount .wc-box .wc-int').textContent;
    }, t);
    console.log(t.toFixed(3) + 's → ' + txt);
  }
};

/* ---------- 模式：segs（整片段映射 + 各拍点水位计数可见性） ---------- */
const segs = async () => {
  await page.evaluate(() => {
    const v = document.querySelector('#srcVideo');
    v.pause(); v.muted = true; v.style.display = 'none';
    v.removeAttribute('src'); v.load();
    document.querySelector('#bgm')?.pause();
    document.querySelector('.stage').style.background = 'transparent';
  });
  const meta = await page.evaluate(() => ({
    n: SHOTS.length,
    segs: SHOTS.map(s => ({ id: s.id, from: s.from, to: s.to })),
  }));
  for (let i = 0; i < meta.n; i++) {
    const info = await page.evaluate(i => {
      const seg = SHOTS[i];
      const ride = CONTENT.rides.find(r => r.id === seg.ride) || {};
      fillRegions(TPL, CONTENT.区域, seg, ride);
      if (master) master.kill();
      master = buildTimeline(seg, ride, TPL);
      master.pause(); master.time(0.002);
      return { from: seg.from, to: seg.to, id: seg.id, beats: ride.beats || [],
               act: ride.动作 || '',
               title: document.querySelector('.r-title')?.textContent || '',
               sub: document.querySelector('.r-sub')?.textContent || '',
               pts: document.querySelectorAll('.r-list .pts li').length };
    }, i);
    const dur = info.to - info.from;
    const rel = info.beats.map(b => Math.max(0, Math.min(b - info.from + 0.12, dur - 0.03)));
    const marks = [0, ...rel, dur - 0.06].filter((t, j, a) => a.indexOf(t) === j);
    let line = `段 ${String(info.id).padEnd(12)} ${info.from.toFixed(2)}→${info.to.toFixed(2)}  `;
    line += `[${info.title}|${info.sub}|要点${info.pts}]  `;
    for (const t of marks) {
      const st = await page.evaluate(t => {
        stopDriver();
        master.pause();
        master.time(Math.max(t, 0.002));
        const wc = document.querySelector('.r-watercount');
        if (!wc) return { num: '-', op: '0/hidden' };
        const cs = getComputedStyle(wc);
        return { num: wc.querySelector('.wc-box .wc-int').textContent, op: cs.opacity + '/' + cs.visibility };
      }, t);
      line += `t${t.toFixed(2)}→${st.num}|${st.op === '1/visible' ? '显' : '隐'}  `;
    }
    console.log(line);
  }
};

/* ---------- dispatch ---------- */
const MODES = { steps, round2, svg, list, counts, segs };
if (!MODES[WHAT]) {
  console.error('未知模式 --what %s，可选：%s', WHAT, Object.keys(MODES).join(' / '));
  process.exit(1);
}
await MODES[WHAT]();

await browser.close();
server.close();
