/* 动效原语库：区域原语 + 金句原语 + 管线原语，签名统一 (tl, el, p) */
const q = s => document.querySelector(s);
function accentRgb(){
  const v = getComputedStyle(document.documentElement).getPropertyValue('--accent-rgb').trim();
  return v || '198,255,0';
}
function accentHex(){
  const v = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
  return v || '#c6ff00';
}
function accentRgba(a){ return `rgba(${accentRgb()},${a})`; }
function fxChars(el, text){
  const txt = (text != null ? String(text) : (el.dataset.fxText || el.textContent || '')).trim();
  el.dataset.fxText = txt;
  el.innerHTML = [...txt].map(ch => `<span class="fx-ch">${ch === ' ' ? '&nbsp;' : ch}</span>`).join('');
  return [...el.querySelectorAll('.fx-ch')];
}
function fxClone(el, cls){
  const c = el.cloneNode(true);
  c.className = 'q-text ' + cls;
  c.removeAttribute('id');
  el.parentElement.appendChild(c);
  return c;
}
function resolveQuote(el, fxClass){
  const isText = el.classList?.contains('q-text');
  const qt = isText ? el : el.querySelector('.q-text');
  const wrap = isText ? el.parentElement : el;
  if(!qt || !wrap) return null;
  wrap.classList.remove('fx-slam','fx-glitch','fx-neon','fx-sticker','fx-sticker3d','fx-liquid');
  wrap.querySelectorAll('.fx-ghost,.fx-fill,.fx-blk').forEach(n => n.remove());
  wrap.classList.add(fxClass);
  return {qt, wrap, isLab: isText};
}
/* 第 i 个 cue 的绝对时间：优先用 times[i]，缺省按 interval 递推 */
const timesAt = (times, i, interval) => (times && times[i] != null) ? times[i] : (0.4 + i * interval);
function buildQuoteCues(qt, p){
  const lines = (p.lines && p.lines.length) ? p.lines : [qt.dataset.fxText || qt.textContent || '不要放弃'];
  const total = p.duration || 4;
  if(p.times && p.times.length){
    return p.times.map((t, i) => ({
      t,
      line: lines[i % lines.length],
      end: (i + 1 < p.times.length) ? p.times[i + 1] - 0.16 : total - 0.12,
    }));
  }
  const interval = p.interval || 2.8;
  return lines.map((line, i) => {
    const t = i === 0 ? 0 : (0.4 + i * interval);
    const next = (i + 1 < lines.length) ? (0.4 + (i + 1) * interval) - 0.16 : total - 0.12;
    return {t, line, end: next};
  });
}
const EFFECTS = {
  slideIn(tl, el, p){ const at=p.at??'>';
    tl.set(el, {autoAlpha:1}, at);   /* 跨段复位：上一段可能 hide 过本区域 */
    tl.from(el, {x:p.x??0, y:p.y??0, scale:p.scale??1, rotate:p.rotate??0,
    skewX:p.skewX??0, opacity:0, duration:p.duration??0.5, ease:p.ease??'power3.out'}, at); },
  slideInSkew(tl, el, p){ tl.from(el, {x:p.x??-60, skewX:p.skew??-12, opacity:0,
    duration:p.duration??0.6, ease:p.ease??'expo.out'}, p.at??'>'); },
  countUp(tl, el, p){ const o={v:p.from??0};
    tl.to(o, {v:p.to, duration:p.duration??1.1, ease:p.ease??'power2.out',
      onUpdate:()=>el.textContent=String(Math.round(o.v)).padStart(p.pad??0,'0')}, p.at??'>'); },
  /* 圆环进度：按整段时长线性推进，100% 只落在动作结束；
     beats 仍用于像素级脉冲反馈，不再把最后一个 beat 当作 100% */
  sweepRing(tl, el, p){
    const C = 2 * Math.PI * 52;
    const prog = el.querySelector('.prog');
    const pctEl = el.querySelector('.pct-v');
    if(!prog) return;
    tl.set(el, {autoAlpha: 1}, 0);
    const paint = v => {
      prog.style.strokeDashoffset = (C * (1 - v / 100)).toFixed(2);
      if(pctEl) pctEl.textContent = Math.round(v);
    };
    paint(0);
    const beats = p.beats || [];
    if(p.duration != null){
      const o = {v: 0};
      tl.to(o, {v: 100, duration: Math.max(0.2, p.duration), ease: 'none',
        onUpdate: () => paint(o.v)}, 0);
      beats.forEach(bt => {
        if(bt > 0 && bt < p.duration) tl.to(el, {scale: 1.05, duration: 0.14,
          yoyo: true, repeat: 1, ease: 'power2.out'}, bt);
      });
      return;
    }
    if(beats.length){
      const N = p.total ?? beats.length;
      let prev = 0;
      beats.forEach((bt, i) => {
        const span = Math.max(0.35, bt - prev);
        const o = {v: i / N * 100};
        tl.to(o, {v: (i + 1) / N * 100, duration: span, ease: 'none',
          onUpdate: () => paint(o.v)}, prev);
        prev = bt;
      });
    } else {
      const o = {v: 0};
      tl.to(o, {v: p.to ?? 100, duration: p.duration ?? 1.6, ease: 'power2.inOut',
        onUpdate: () => paint(o.v)}, p.at ?? 0.2);
    }
  },
  staggerFill(tl, el, p){ const at=p.at??'>';
    tl.set(el, {autoAlpha:1}, at);   /* 跨段复位：上一段可能 hide 过本区域 */
    /* 列表区域的 el.children 只有 <ul>，必须取 .pts li 才能一条一条出 */
    const items = el.querySelectorAll('.pts li');
    const targets = items.length ? items : el.children;
    tl.from(targets, {opacity:0, x:p.x??-22, duration:p.duration??0.3,
      stagger:p.stagger??0.09}, at);
    if(p.fillSel) tl.to(p.fillSel, {width:p.fillTo+'%', duration:p.fillDuration??0.8, ease:'power2.inOut'}, '<+0.4'); },
  eqBounce(tl, el, p){ const at=p.at??'>';
    tl.set(el, {autoAlpha:1}, at);
    /* 列表区域的 el.children 只有 <ul>，必须取 .pts li 才能一条一条出 */
    const items = el.querySelectorAll('.pts li');
    const targets = items.length ? items : el.children;
    tl.from(targets, {scaleY:0.15, opacity:0, y:8, duration:0.42, ease:'back.out(2.4)',
      transformOrigin:'left center', stagger:{each:0.24, from:'start'}}, at); },
  fadeSwap(tl, el, p){ const base=el.textContent;
    const lines=p.lines||[base, p.alt||base];
    el.textContent=lines[0];
    el.classList.remove('r-text-2col', 'side-right');
    tl.set(el, {autoAlpha:1}, 0);            /* 跨段复位 */
    const xFrom=p.xFrom??-120;
    /* 多条文本按 times 逐条从左滑入：用于开场动作名单的逐个点名 */
    if(p.stack && p.times && p.times.length){
      if((p.cols||1) > 1) el.classList.add('r-text-2col');
      if(p.side === 'right' || p.side === '右') el.classList.add('side-right');
      el.innerHTML=lines.map(line=>'<div class="q-line">'+line+'</div>').join('');
      lines.forEach((line, i) => {
        const at=timesAt(p.times, i, p.interval??1.2);
        tl.fromTo(el.children[i], {x:xFrom, opacity:0},
          {x:0, opacity:1, duration:p.duration??0.42, ease:'power3.out'}, at);
      });
      return;
    }
    if(p.times && p.times.length){
      tl.set(el, {opacity:0, x:xFrom}, 0);
      lines.forEach((line, i) => {
        const at=timesAt(p.times, i, p.interval??1.2);
        if(i>0){
          tl.to(el, {opacity:0, x:xFrom, duration:p.out??0.16, ease:'power1.in'},
                Math.max(0, at-(p.out??0.16)));
        }
        tl.call(()=>{ el.textContent=line; }, null, at);
        tl.set(el, {opacity:0, x:xFrom}, at);
        tl.to(el, {opacity:1, x:0, duration:p.duration??0.42, ease:'power3.out'}, at);
      });
      return;
    }
    tl.from(el, {opacity:0, y:18, duration:0.4}, p.at??'>');
    tl.to(el, {opacity:0, y:-12, duration:0.3}, '>+='+(p.hold??1.4));
    tl.to(el, {opacity:1, y:0, duration:0.3, onStart:()=>el.textContent=lines[1]}); },
  strikeSwap(tl, el, p){ const old=el.querySelector('.old'), neu=el.querySelector('.new'), slash=el.querySelector('.slash');
    const at=p.at??'>';
    const start = (typeof at === 'number') ? at : tl.duration();  /* 绝对定位：相对定位会被同段其它效果的时间轴末尾带偏 */
    tl.set(el, {autoAlpha:0}, 0);            /* 到点前不可见，避免对比文案提前裸露 */
    tl.set(el, {autoAlpha:1}, start);
    tl.set(neu, {opacity:0, x:20}, start);
    tl.fromTo(old, {opacity:1}, {opacity:0.25, duration:0.3}, start);
    tl.fromTo(slash, {width:0}, {width:'100%', duration:0.3, ease:'power2.in'}, start);
    tl.to(neu, {opacity:1, x:0, duration:0.4, ease:'power3.out'}, start + 0.45); },
  eqGrid(tl, el, p){
    const on = (p.bg === 'accentDim' || !p.bg)
      ? (p.color === 'yellow' ? '#ffe94d' : accentRgba(p.bg === 'accentDim' ? 0.28 : 0.92))
      : p.bg;
    const at=p.at??'>';
    tl.set(el, {autoAlpha:p.opacity??1}, at);
    tl.fromTo(el.children, {opacity:0.35}, {opacity:1, backgroundColor:on, duration:0.25,
      stagger:{each:p.stagger??0.05, from:p.from??'center'}, ease:'power1.inOut'}, at); },
  chapterCard(tl, el, p){
    tl.set(el, {autoAlpha: 1}, 0);
    tl.fromTo(el, {maxHeight: 0, opacity: 0, x: -18},
      {maxHeight: 72, opacity: 1, x: 0, duration: 0.55, ease: 'power3.out'}, p.at ?? 0.15);
  },
  lineDraw(tl, el, p){ const path=el.querySelector('path'); if(!path) return;
    const L=path.getTotalLength(); if(!L) return;
    tl.set(el, {autoAlpha:1}, 0);            /* 跨段复位 */
    gsap.set(path, {strokeDasharray:L, strokeDashoffset:L});
    tl.to(path, {strokeDashoffset:0, duration:p.duration??1.2, ease:'power2.inOut'}, p.at??'>');
    tl.from(el.querySelectorAll('circle'), {scale:0, transformOrigin:'center', stagger:0.15, duration:0.3}, '<'); },
  handWrite(tl, el, p){ const txt=el.textContent; el.innerHTML='';
    txt.split('').forEach(ch=>{ const s=document.createElement('span'); s.textContent=ch; el.appendChild(s); });
    tl.set(el, {autoAlpha:1}, 0);
    tl.from(el.children, {opacity:0, scale:0.2, rotation:()=>gsap.utils.random(-18,18),
      duration:0.22, ease:'back.out(2.5)', stagger:0.045}, p.at??'>');
    if(p.underline){ const line=document.createElement('i'); line.className='hw-line'; el.appendChild(line);
      tl.fromTo(line, {width:0}, {width:'100%', duration:0.35, ease:'power2.out'}, '<'); } },
  glitch(tl, el, p){ const stage=q('.stage'); const d=p.duration??0.5;
    tl.set(el, {autoAlpha:1}, 0);
    tl.call(()=>{ el.classList.add('on'); stage.classList.add('glitching'); }, null, p.at??'>');
    tl.to({}, {duration:d}, '<');
    tl.call(()=>{ el.classList.remove('on'); stage.classList.remove('glitching'); }, null, '>'); },
  shakeIn(tl, el, p){ const at=p.at??'>';
    tl.set(el, {visibility:'visible'}, at);   /* 跨段复位：上一段可能 hide 过本区域 */
    tl.fromTo(el, {opacity:0, scale:1.15}, {opacity:1, scale:1, duration:.18, ease:'power2.out'}, at);
    tl.to(el, {keyframes:[{x:32, rotation:4, scale:1.08, duration:.08},{x:-26, rotation:-3.5, scale:.92, duration:.08},{x:18, rotation:2.5, scale:1.06, duration:.08},{x:-12, rotation:-2, scale:.96, duration:.08},{x:6, rotation:1, duration:.07},{x:-3, duration:.06},{x:0, rotation:0, scale:1, duration:.06}]}, '<+0.18');
    tl.set(el, {textShadow:'-4px 0 0 rgba(255,0,90,.7), 4px 0 0 rgba(0,255,140,.7), 0 0 14px rgba(255,255,255,.28)'}, '<');
    tl.set(el, {textShadow:'none'}, '<+0.51'); },
  ringPulse(tl, el, p){ const n=p.beats??4;
    const ball=el.querySelector('.ball')||el;
    const burst=el.querySelector('.burst');
    const card=el.querySelector('.beat-card');
    const bars=Array.from(el.querySelectorAll('.beat-bars i'));
    const persist=!!p.persist;
    const until = p.duration ? Math.max(1.2, p.duration - 0.4) : 0.15 + n * 0.62;
    tl.set(el, {autoAlpha:1}, 0);
    gsap.set(ball, {y:0, opacity:0, scale:1, filter:'none'});
    if(burst) gsap.set(burst, {opacity:0, scale:1});
    if(card) gsap.set(card, {borderColor:accentRgba(.30), boxShadow:`0 0 18px ${accentRgba(.06)}`});
    bars.forEach(b => gsap.set(b, {scaleY:1}));
    const pulse = (t, idx) => {
      /* 小球和扩散光圈同起同落，避免球单独出现 */
      tl.fromTo(ball, {opacity:0, scale:0.75},
        {opacity:0.72, scale:1, duration:0.16, ease:'power2.out'}, t);
      tl.to(ball, {opacity:0, scale:1.3, duration:0.3, ease:'power1.in'}, t + 0.22);
      if(burst) tl.fromTo(burst, {scale:1, opacity:0.6},
        {scale:p.burstScale ?? 1.22, opacity:0, duration:0.5, ease:'power1.out', immediateRender:false}, t);
      if(card) {
        tl.to(card, {borderColor:accentRgba(.95), boxShadow:`0 0 26px ${accentRgba(.22)}`,
          duration:0.08, ease:'power2.out'}, t);
        tl.to(card, {borderColor:accentRgba(.30), boxShadow:`0 0 18px ${accentRgba(.06)}`,
          duration:0.22, ease:'power1.in'}, t + 0.10);
      }
      if(bars.length) {
        const bar = bars[idx % bars.length];
        tl.to(bar, {scaleY: 1.7 + (idx % 3) * 0.55, duration: 0.08, ease:'power2.out'}, t);
        tl.to(bar, {scaleY: 1, duration: 0.22, ease:'power2.in'}, t + 0.10);
      }
    };
    const list = (Array.isArray(p.beatTimes) && p.beatTimes.length) ? p.beatTimes : null;
    if(list){
      let i = 0;
      list.forEach((tt) => { if(tt >= until) return; pulse(tt < 0.02 ? 0.06 : tt, i++); });
    } else {
      let i = 0;
      for(let t=0.12; t<until; t+=0.72) pulse(t, i++);
    }
    tl.set(ball, {filter:'none'}, until);
    if(!persist) tl.set(el, {autoAlpha:0}, until + 0.4);
    else tl.set(el, {autoAlpha:1}, 0); },
  ringScan(tl, el, p){ const d=p.duration??3;
    const wrap=el.querySelector('.ring-wrap')||el;
    const scan=el.querySelector('.ring-scan');
    const tag=el.querySelector('.ring-tag');
    const pct=el.querySelector('.pct');
    const grid=el.querySelector('.grid-wrap');
    tl.set(el, {autoAlpha:1}, 0);
    if(grid) tl.set(grid, {autoAlpha:0}, 0);
    if(pct) tl.set(pct, {autoAlpha:0}, 0);
    if(scan) tl.set(scan, {autoAlpha:0, rotation:0}, 0);
    tl.set(wrap, {autoAlpha:1}, 0);
    if(tag){ tag.textContent='SCAN'; tl.set(tag, {autoAlpha:1}, 0); }
    if(scan){
      tl.set(scan, {autoAlpha:1}, 0);
      tl.to(scan, {rotation:360, duration:Math.max(1.6,d), ease:'none'}, 0);
    }
    tl.to(wrap, {scale:1.04, duration:Math.min(1.2,d*.5), yoyo:true, repeat:1, ease:'sine.inOut'}, 0); },
  ringBeat(tl, el, p){ const d=p.duration??3;
    const wrap=el.querySelector('.ring-wrap')||el;
    const prog=el.querySelector('.prog');
    const tag=el.querySelector('.ring-tag');
    const pct=el.querySelector('.pct');
    const grid=el.querySelector('.grid-wrap');
    tl.set(el, {autoAlpha:1}, 0);
    if(grid) tl.set(grid, {autoAlpha:0}, 0);
    if(pct) tl.set(pct, {autoAlpha:0}, 0);
    if(el.querySelector('.ring-scan')) tl.set(el.querySelector('.ring-scan'), {autoAlpha:0}, 0);
    tl.set(wrap, {autoAlpha:1, scale:1}, 0);
    if(prog){ tl.set(prog, {strokeDashoffset:0}, 0); tl.set(prog, {autoAlpha:1}, 0); }
    if(tag){ tag.textContent='BEAT'; tl.set(tag, {autoAlpha:1}, 0); }
    const list=(Array.isArray(p.beatTimes)&&p.beatTimes.length)?p.beatTimes:null;
    const step=list?0:(0.72), end=Math.max(1.2,d-0.2);
    const hit=(t,i)=>{
      tl.to(wrap, {scale:1.07, duration:0.08, ease:'power2.out'}, t);
      tl.to(wrap, {scale:1.0, duration:0.18, ease:'power2.in'}, t+0.08);
      if(prog) tl.to(prog, {opacity:1, filter:`drop-shadow(0 0 12px ${accentRgba(.9)})`, duration:0.08}, t);
      if(prog) tl.to(prog, {opacity:.75, filter:`drop-shadow(0 0 5px ${accentRgba(.45)})`, duration:0.2}, t+0.1);
      if(tag) tl.fromTo(tag, {scale:1.18, color:'#fff'}, {scale:1, color:'var(--accent)', duration:0.2}, t);
    };
    if(list){ list.forEach((tt,i)=>{ if(tt<=end) hit(Math.max(0.04,tt), i); }); }
    else { let i=0; for(let t=0.1;t<end;t+=step) hit(t,i++); } },
  ballDrop(tl, el, p){ const ball=q('.ball'), burst=q('.burst'), sparks=q('.sparks');
    if(el) tl.set(el, {autoAlpha:1}, p.at??'>');   /* 跨段复位：上一段可能 hide 过本区域 */
    if(sparks && !sparks.children.length) for(let i=0;i<12;i++){ const b=document.createElement('b'); b.style.transform=`rotate(${i*30}deg) translateY(-40px)`; sparks.appendChild(b); }
    tl.fromTo(ball, {y:-140, opacity:0}, {y:0, opacity:1, duration:p.drop??0.3, ease:'power2.in'}, p.at??'>');
    if(burst) tl.fromTo(burst, {scale:0.3, opacity:0.7},
      {scale:1.6, opacity:0, duration:p.drop??0.3, ease:'power1.out', immediateRender:false}, p.at??'>');
    const B=p.burst??0.35, h=p.height??120, n=Math.min(p.bounces??2, 3);
    for(let i=0;i<n;i++){ tl.addLabel('land'+i, '>');
      tl.fromTo(burst, {scale:0.3, opacity:1}, {scale:p.peak??2.6, opacity:0, duration:B, ease:'power1.out', immediateRender:false}, 'land'+i);
      if(sparks) tl.fromTo(sparks, {scale:0.6, rotation:0}, {scale:1.5, rotation:35, duration:B, ease:'power1.out', immediateRender:false}, 'land'+i);
      tl.to(ball, {y:-h, duration:p.up??2.5, ease:'power2.out'}, 'land'+i);
      tl.to(ball, {y:0, duration:p.down??2.5, ease:'power2.in'}, '>'); }
    /* 弹完就退场，避免最后一帧变成固定灰球 */
    tl.to(ball, {opacity:0, duration:0.25}, '>');
    tl.set(el, {autoAlpha:0}, '>'); },

  /* 水位计数：N 组动作，水位贯穿线性上涨
     p.beats 给出每次「完整行程结束」的时刻（秒，相对段起点）→ 真实动作驱动，允许不等长
     不传 beats 则回退到 p.cycle 等长循环 */
  waterCount(tl, el, p){
    const PEAK = p.peak ?? 1.5;
    const box = el.querySelector('.wc-box');
    if(!box) return;
    tl.set(el, {autoAlpha: 1}, 0);   /* 跨段复位：上一段可能 hide 过本区域 */
    const ints = el.querySelectorAll('.wc-int');
    const beats = p.beats && p.beats.length ? p.beats : null;
    const N = beats ? beats.length : (p.to ?? 12);
    const paint = v => ints.forEach(n => n.textContent = String(v).padStart(2, '0'));
    paint(0);
    el.querySelectorAll('.wc-den').forEach(n => n.textContent = '/' + String(N).padStart(2, '0'));
    paintGlyph(box);   /* 先测字形边界，水位才不会被行距空白吃掉 */

    if(beats){
      /* 真实行程驱动：支持两种同步模式：
         - 模式 B（带 p.curve 骨骼实时曲线）：发力过程中水位跟随手臂行程实时单调上涨，
           到达完成点(bt)瞬间锁格+弹跳+跳字；回放期间保持已完成高度不倒退；
         - 模式 A（无 curve 或 snap 模式）：到达 bt 瞬间 0.22s 利落冲格+跳字+快弹。 */
      const P_FAST = Math.min(PEAK, 1.42);
      const curve = (Array.isArray(p.curve) && p.curve.length >= 2) ? p.curve : null;
      if(curve){
        /* 构造单调不减的累计水位查找表：每进入第 i 次发力段 [prev, bt]，
           水位 = (i + localProgress) / N，其中 localProgress 仅随发力上升不回落 */
        const pts = [];
        let bi = 0;
        let maxLocal = 0;
        let seenValley = true;
        for(let k = 0; k < curve.length; k++){
          const ct = curve[k][0], cv = curve[k][1];
          while(bi < beats.length && ct >= beats[bi]){
            pts.push([beats[bi], (bi + 1) / N]);
            bi++;
            maxLocal = 0;
            seenValley = false;
          }
          if(bi >= beats.length){
            pts.push([ct, 1]);
            continue;
          }
          if(!seenValley){
            if(cv <= 0.42) seenValley = true;
            pts.push([ct, bi / N]);
          } else {
            const pLoc = Math.max(0, Math.min(0.95, (cv - 0.32) / 0.58));
            if(pLoc > maxLocal) maxLocal = pLoc;
            pts.push([ct, (bi + maxLocal) / N]);
          }
        }
        const totalDur = Math.max(beats[beats.length - 1] + 0.1, curve[curve.length - 1][0]);
        const proxy = {t: 0};
        const sampleF = t => {
          if(!pts.length || t <= pts[0][0]) return pts.length ? pts[0][1] : 0;
          let lo = 0, hi = pts.length - 1;
          while(lo + 1 < hi){
            const mid = (lo + hi) >> 1;
            if(pts[mid][0] <= t) lo = mid; else hi = mid;
          }
          const [t0, v0] = pts[lo], [t1, v1] = pts[hi];
          if(t1 <= t0) return v1;
          const u = Math.max(0, Math.min(1, (t - t0) / (t1 - t0)));
          return v0 + (v1 - v0) * u;
        };
        tl.to(proxy, {t: totalDur, duration: totalDur, ease: 'none',
          onUpdate: () => box.style.setProperty('--wc-f', sampleF(proxy.t).toFixed(4))}, 0);
      }
      let prev = 0;
      beats.forEach((bt, i) => {
        const span = Math.max(0.2, bt - prev);
        const nextSpan = (i + 1 < beats.length) ? Math.max(0.2, beats[i + 1] - bt) : 1.0;
        const up = Math.min(0.14, span * 0.25);
        const down = Math.min(0.22, nextSpan * 0.30);
        if(!curve){
          const fillStart = Math.max(prev, bt - Math.min(0.14, span * 0.25));
          const fillDur = Math.min(0.22, Math.max(0.12, (bt - fillStart) + 0.08));
          tl.fromTo(box, {'--wc-f': i / N}, {'--wc-f': (i + 1) / N, duration: fillDur, ease: 'power2.out'}, fillStart);
        }
        tl.to(box, {scale: P_FAST, duration: up, ease: 'power2.out'}, Math.max(prev, bt - up));
        tl.call(() => paint(i + 1), null, bt);
        tl.to(box, {scale: 1, duration: down, ease: 'power2.out'}, bt);
        prev = bt;
      });
      return;
    }

    /* 等长循环回退：每组「放大 → 进位 → 缩回」，最后一组定格在峰值 */
    const CYC = p.cycle ?? 3;
    tl.fromTo(box, {'--wc-f': 0}, {'--wc-f': 1, duration: CYC * N, ease: 'none'}, 0);
    const up = CYC * 0.12, down = CYC * 0.2;   /* 3s 组 → 0.36s 放大 / 0.60s 缩回 */
    for(let i = 0; i < N; i++){
      const t = i * CYC, last = i === N - 1;
      tl.to(box, {scale: PEAK, duration: up, ease: 'back.out(1.4)'}, t);
      tl.call(() => paint(i + 1), null, t + up);
      if(!last) tl.to(box, {scale: 1, duration: down, ease: 'power3.inOut'}, t + up);
    }
  },

  /* 块进度：按镜头序号点亮第 idx 块（0-based；-1 = 展示段全暗）
     DOM 跨镜头持久，状态用 call 一次推进；序号 countUp 滚动 + eqGrid 网格点亮 */
  stepProgress(tl, el, p){
    const steps = el.querySelectorAll('.st');
    const idx = p.idx ?? -1;
    const allDone = !!(p.allDone || (steps.length > 0 && idx >= steps.length));
    tl.set(el, {autoAlpha: 1}, 0);
    tl.call(() => {
      steps.forEach((s, i) => {
        s.classList.toggle('all-done', allDone);
        s.classList.toggle('done', !allDone && idx >= 0 && i < idx);
        s.classList.toggle('cur', !allDone && i === idx);
      });
    }, null, 0.002);
    const no = el.querySelector('#stepNo');
    if (no) {
      if (allDone) {
        const tot = String(steps.length).padStart(2, '0');
        tl.call(() => no.textContent = tot + '/' + tot, null, 0.002);
      } else if (idx < 0) tl.call(() => no.textContent = '00', null, 0.002);
      else {
        const o = {v: Math.max(1, idx)};      /* 上一块序号 → 当前块序号 */
        tl.to(o, {v: idx + 1, duration: 0.5, ease: 'power2.out',
          onUpdate: () => no.textContent = String(Math.round(o.v)).padStart(2, '0')}, 0.002);
      }
    }
    if (steps.length) {
      tl.from(steps, {opacity: 0.3, duration: 0.3,
        stagger: {each: allDone ? 0.07 : 0.05, from: allDone ? 'start' : 'center'},
        ease: 'power1.inOut'}, 0.002);
    }
    if (allDone && steps.length > 1) {
      const segDur = p.duration || 9;
      const period = 2.0;
      const loops = Math.max(1, Math.ceil(segDur / period));
      steps.forEach((s, i) => {
        const sweep = s.querySelector('.st-sweep');
        if (sweep) {
          tl.fromTo(sweep, {xPercent: -260},
            {xPercent: 360, duration: period, ease: 'none', repeat: loops - 1}, i * 0.12);
        }
      });
      return;
    }
    const cur = (!allDone && idx >= 0) ? steps[idx] : null;
    if (cur) {
      tl.fromTo(cur, {scaleX: 0.9}, {scaleX: 1, duration: 0.4, ease: 'back.out(2)'}, 0.05);
      /* 用 GSAP 驱动扫光，替代 CSS @keyframes，保证逐帧渲染与时间轴严格同步 */
      const sweep = cur.querySelector('.st-sweep');
      if (sweep && steps.length > 1) {
        const segDur = p.duration || 10;
        const period = 1.4;
        const loops = Math.max(1, Math.ceil(segDur / period));
        tl.fromTo(sweep, {xPercent: -260},
          {xPercent: 360, duration: period, ease: 'none', repeat: loops - 1}, 0);
      }
    }
  },

  /* 收尾训练总结卡：战报卡片滑入 + 双大数字滚动 + 动作列表逐条展开 + 肌群标签点亮 */
  summaryCard(tl, el, p){
    const at = p.at ?? 0.22;
    const card = el.querySelector('.sum-card') || el;
    const items = el.querySelectorAll('.sum-list li');
    const tags = el.querySelectorAll('.sum-tag');
    const nums = el.querySelectorAll('.sum-stat .sv[data-target]');
    tl.set(el, {autoAlpha: 1}, 0);
    tl.fromTo(card, {x: 34, opacity: 0, scale: 0.97},
      {x: 0, opacity: 1, scale: 1, duration: 0.55, ease: 'power3.out'}, at);
    nums.forEach((n, idx) => {
      const target = Number(n.dataset.target || 0);
      const pad = Number(n.dataset.pad || 0);
      const o = {v: 0};
      tl.to(o, {v: target, duration: 0.75, ease: 'power2.out',
        onUpdate: () => { n.textContent = String(Math.round(o.v)).padStart(pad, '0'); }},
        at + 0.12 + idx * 0.08);
    });
    if(items.length){
      tl.fromTo(items, {x: 16, opacity: 0},
        {x: 0, opacity: 1, duration: 0.3, stagger: 0.09, ease: 'power2.out'}, at + 0.35);
    }
    if(tags.length){
      tl.fromTo(tags, {scale: 0.75, opacity: 0},
        {scale: 1, opacity: 1, duration: 0.25, stagger: 0.06, ease: 'back.out(2)'}, at + 0.72);
    }
  },

  /* 金句轮播：每 2.6~2.8s 换一条，文字上浮 + 底部进度条，填满动作中段的静止期 */
  quoteLoop(tl, el, p){
    const text = el.querySelector('.q-text');
    const bar = el.querySelector('.q-bar i');
    const lines = (p.lines && p.lines.length) ? p.lines : ['别想太多，先做满这一组'];
    const interval = p.interval || 2.8;
    const dur = p.duration || 10;
    const cues = (p.times && p.times.length)
      ? p.times.map((t, i) => ({at: t, text: lines[i]})).filter(c => c.text)
      : lines.map((line, i) => ({at: 0.9 + i * interval, text: line}));
    tl.set(el, {autoAlpha: 1}, 0);
    if (text) tl.set(text, {opacity: 0}, 0);
    if (bar) tl.set(bar, {scaleX: 0}, 0);
    cues.forEach((cue, i) => {
      const t = cue.at;
      const next = cues[i + 1] ? cues[i + 1].at : Math.min(dur, t + 3.2);
      if (i > 0 && text) tl.to(text, {opacity: 0, y: -8, duration: 0.2, ease: 'power1.in'}, t - 0.22);
      tl.call(() => { if (text) text.textContent = cue.text; }, null, t);
      if (text) tl.fromTo(text, {opacity: 0, y: 10},
        {opacity: 1, y: 0, duration: 0.3, ease: 'power2.out'}, t);
      if (bar) tl.fromTo(bar, {scaleX: 0},
        {scaleX: 1, duration: Math.max(0.45, next - t - 0.18), ease: 'none'}, t);
    });
  },

  /* 显隐与 6 种强化金句原语：全部支持主片多句 times/lines 轮播与 fx_lab 单句模式 */
  quoteSlam(tl, el, p){
    const ctx = resolveQuote(el, 'fx-slam'); if(!ctx) return;
    const {qt, wrap, isLab} = ctx;
    const bar = wrap.querySelector('.q-bar i');
    tl.set(wrap, {autoAlpha:1}, 0);
    if(isLab && !(p.times && p.times.length)){
      const chars = fxChars(qt);
      const blk = document.createElement('i'); blk.className = 'fx-blk'; qt.prepend(blk);
      tl.set(qt, {scale:1.5, opacity:0}, 0);
      tl.set(blk, {scaleX:0}, 0);
      tl.to(qt, {scale:1, opacity:1, duration:.2, ease:'expo.out'}, 0);
      tl.to(blk, {scaleX:1, duration:.5, ease:'expo.out'}, .06);
      tl.from(chars, {y:-260, scale:2.8, rotate:()=>gsap.utils.random(-26,26), opacity:0,
        duration:.7, ease:'expo.out', stagger:.09}, .12);
      tl.fromTo(qt, {x:-18}, {x:0, duration:.06, repeat:5, yoyo:true, ease:'none'}, .52);
      tl.to(qt, {scale:1.04, duration:3.2, ease:'none'}, .95);
      if(bar) tl.fromTo(bar, {scaleX:0}, {scaleX:1, duration:.55, ease:'expo.out'}, .3);
      return;
    }
    const cues = buildQuoteCues(qt, p);
    tl.set(qt, {autoAlpha:0}, 0);
    cues.forEach(({t, line, end}) => {
      const out = Math.max(t + 1.2, end - 0.16);
      tl.call(() => { qt.textContent = line; }, null, t);
      tl.fromTo(qt, {y:-48, scale:1.55, opacity:0, autoAlpha:1, x:0, rotate:-2},
        {y:0, scale:1, opacity:1, autoAlpha:1, rotate:0, duration:.28, ease:'expo.out'}, t);
      tl.to(qt, {keyframes:[{x:-7,duration:.04},{x:6,duration:.04},{x:-3,duration:.04},{x:0,duration:.05}]}, t + .24);
      if(bar) tl.fromTo(bar, {scaleX:0}, {scaleX:1, duration:.45, ease:'expo.out'}, t + .15);
      tl.to(qt, {autoAlpha:0, y:10, duration:.16, ease:'power1.in'}, out);
    });
  },
  quoteGlitch(tl, el, p){
    const ctx = resolveQuote(el, 'fx-glitch'); if(!ctx) return;
    const {qt, wrap, isLab} = ctx;
    const bar = wrap.querySelector('.q-bar i');
    tl.set(wrap, {autoAlpha:1}, 0);
    if(isLab && !(p.times && p.times.length)){
      fxChars(qt);
      const g1 = fxClone(qt, 'fx-ghost g1');
      const g2 = fxClone(qt, 'fx-ghost g2');
      tl.set([qt, g1, g2], {autoAlpha:1}, 0);
      tl.fromTo(qt, {scale:2.4, opacity:0, skewX:18}, {scale:1, opacity:1, skewX:0, duration:.45, ease:'expo.out'}, 0);
      tl.fromTo(qt, {clipPath:'inset(0 0 100% 0)'}, {clipPath:'inset(0 0 0% 0)', duration:.22, ease:'steps(4)'}, .08);
      for(let i=0;i<10;i++){
        tl.to([g1, g2], {x:()=>gsap.utils.random(-26,26), y:()=>gsap.utils.random(-10,10),
          skewX:()=>gsap.utils.random(-18,18), duration:.055, ease:'none'}, .12 + i*.105);
      }
      tl.to([g1, g2], {autoAlpha:0, duration:.22}, 1.35);
      tl.to(qt, {x:0, skewX:0, duration:.1}, 1.25);
      tl.to(qt, {scale:1.03, duration:2.8, ease:'none'}, 1.1);
      if(bar) tl.fromTo(bar, {scaleX:0}, {scaleX:1, duration:.7, ease:'steps(6)'}, .2);
      return;
    }
    const cues = buildQuoteCues(qt, p);
    tl.set(qt, {autoAlpha:0}, 0);
    cues.forEach(({t, line, end}) => {
      const out = Math.max(t + 1.2, end - 0.16);
      tl.call(() => { qt.textContent = line; }, null, t);
      tl.fromTo(qt, {scale:1.45, skewX:18, opacity:0, autoAlpha:1, clipPath:'inset(0 0 100% 0)'},
        {scale:1, skewX:0, opacity:1, autoAlpha:1, clipPath:'inset(0 0 0% 0)', duration:.3, ease:'expo.out'}, t);
      tl.to(qt, {keyframes:[
        {x:6, skewX:-10, duration:.05}, {x:-5, skewX:8, duration:.05},
        {x:3, skewX:-4, duration:.05}, {x:0, skewX:0, duration:.06}
      ]}, t + .18);
      if(bar) tl.fromTo(bar, {scaleX:0}, {scaleX:1, duration:.5, ease:'steps(6)'}, t + .15);
      tl.to(qt, {autoAlpha:0, skewX:-12, duration:.15, ease:'power1.in'}, out);
    });
  },
  quoteNeon(tl, el, p){
    const ctx = resolveQuote(el, 'fx-neon'); if(!ctx) return;
    const {qt, wrap, isLab} = ctx;
    const bar = wrap.querySelector('.q-bar i');
    tl.set(wrap, {autoAlpha:1}, 0);
    if(isLab && !(p.times && p.times.length)){
      fxChars(qt);
      const fill = fxClone(qt, 'fx-fill');
      tl.set([qt, fill], {autoAlpha:1}, 0);
      tl.fromTo(qt, {scale:.72, opacity:0}, {scale:1, opacity:1, duration:.55, ease:'expo.out'}, 0);
      tl.fromTo(fill, {clipPath:'inset(0 100% 0 0)'}, {clipPath:'inset(0 0% 0 0)',
        duration:1.25, ease:'power2.inOut'}, .2);
      for(let i=0;i<7;i++){
        tl.to(qt, {opacity:.2, duration:.035, repeat:1, yoyo:true, ease:'none'}, .35 + i*.17);
        tl.to(fill, {opacity:.45, duration:.035, repeat:1, yoyo:true, ease:'none'}, .35 + i*.17);
      }
      tl.to([qt, fill], {opacity:1, duration:.08}, 1.75);
      tl.to(qt, {scale:1.04, duration:2.7, ease:'none'}, 1.2);
      if(bar) tl.fromTo(bar, {scaleX:0}, {scaleX:1, duration:.9, ease:'power2.out'}, .35);
      return;
    }
    const cues = buildQuoteCues(qt, p);
    tl.set(qt, {autoAlpha:0}, 0);
    cues.forEach(({t, line, end}) => {
      const out = Math.max(t + 1.2, end - 0.16);
      tl.call(() => { qt.textContent = line; }, null, t);
      tl.fromTo(qt, {scale:.82, opacity:0, autoAlpha:1}, {scale:1, opacity:1, autoAlpha:1, duration:.36, ease:'expo.out'}, t);
      tl.to(qt, {opacity:.25, duration:.04, repeat:3, yoyo:true, ease:'none'}, t + .22);
      tl.set(qt, {opacity:1}, t + .44);
      if(bar) tl.fromTo(bar, {scaleX:0}, {scaleX:1, duration:.6, ease:'power2.out'}, t + .2);
      tl.to(qt, {autoAlpha:0, duration:.18, ease:'power1.in'}, out);
    });
  },
  quoteSticker(tl, el, p){
    const ctx = resolveQuote(el, 'fx-sticker'); if(!ctx) return;
    const {qt, wrap, isLab} = ctx;
    const bar = wrap.querySelector('.q-bar i');
    tl.set(wrap, {autoAlpha:1}, 0);
    if(isLab && !(p.times && p.times.length)){
      tl.fromTo(qt, {scale:.18, rotate:18, y:90, opacity:0},
        {scale:1, rotate:-6, y:0, opacity:1, duration:.9, ease:'elastic.out(1,.48)'}, .08);
      tl.to(qt, {rotate:-2, duration:.18, yoyo:true, repeat:3, ease:'sine.inOut'}, 1.05);
      tl.to(qt, {scale:1.035, duration:2.5, ease:'none'}, 1.2);
      if(bar) tl.fromTo(bar, {scaleX:0}, {scaleX:1, duration:.7, ease:'expo.out'}, .5);
      return;
    }
    const cues = buildQuoteCues(qt, p);
    tl.set(qt, {autoAlpha:0}, 0);
    cues.forEach(({t, line, end}) => {
      const out = Math.max(t + 1.2, end - 0.16);
      tl.call(() => { qt.textContent = line; }, null, t);
      tl.fromTo(qt, {scale:.25, rotate:12, y:28, opacity:0, autoAlpha:1},
        {scale:1, rotate:-4, y:0, opacity:1, autoAlpha:1, duration:.55, ease:'elastic.out(1,.55)'}, t);
      if(bar) tl.fromTo(bar, {scaleX:0}, {scaleX:1, duration:.5, ease:'expo.out'}, t + .25);
      tl.to(qt, {autoAlpha:0, scale:.85, duration:.16, ease:'power1.in'}, out);
    });
  },
  quoteSticker3D(tl, el, p){
    const ctx = resolveQuote(el, 'fx-sticker3d'); if(!ctx) return;
    const {qt, wrap} = ctx;
    tl.set(wrap, {autoAlpha:1}, 0);
    const times = (p.times && p.times.length) ? p.times : [0];
    const lines = (p.lines && p.lines.length) ? p.lines : [qt.textContent];
    const total = p.duration || 4;
    const bar = wrap.querySelector('.q-bar i');
    tl.set(qt, {autoAlpha:0}, 0);
    times.forEach((t, i) => {
      const line = lines[i % lines.length];
      const end = (i + 1 < times.length) ? times[i + 1] - 0.2 : total - 0.15;
      const out = Math.max(t + 1.6, end - 0.2);
      tl.call(() => { qt.textContent = line; }, null, t);
      tl.set(qt, {x:-620, y:0, rotate:0, opacity:1, autoAlpha:1, skewX:-16,
        filter:'blur(12px) drop-shadow(0 0 3px #000)'}, t);
      tl.set(qt, {rotateY:55, rotateX:-14, scale:.9}, t);
      /* 从左往右高速冲入，带动态模糊 */
      tl.to(qt, {x:0, skewX:0, filter:'blur(0px) drop-shadow(0 0 3px #000)',
        duration:.55, ease:'power4.out'}, t + .05);
      tl.to(qt, {x:26, duration:.08, ease:'power2.out'}, t + .47);
      tl.to(qt, {x:0, duration:.12, ease:'power2.inOut'}, t + .55);
      /* 到位后只留一次很轻的落点余震：3 段衰减、0.28s 内收敛，避免高频抖动糊字 */
      tl.fromTo(qt, {x:0, y:0, rotate:0}, {
        keyframes:[
          {x:6, y:-2, rotate:.45, duration:.06, ease:'power2.out'},
          {x:-4, y:1.5, rotate:-.3, duration:.06, ease:'power2.inOut'},
          {x:2.5, y:-1, rotate:.18, duration:.06, ease:'power2.inOut'},
          {x:0, y:0, rotate:0, duration:.10, ease:'power2.out'},
        ]
      }, t + .68);
      tl.fromTo(qt, {rotateY:55, rotateX:-14, scale:.9},
        {rotateY:-28, rotateX:12, scale:1, duration:.55, ease:'expo.out'}, t + .05);
      tl.to(qt, {rotateY:-24, rotateX:9, duration:Math.max(.2, out - (t + 1.32)), ease:'none'}, t + 1.32);
      if(bar) tl.fromTo(bar, {scaleX:0}, {scaleX:1, duration:.7, ease:'expo.out'}, t + .55);
      tl.to(qt, {autoAlpha:0, duration:.18, ease:'power1.in'}, out);
    });
  },

  quoteLiquid(tl, el, p){
    const ctx = resolveQuote(el, 'fx-liquid'); if(!ctx) return;
    const {qt, wrap, isLab} = ctx;
    const bar = wrap.querySelector('.q-bar i');
    tl.set(wrap, {autoAlpha:1}, 0);
    if(isLab && !(p.times && p.times.length)){
      qt.textContent = qt.dataset.fxText || '不要放弃';
      tl.fromTo(qt, {scaleY:1.8, scaleX:.72, skewX:-18, filter:'blur(20px)', opacity:0},
        {scaleY:1, scaleX:1, skewX:0, filter:'blur(0px)', opacity:1, duration:1.05, ease:'expo.out'}, 0);
      tl.fromTo(qt, {backgroundPosition:'0% 0%'}, {backgroundPosition:'100% 0%', duration:3.1, ease:'none'}, .15);
      tl.to(qt, {skewX:6, duration:.32, yoyo:true, repeat:5, ease:'sine.inOut'}, .95);
      tl.to(qt, {scale:1.035, duration:2.3, ease:'none'}, 1.3);
      if(bar) tl.fromTo(bar, {scaleX:0}, {scaleX:1, duration:.8, ease:'power2.out'}, .4);
      return;
    }
    const cues = buildQuoteCues(qt, p);
    tl.set(qt, {autoAlpha:0}, 0);
    cues.forEach(({t, line, end}) => {
      const out = Math.max(t + 1.3, end - 0.18);
      tl.call(() => { qt.textContent = line; }, null, t);
      tl.fromTo(qt, {scaleY:1.5, scaleX:.8, skewX:-12, filter:'blur(8px)', opacity:0, autoAlpha:1},
        {scaleY:1, scaleX:1, skewX:0, filter:'blur(0px)', opacity:1, autoAlpha:1, duration:.58, ease:'expo.out'}, t);
      tl.fromTo(qt, {backgroundPosition:'0% 0%'},
        {backgroundPosition:'100% 0%', duration:Math.max(.8, out - t), ease:'none'}, t + .1);
      if(bar) tl.fromTo(bar, {scaleX:0}, {scaleX:1, duration:.6, ease:'power2.out'}, t + .25);
      tl.to(qt, {autoAlpha:0, filter:'blur(4px)', duration:.18, ease:'power1.in'}, out);
    });
  },

  fadeOut(tl, el, p){
    const at = p.at ?? '>';
    tl.to(el, {
      autoAlpha: 0,
      y: p.y ?? -12,
      duration: p.duration ?? 0.45,
      ease: p.ease ?? 'power2.in',
      immediateRender: false,
    }, at);
  },
  hide(tl, el, p){ tl.set(el, {autoAlpha: 0}, 0); },
  show(tl, el, p){ tl.set(el, {autoAlpha: 1}, 0); },
};

/* 测量数字字形在行盒内的真实上下边界，把 0~1 水位精确映射到字形高度
   否则字体自带的行距空白会让开头几组完全看不到水位 */
function paintGlyph(box){
  const int = box.querySelector('.wc-int');
  if(!int || !document.createElement('canvas').getContext) return;
  const cs = getComputedStyle(int);
  const fs = parseFloat(cs.fontSize) || 48;
  const lh = parseFloat(cs.lineHeight) || fs;
  const ctx = document.createElement('canvas').getContext('2d');
  ctx.font = cs.fontWeight + ' ' + fs + 'px ' + cs.fontFamily;
  const m = ctx.measureText('0');
  const fa = m.fontBoundingBoxAscent || fs * 0.93;
  const fd = m.fontBoundingBoxDescent || fs * 0.24;
  const asc = m.actualBoundingBoxAscent || fs * 0.72;
  const desc = m.actualBoundingBoxDescent || 0;
  const baseline = (lh - (fa + fd)) / 2 + fa;      /* 基线距行盒顶部 */
  const top = baseline - asc, bottom = baseline + desc;
  box.style.setProperty('--wc-off', (lh - bottom).toFixed(2) + 'px');
  box.style.setProperty('--wc-h', Math.max(1, bottom - top).toFixed(2) + 'px');
}
