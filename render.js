/* motion 模板引擎：fetch template.json + content.json + shots.json
   寻址：区域ID（中文）→ [data-region] 元素；时间窗 = 成片时间轴（秒） */
let TPL = {}, CONTENT = {}, SHOTS = [];
let video, bgm, master = null, curSeg = 0;
let driver = null, clockStart = 0;

function loadJSON(u){ return fetch(u).then(r => r.json()); }
function qel(sel){ return document.querySelector(sel); }
function regionEl(name){ return document.querySelector('[data-region="' + name + '"]'); }

const CLS = {kicker:'kicker', '标题':'title', '副标':'sub', '列表':'list', '球':'ball', '计数':'counter', '水位计数':'watercount', '进度':'progress', '块进度':'progress',
                '圆环':'ring', '章节卡':'chap', '对比':'cmp', '强调线':'line', '数字':'stat', '网格':'grid', '金句':'quote', '总结卡':'summary'};

/* 解析强调色十六进制，同步写入 --accent / --accent-rgb / 3D 衍生明暗色，换肤全局一致 */
function applyAccent(hex){
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if(!m) return;
  let h = m[1];
  if(h.length === 3) h = h.split('').map(c => c + c).join('');
  const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
  const toHex = (rr, gg, bb) => '#' + [rr, gg, bb].map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
  const root = document.documentElement.style;
  root.setProperty('--accent', '#' + h);
  root.setProperty('--accent-rgb', `${r},${g},${b}`);
  root.setProperty('--accent-light', toHex(r + (255 - r) * 0.45, g + (255 - g) * 0.45, b + (255 - b) * 0.45));
  root.setProperty('--accent-dark1', toHex(r * 0.76, g * 0.76, b * 0.76));
  root.setProperty('--accent-dark2', toHex(r * 0.56, g * 0.56, b * 0.56));
}

/* 按模板建区域 DOM */
function buildRegions(tpl){
  const layer = qel('.fx-layer');
  layer.innerHTML = '';
  tpl['区域集'].forEach(rg => {
    const el = document.createElement('div');
    el.className = 'region r-' + (CLS[rg['类型']] || 'text');
    el.dataset.region = rg['id'];
    Object.assign(el.style, rg['布局'] || {});
    if(rg['类型'] === '球'){ el.style.width = '118px'; el.style.height = '58px'; }
    switch(rg['类型']){
      case '列表': el.innerHTML = '<ul class="pts"></ul>'; break;
      case '球': el.innerHTML = '<div class="ballzone"><div class="beat-card">' +
        '<div class="beat-top"><span>BGM</span><b>BEAT</b></div>' +
        '<div class="beat-bars"><i></i><i></i><i></i><i></i></div></div>' +
        '<div class="burst"><i class="sparks"></i></div><div class="ball"></div></div>'; break;
      case '计数': el.innerHTML = '<div class="counter"><b id="cnt">00</b><small>/<span id="cntLimit">15</span></small></div><div class="quote"></div>'; break;
      case '水位计数': {
        const total = (rg['参数'] || {})['组数'] ?? 12;
        const body = '<span class="wc-int">00</span><span class="wc-den">/' + String(total).padStart(2, '0') + '</span>';
        el.innerHTML = '<div class="wc-box"><span class="wc-base">' + body + '</span>' +
                       '<span class="wc-mask"><span class="wc-hot">' + body + '</span></span></div>';
        break;
      }
      case '进度': el.innerHTML = '<div class="ride-head"><b>行程 01</b><span id="rideLabel"></span></div><div class="bar"><i id="progBar"></i></div>'; break;
      case '块进度': el.innerHTML = '<div class="ride-head"><b id="stepNo">00</b><span id="rideLabel"></span></div><div class="steps"></div>'; break;
      case '圆环': el.innerHTML = '<div class="ring-wrap" id="ringWrap"><svg viewBox="0 0 116 116"><circle class="track" cx="58" cy="58" r="52"/>' +
        '<circle class="prog" cx="58" cy="58" r="52"/></svg><div class="ring-scan"></div><div class="ring-tag"></div><div class="pct"><span class="pct-v">0</span><i>%</i></div></div>' +
        '<div class="grid-wrap" id="gridCells"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div>'; break;
      case '章节卡': el.innerHTML = '<div class="chap-in"></div>'; break;
      case '对比': el.innerHTML = '<span class="old"><i class="slash"></i><span class="ot"></span></span><span class="new"></span>'; break;
      case '强调线': el.innerHTML = '<svg viewBox="0 0 6 70" preserveAspectRatio="none"><path d="M3 2 V68"/></svg>'; break;
      case '数字': {
        const labTxt = rg['默认文案'] || '次数';
        const unitTxt = rg['单位'] || '次';
        el.innerHTML = '<div class="stat-label">' + labTxt + '</div><div class="stat-num"><b class="stat-v" id="statV">0</b><i class="stat-u">' + unitTxt + '</i></div>';
        break;
      }
      case '网格': el.innerHTML = '<i></i>'.repeat(16); break;
      case '金句': el.innerHTML = '<div class="q-text"></div><div class="q-bar"><i></i></div>'; break;
      case '总结卡': el.innerHTML = '<div class="sum-card">' +
        '<div class="sum-head"><span>WORKOUT SUMMARY</span><b class="sum-dur">00:00</b></div>' +
        '<div class="sum-stats">' +
          '<div class="sum-stat"><div class="sv sum-acts" data-target="0" data-pad="2">00</div><div class="sl">动作数</div></div>' +
          '<div class="sum-stat"><div class="sv sum-reps" data-target="0" data-pad="2">00</div><div class="sl">总次数</div></div>' +
        '</div>' +
        '<ul class="sum-list"></ul>' +
        '<div class="sum-muscles"></div>' +
        '</div>'; break;
    }
    layer.appendChild(el);
  });
}

/* 填区域内容（content.json 同 ID 覆盖 template 默认文案；ride.区域 再覆盖 content.json → 每镜头文案） */
function fillRegions(tpl, regions, seg, ride){
  const R = (ride && ride.区域) ? Object.assign({}, regions, ride.区域) : regions;
  tpl['区域集'].forEach(rg => {
    const el = regionEl(rg['id']);
    if(!el) return;
    const val = (R && rg['id'] in R) ? R[rg['id']] : rg['默认文案'];
    switch(rg['类型']){
      case '列表': {
        const pts = el.querySelector('.pts');
        pts.innerHTML = val.map((t,i)=>'<li><b>'+String(i+1).padStart(2,'0')+'</b><span>'+t+'</span></li>').join('');
        break;
      }
      case '计数': {
        const counter = el.querySelector('.counter');
        const quote = el.querySelector('.quote');
        if(val === '计数'){ counter.style.display=''; quote.style.display='none'; }
        else { quote.textContent = val; counter.style.display='none'; quote.style.display=''; }
        break;
      }
      case '水位计数': {
        const total = (rg['参数'] || {})['组数'] ?? 12;
        el.querySelectorAll('.wc-den').forEach(n => n.textContent = '/' + String(total).padStart(2, '0'));
        el.querySelectorAll('.wc-int').forEach(n => n.textContent = '00');
        break;
      }
      case '块进度': {
        /* val = 动作名数组；块 DOM 按顺序重建，状态由 stepProgress 效果点亮 */
        const steps = el.querySelector('.steps');
        const names = Array.isArray(val) ? val : [];
        steps.innerHTML = names.map((n, i) =>
          '<i class="st" data-i="' + i + '"><b>' + String(i + 1).padStart(2, '0') + '</b><span>' + n + '</span><em class="st-sweep"></em></i>').join('');
        steps.classList.toggle('single', names.length === 1);
        break;
      }
      case '对比': {
        /* val = [旧文案(错误做法), 新文案(正确做法)] */
        const oldTxt = el.querySelector('.old .ot');
        const neu = el.querySelector('.new');
        const pair = Array.isArray(val) ? val : ['', ''];
        if(oldTxt) oldTxt.textContent = pair[0] || '';
        if(neu) neu.textContent = pair[1] || '';
        break;
      }
      case '章节卡': {
        const inner = el.querySelector('.chap-in');
        if(inner) inner.innerHTML = (typeof val === 'string' ? val : '');
        break;
      }
      case '圆环':
      case '强调线':
        break; /* 结构由 buildRegions 建；动画由 sweepRing/lineDraw 驱动 */
      case '数字': {
        const lab = el.querySelector('.stat-label');
        if(lab) lab.textContent = (typeof val === 'string' && val) ? val : '次数';
        const v = el.querySelector('.stat-v');
        if(v) v.textContent = '0';
        break;
      }
      case '网格':
        break; /* 网格单元由 buildRegions 建；动画由 eqGrid 驱动 */
      case '金句': {
        const qt = el.querySelector('.q-text');
        if(qt) qt.textContent = (typeof val === 'string' && val) ? val : '别想太多，先做满这一组';
        break;
      }
      case '总结卡': {
        const data = (val && typeof val === 'object') ? val : {};
        const durEl = el.querySelector('.sum-dur');
        if(durEl) durEl.textContent = data.duration_str || '00:00';
        const actsEl = el.querySelector('.sum-acts');
        if(actsEl){ actsEl.dataset.target = String(data.action_count || 0); actsEl.textContent = '00'; }
        const repsEl = el.querySelector('.sum-reps');
        if(repsEl){ repsEl.dataset.target = String(data.total_reps || 0); repsEl.textContent = '00'; }
        const listEl = el.querySelector('.sum-list');
        if(listEl){
          const items = Array.isArray(data.items) ? data.items.slice(0, 7) : [];
          listEl.innerHTML = items.map((it, i) =>
            '<li><div class="si"><b>' + String(i + 1).padStart(2, '0') + '</b><span>' + (it.name || '') + '</span></div>' +
            '<em>' + (it.label || (it.reps ? it.reps + ' 次' : '完成')) + '</em></li>').join('');
        }
        const musEl = el.querySelector('.sum-muscles');
        if(musEl){
          const ms = Array.isArray(data.muscles) ? data.muscles.slice(0, 5) : [];
          musEl.innerHTML = ms.map((m, i) =>
            '<span class="sum-tag' + (i < 2 ? ' hot' : '') + '">' + m + '</span>').join('');
        }
        break;
      }
      case '球':
      case '进度':
        break; /* 子结构由 buildRegions 建；rideLabel/cntLimit 在末尾统一填 */
      default: el.textContent = val;
    }
  });
  const rl = qel('#rideLabel'); if(rl) rl.textContent = ride.动作 || '未命名动作';
  const cl = qel('#cntLimit'); if(cl) cl.textContent = ride['计数上限'] ?? (tpl['计数规则'] || {})['上限'] ?? 15;
  const pb = qel('#progBar'); if(pb) pb.style.width = '0%';
  const ct = qel('#cnt'); if(ct) ct.textContent = '00';
}

/* 构建时间轴：segment 特效优先；无则用模板默认效果链；再挂生成式鼓点计数与进度 */
function buildTimeline(seg, ride, tpl){
  const tl = gsap.timeline();
  /* 段级复位：上一段若在 glitch/球体冲击环中途被切走，会留下冻结的类与放大残影 */
  const stageEl = qel('.stage');
  if(stageEl) stageEl.classList.remove('glitching');
  document.querySelectorAll('.region.on').forEach(e => e.classList.remove('on'));
  const burstEl = qel('.burst');
  if(burstEl) gsap.set(burstEl, {opacity: 0, scale: 1});
  const sparksEl = qel('.sparks');
  if(sparksEl) gsap.set(sparksEl, {opacity: 0});
  const scanEl = qel('.ring-scan');
  if(scanEl) gsap.set(scanEl, {autoAlpha: 0, rotation: 0});
  const barsEl = qel('.beat-bars');
  if(barsEl) gsap.set(barsEl.querySelectorAll('i'), {scaleY: 1});
  const tagEl = qel('.ring-tag');
  if(tagEl) gsap.set(tagEl, {autoAlpha: 0});
  const sumEl = qel('.r-summary');
  if(sumEl) gsap.set(sumEl, {autoAlpha: 0});
  /* 复位可能被上一段 fadeOut 上滑位移过的区域 */
  ['左四', '对比', '强调线'].forEach(id => {
    const r = regionEl(id);
    if(r) gsap.set(r, {y: 0});
  });
  /* 金句区域跨段复位：清除旧样式类、克隆重影与变换状态 */
  const qBox = qel('.r-quote');
  if(qBox){
    qBox.classList.remove('fx-slam','fx-glitch','fx-neon','fx-sticker','fx-sticker3d','fx-liquid');
    qBox.querySelectorAll('.fx-ghost,.fx-fill,.fx-blk').forEach(n => n.remove());
    const qt = qBox.querySelector('.q-text');
    if(qt) gsap.set(qt, {clearProps: 'transform,filter,clipPath,backgroundPosition,opacity,visibility'});
    const isPortrait = document.body.classList.contains('portrait');
    const qRg = (tpl['区域集'] || []).find(r => r.id === '金句');
    const qTop = isPortrait ? 69 : parseFloat((qRg && qRg['布局'] && qRg['布局'].top) || '53%');
    const nameFx = (seg.effects || []).find(e => e.region === '动作名单' && e.effect !== 'hide');
    const sumFx = (seg.effects || []).find(e => e.region === '总结卡' && e.effect === 'summaryCard');
    const progFx = (seg.effects || []).find(e => e.region === '底部' && e.effect === 'stepProgress');
    if(isPortrait){
      qBox.style.top = (sumFx ? (progFx ? 82.0 : 88.5) : (nameFx ? 68 : qTop)) + '%';
    } else {
      const qOff = (!ride.reps && nameFx && nameFx.cols > 1) ? 6 : 4;
      qBox.style.top = (ride.reps ? qTop : qTop + qOff) + '%';
    }
  }
  let fx = seg.effects ? seg.effects.slice() : [];
  if(!fx.length){
    tpl['区域集'].forEach(rg => {
      (rg['效果链'] || []).forEach(cfg => {
        fx.push(Object.assign({region: rg['id']}, cfg));
      });
    });
  }
  /* 水位计数：重置缩放与水位；且不再挂 beats 驱动的逐拍计数（两套节奏会互相覆盖文案） */
  const hasWC = fx.some(c => c.effect === 'waterCount');
  const wcBox = qel('.r-watercount .wc-box');
  if(hasWC && wcBox) gsap.set(wcBox, {scale:1, '--wc-f':0});
  const cntRg = hasWC ? null : tpl['区域集'].find(r => r['类型'] === '计数');
  const lim = (ride['计数上限'] ?? (tpl['计数规则'] || {})['上限'] ?? 15) + 1; /* 上限 15 → 16 鼓回 00 循环 */
  if(cntRg){
    (ride.beats||[]).forEach((bt, i) => {
      const from = i % lim, to = (i + 1) % lim;
      fx.push({region: cntRg['id'], effect:'countUp', el:'#cnt', from, to, duration:to < from ? 0.01 : 0.18, pad:2, at:bt - seg.from});
    });
  }
  fx.forEach(c => {
    const el = c.el ? qel(c.el) : regionEl(c.region);
    if(!el) return;
    EFFECTS[c.effect](tl, el, c);
  });
  if(qel('#progBar')) tl.to('#progBar', {width:'100%', duration:seg.to - seg.from, ease:'none'}, 0);
  return tl;
}

/* 播放一个行程段 */
async function playSeg(i){
  curSeg = i;
  const seg = SHOTS[i];
  const ride = CONTENT.rides.find(r => r.id === seg.ride) || {};
  fillRegions(TPL, CONTENT.区域, seg, ride);
  if(master) master.kill();
  master = buildTimeline(seg, ride, TPL);
  master.pause();
  master.time(0);
  video.pause();
  if(video.readyState < 1){
    await new Promise(res => video.addEventListener('loadedmetadata', res, {once:true}));
  }
  video.currentTime = seg.from;
  startDriver(seg);
  if(bgm){ bgm.currentTime = seg.from; bgm.play().catch(()=>{}); }
  qel('#replay').textContent = 'REPLAY ⟳';
}

/* 帧同步：wall-clock 手驱 master（绕开后台标签页 rAF 节流） */
function startDriver(seg){
  stopDriver();
  clockStart = performance.now();
  const loop = seg.loop !== false;   /* loop:false → 播完定格在最后一帧，不回到开头 */
  driver = setInterval(() => {
    let t = (performance.now() - clockStart) / 1000;
    const dur = seg.to - seg.from;
    if(t >= dur){
      if(!loop){
        if(master) master.time(dur);
        if(video) video.currentTime = seg.to;
        if(driver){ clearInterval(driver); driver = null; }
        return;
      }
      clockStart = performance.now(); t = 0; if(master) master.time(0);
    }
    else if(master) master.time(t);
    if(video) video.currentTime = seg.from + (master ? master.time() : 0);
  }, (TPL.驱动 || {})['帧间隔ms'] || 33);
}
function stopDriver(){ if(driver){ clearInterval(driver); driver = null; } }

Promise.all([loadJSON('template.json'), loadJSON('content.json'), loadJSON('shots.json')])
  .then(([tpl, content, shots]) => {
    TPL = tpl; CONTENT = content; SHOTS = shots.segments || [];
    /* 视频级 meta 可覆盖 template.json（画布/适配/强调色）；画布只影响 render.mjs 的视口 */
    TPL.meta = Object.assign({}, TPL.meta || {}, CONTENT.meta || {});
    /* 动效层等比缩放：横屏按 544×408 (--k=高/408)；竖屏(高>宽)切 360×640 专属版式 (--k=宽/360) */
    const fit = () => {
      const portrait = window.innerHeight > window.innerWidth;
      document.body.classList.toggle('portrait', portrait);
      const k = portrait ? (window.innerWidth / 360) : (window.innerHeight / 408);
      document.documentElement.style.setProperty('--k', k.toFixed(4));
    };
    fit();
    window.addEventListener('resize', fit);
    video = qel('#srcVideo'); bgm = qel('#bgm');
    video.src = TPL.素材.视频;
    if(TPL.素材.BGM) bgm.src = TPL.素材.BGM;
    applyAccent((TPL.meta || {})['强调色'] || '#c6ff00');
    buildRegions(TPL);
    if(!SHOTS.length){
      SHOTS = CONTENT.rides.map(r => ({id:'seg-'+r.id, from:r.start, to:r.end, ride:r.id, effects:[]}));
    }
    qel('#replay').onclick = () => playSeg(0);
    fillRegions(TPL, CONTENT.区域, SHOTS[0], CONTENT.rides[0] || {});
  })
  .catch(e => {
    const el = qel('.fx-layer');
    if(el) el.textContent = '配置加载失败：' + e.message;
  });
