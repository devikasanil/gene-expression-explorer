/* Gene Expression Explorer · Copyright (c) 2026 Devika Sanil · MIT License · GEX-DS26-41F1CF */
/* Home page interactions: typed tagline, cursor glow, count-ups, tool cards,
   and the scroll-driven "cells assemble into a map" story. */

const API = '';
const PALETTE = ['#6c63ff', '#00d4aa', '#ff6b9d', '#ffd166', '#4cc9f0', '#ff9f43', '#c77dff', '#f72585', '#90e0ef', '#a3e635'];
const REDUCED = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const HEADERS = { 'ngrok-skip-browser-warning': 'true' };

const getJSON = url => fetch(url, { headers: HEADERS }).then(r => (r.ok ? r.json() : Promise.reject(r.status)));
const clamp01 = v => Math.max(0, Math.min(1, v));
const smooth = (a, b, v) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const hexToRgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));

/* ───────────────────── Typed tagline ───────────────────── */
(function typed() {
  const words = ['a denoising autoencoder.', 'SHAP explanations.', 'lupus patient data.', 'an in-silico gene editor.'];
  const el = document.getElementById('typed-word');
  if (!el) return;
  if (REDUCED) { el.textContent = words[0]; return; }
  let w = 0, i = 0, deleting = false;
  const tick = () => {
    const word = words[w];
    i += deleting ? -1 : 1;
    el.textContent = word.slice(0, i);
    let delay = deleting ? 35 : 70;
    if (!deleting && i === word.length) { deleting = true; delay = 1800; }
    else if (deleting && i === 0) { deleting = false; w = (w + 1) % words.length; delay = 350; }
    setTimeout(tick, delay);
  };
  setTimeout(tick, 1400);
})();

/* ───────────────────── Cursor glow ───────────────────── */
(function cursorGlow() {
  const g = document.getElementById('cursor-glow');
  if (!g || REDUCED || window.matchMedia('(pointer: coarse)').matches) return;
  let x = -999, y = -999, cx = x, cy = y;
  window.addEventListener('pointermove', e => { x = e.clientX; y = e.clientY; if (cx < -900) { cx = x; cy = y; } });
  const loop = () => {
    cx += (x - cx) * 0.12; cy += (y - cy) * 0.12;
    g.style.left = cx + 'px'; g.style.top = cy + 'px';
    requestAnimationFrame(loop);
  };
  loop();
})();

/* ───────────────────── Hero: title "decodes" from DNA letters ───────────────────── */
(function scrambleTitle() {
  const lines = [...document.querySelectorAll('[data-scramble]')];
  if (!lines.length) return;
  const DNA = 'ACGT';
  lines.forEach(line => {
    const text = line.textContent.trim();
    line.textContent = '';
    line.setAttribute('aria-hidden', 'true');
    [...text].forEach(ch => {
      const s = document.createElement('span');
      s.className = 'ch';
      s.textContent = ch;
      s.dataset.final = ch;
      line.appendChild(s);
    });
  });
  if (REDUCED) return;

  let timer = null;
  const queue = new Map();   // span -> time when it locks in
  const tick = () => {
    const now = performance.now();
    for (const [s, at] of queue) {
      if (now >= at) { s.textContent = s.dataset.final; s.classList.remove('scr'); queue.delete(s); }
      else { s.textContent = DNA[(Math.random() * 4) | 0]; s.classList.add('scr'); }
    }
    if (!queue.size) { clearInterval(timer); timer = null; }
  };
  const scramble = (spans, startDelay) => {
    const t0 = performance.now() + startDelay;
    spans.forEach((s, i) => queue.set(s, t0 + i * 55 + Math.random() * 140));
    if (!timer) timer = setInterval(tick, 45);
  };

  document.fonts.ready.then(() => {
    // Freeze each letter's width (in em, so it scales with the responsive font size)
    // so the random DNA letters don't make the title jump
    lines.forEach(line => {
      const fs = parseFloat(getComputedStyle(line).fontSize);
      [...line.children].forEach(s => (s.style.width = (s.getBoundingClientRect().width / fs).toFixed(4) + 'em'));
    });
    lines.forEach((line, li) => scramble([...line.children], 350 + li * 220));
    // Hover a word to decode it again
    lines.forEach(line => line.addEventListener('mouseenter', () => {
      const spans = [...line.children];
      if (spans.some(s => queue.has(s))) return;
      scramble(spans, 0);
    }));
  });
})();

/* ───────────────────── Hero: living cell galaxy ───────────────────── */
(function heroField() {
  const hero = document.getElementById('hero');
  const cv = document.getElementById('hero-field');
  const title = document.querySelector('.hero-title');
  if (!hero || !cv) return;
  const ctx = cv.getContext('2d');
  let W = 0, H = 0, DPR = 1, parts = [], visible = true, running = false;
  let mouse = { x: -1e4, y: -1e4, nx: 0, ny: 0 }, par = { x: 0, y: 0 };

  // Pre-rendered glow sprite per colour (much faster than shadowBlur)
  const sprites = PALETTE.slice(0, 7).map(col => {
    const s = document.createElement('canvas');
    s.width = s.height = 64;
    const g = s.getContext('2d');
    const [r, gg, b] = hexToRgb(col);
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, `rgba(${r},${gg},${b},1)`);
    grad.addColorStop(0.18, `rgba(${r},${gg},${b},.55)`);
    grad.addColorStop(1, `rgba(${r},${gg},${b},0)`);
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    return s;
  });

  function build() {
    const r = hero.getBoundingClientRect();
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    W = r.width; H = r.height;
    cv.width = Math.round(W * DPR); cv.height = Math.round(H * DPR);
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    const n = Math.round(Math.min(240, (W * H) / 5200));
    parts = Array.from({ length: n }, () => {
      const z = 0.25 + Math.random() * 0.75;
      return {
        x: Math.random() * W, y: Math.random() * H, z,
        vx: (Math.random() - 0.5) * 0.25, vy: (Math.random() - 0.5) * 0.25,
        c: (Math.random() * sprites.length) | 0, tw: Math.random() * 6.28
      };
    });
  }

  function frame(time) {
    const t = time / 1000;
    par.x += (mouse.nx - par.x) * 0.05; par.y += (mouse.ny - par.y) * 0.05;
    ctx.clearRect(0, 0, W, H);

    const pos = [];
    for (const p of parts) {
      p.x += p.vx * p.z; p.y += p.vy * p.z;
      if (p.x < -20) p.x = W + 20; if (p.x > W + 20) p.x = -20;
      if (p.y < -20) p.y = H + 20; if (p.y > H + 20) p.y = -20;
      const x = p.x - par.x * 40 * p.z, y = p.y - par.y * 30 * p.z;
      const size = 6 + p.z * 16;
      ctx.globalAlpha = (0.18 + 0.5 * p.z) * (0.75 + 0.25 * Math.sin(t * 1.5 + p.tw));
      ctx.drawImage(sprites[p.c], x - size / 2, y - size / 2, size, size);
      pos.push([x, y, p]);
    }

    // Constellation lines around the cursor
    const near = pos.filter(([x, y]) => (x - mouse.x) ** 2 + (y - mouse.y) ** 2 < 190 * 190);
    ctx.lineWidth = 1;
    for (let i = 0; i < near.length; i++) {
      const [x1, y1] = near[i];
      const dm = Math.hypot(x1 - mouse.x, y1 - mouse.y);
      ctx.globalAlpha = (1 - dm / 190) * 0.35;
      ctx.strokeStyle = '#6c63ff';
      ctx.beginPath(); ctx.moveTo(mouse.x, mouse.y); ctx.lineTo(x1, y1); ctx.stroke();
      for (let j = i + 1; j < near.length; j++) {
        const [x2, y2] = near[j];
        const d = Math.hypot(x1 - x2, y1 - y2);
        if (d > 95) continue;
        ctx.globalAlpha = (1 - d / 95) * 0.3;
        ctx.strokeStyle = '#00d4aa';
        ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;

    if (title) title.style.translate = `${(-par.x * 10).toFixed(2)}px ${(-par.y * 7).toFixed(2)}px`;
    if (visible) requestAnimationFrame(frame); else running = false;
  }

  const start = () => { if (!running && !REDUCED) { running = true; requestAnimationFrame(frame); } };

  hero.addEventListener('pointermove', e => {
    const r = hero.getBoundingClientRect();
    mouse.x = e.clientX - r.left; mouse.y = e.clientY - r.top;
    mouse.nx = (mouse.x / W - 0.5) * 2; mouse.ny = (mouse.y / H - 0.5) * 2;
  });
  hero.addEventListener('pointerleave', () => { mouse.x = mouse.y = -1e4; mouse.nx = mouse.ny = 0; });
  window.addEventListener('resize', build);

  build();
  if (REDUCED) { frame(0); return; }
  new IntersectionObserver(es => { visible = es[0].isIntersecting; if (visible) start(); }).observe(hero);
  start();
})();

/* ───────────────────── Scroll invitation + page progress ───────────────────── */
(function scrollCues() {
  const hint = document.getElementById('scroll-hint');
  const bar = document.getElementById('page-progress');
  const story = document.getElementById('story');
  if (hint) {
    hint.addEventListener('click', e => {
      e.preventDefault();
      // Glide to the start of the story so the cells begin assembling straight away.
      // Animated by hand (not CSS smooth-scroll) so it behaves the same in every browser.
      const target = story ? story.offsetTop : window.innerHeight;
      const from = window.scrollY, dist = target - from;
      if (REDUCED) { window.scrollTo({ top: target, behavior: 'instant' }); return; }
      const dur = Math.min(1600, 500 + Math.abs(dist) * 0.5), t0 = performance.now();
      const ease = k => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
      const step = now => {
        const k = clamp01((now - t0) / dur);
        window.scrollTo({ top: from + dist * ease(k), behavior: 'instant' });
        if (k < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  }
  const update = () => {
    const max = document.documentElement.scrollHeight - window.innerHeight;
    if (bar) bar.style.transform = `scaleX(${max > 0 ? window.scrollY / max : 0})`;
    if (hint) hint.classList.toggle('gone', window.scrollY > 80);
  };
  window.addEventListener('scroll', update, { passive: true });
  window.addEventListener('resize', update);
  update();
})();

/* ───────────────────── Count-ups ───────────────────── */
function formatCount(el, v) {
  const dec = Number(el.dataset.decimals || 0);
  return v.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec }) + (el.dataset.suffix || '');
}
function setCount(el, value) {
  el.dataset.count = value;
  if (el.dataset.done) el.textContent = formatCount(el, Number(value));
}
(function countUps() {
  const els = document.querySelectorAll('[data-count]');
  const run = el => {
    if (el.dataset.started) return;
    el.dataset.started = '1';
    if (REDUCED) { el.dataset.done = '1'; el.textContent = formatCount(el, Number(el.dataset.count)); return; }
    const t0 = performance.now(), dur = 1600;
    const step = now => {
      const k = clamp01((now - t0) / dur);
      const ease = 1 - Math.pow(2, -10 * k);
      el.textContent = formatCount(el, Number(el.dataset.count) * (k === 1 ? 1 : ease));
      if (k < 1) requestAnimationFrame(step); else el.dataset.done = '1';
    };
    requestAnimationFrame(step);
  };
  const io = new IntersectionObserver(es => es.forEach(e => e.isIntersecting && run(e.target)), { threshold: 0.4 });
  els.forEach(el => io.observe(el));
})();

/* ───────────────────── Tool cards ───────────────────── */
document.querySelectorAll('.tool-card').forEach(card => {
  card.addEventListener('pointermove', e => {
    const r = card.getBoundingClientRect();
    card.style.setProperty('--mx', `${e.clientX - r.left}px`);
    card.style.setProperty('--my', `${e.clientY - r.top}px`);
  });
});

(function explorerArt() {
  const box = document.querySelector('[data-art="explorer"]');
  if (!box) return;
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const gauss = () => (rnd() + rnd() + rnd() - 1.5) / 1.5;
  const groups = [[70, 80, 34, '#6c63ff'], [150, 50, 24, '#00d4aa'], [215, 95, 30, '#ff6b9d'], [120, 115, 16, '#ffd166'], [250, 40, 12, '#4cc9f0']];
  let dots = '';
  groups.forEach(([gx, gy, n, col], gi) => {
    for (let i = 0; i < n; i++) {
      const x = gx + gauss() * 28, y = gy + gauss() * 18;
      dots += `<circle class="pd" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(1.6 + rnd() * 1.6).toFixed(1)}" fill="${col}" style="animation-delay:${(rnd() * 2.4).toFixed(2)}s"/>`;
    }
  });
  box.innerHTML = `<svg viewBox="0 0 300 150" aria-hidden="true">${dots}</svg>`;
})();

/* ───────────────────── Live numbers ───────────────────── */
const WORDS = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];
getJSON(`${API}/api/stats`).then(s => {
  setCount(document.getElementById('s-cells'), s.n_cells);
  setCount(document.getElementById('s-genes'), s.n_genes);
  setCount(document.getElementById('s-clusters'), s.n_clusters);
  setCount(document.getElementById('s-latent'), s.latent_dim);
  setCount(document.getElementById('r-types'), s.n_clusters);
  document.getElementById('s-pipe-clusters').textContent = `${s.n_clusters} clusters`;
  document.getElementById('story-ntypes').textContent = WORDS[s.n_clusters] || s.n_clusters;
  document.getElementById('hs-cells').textContent = s.n_cells.toLocaleString('en-US');
  document.getElementById('hs-types').textContent = s.n_clusters;
}).catch(() => {});

getJSON(`${API}/api/lupus/summary`).then(s => {
  setCount(document.getElementById('r-fold'), s.isg_fold_change);
  setCount(document.getElementById('r-agree'), (s.label_transfer.agreement * 100).toFixed(1));
  document.getElementById('hs-lupus').textContent = s.label_transfer.n_cells.toLocaleString('en-US');
}).catch(() => {});

getJSON(`${API}/api/simulate/options`).then(opts => {
  const p = opts.presets.find(x => x.id === 'make_cytotoxic');
  if (!p) return;
  return fetch(`${API}/api/simulate`, {
    method: 'POST', headers: { ...HEADERS, 'Content-Type': 'application/json' },
    body: JSON.stringify({ cell_id: p.start_cell, perturbations: p.genes, steps: 12 })  // same as the Simulation Lab
  }).then(r => r.json()).then(r => {
    const flip = r.steps.find(s => s.predicted !== r.steps[0].predicted);
    if (flip) setCount(document.getElementById('r-flip'), Math.round(flip.strength * 100));
  });
}).catch(() => {});

/* ───────────────────── Story: cells assemble into a map ───────────────────── */
(function story() {
  const section = document.getElementById('story');
  const canvas = document.getElementById('story-canvas');
  const legend = document.getElementById('story-legend');
  if (!section || !canvas) return;
  const ctx = canvas.getContext('2d');
  const steps = [...document.querySelectorAll('.story-step')];
  const bars = [...document.querySelectorAll('.story-progress i')];

  let W = 0, H = 0, DPR = 1;
  let healthy = [], lupus = [], labels = [], typeNames = [];
  let progress = 0, shown = 0, visible = false, running = false;
  let mouse = { x: -1e4, y: -1e4 };
  let legendMode = '';
  let box = { x: 0, y: 0, w: 1, h: 1 };
  const GREY = hexToRgb('#4a5272');
  const ISG = [[0, '#3b3486'], [0.35, '#6c63ff'], [0.65, '#ff6b9d'], [1, '#ffd166']].map(([k, c]) => [k, hexToRgb(c)]);
  const isgColor = v => {
    const t = clamp01(v / 2.6);
    for (let i = 1; i < ISG.length; i++) {
      if (t <= ISG[i][0]) {
        const [k0, a] = ISG[i - 1], [k1, b] = ISG[i];
        const f = (t - k0) / (k1 - k0);
        return a.map((x, j) => Math.round(x + (b[j] - x) * f));
      }
    }
    return ISG[ISG.length - 1][1];
  };

  function resize() {
    const r = canvas.getBoundingClientRect();
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    W = r.width; H = r.height;
    canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR);
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    // Fit the map into the canvas keeping its aspect ratio, leaving room for the legend
    const pad = 16, legendRoom = W < 700 ? 44 : 30;
    const aw = W - pad * 2, ah = H - pad * 2 - legendRoom;
    const aspect = 1.15;
    if (aw / ah > aspect) { box.h = ah; box.w = ah * aspect; } else { box.w = aw; box.h = aw / aspect; }
    box.x = (W - box.w) / 2; box.y = pad + (ah - box.h) / 2;
  }

  function scrollProgress() {
    const r = section.getBoundingClientRect();
    const total = r.height - window.innerHeight;
    return clamp01(-r.top / total);
  }

  async function load() {
    const [umap, clusters, lup] = await Promise.all([
      getJSON(`${API}/api/umap`), getJSON(`${API}/api/clusters`), getJSON(`${API}/api/lupus/cells`).catch(() => null)
    ]);
    typeNames = clusters.clusters.sort((a, b) => a.id - b.id).map(c => c.label);
    const xs = umap.cells.map(c => c.x), ys = umap.cells.map(c => c.y);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    const nx = x => (x - minX) / (maxX - minX), ny = y => 1 - (y - minY) / (maxY - minY);

    let seed = 11;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    healthy = umap.cells.map(c => {
      // Start as a soft, round cloud of "noise" (denser in the middle)
      const th = rnd() * Math.PI * 2, rad = 0.47 * Math.pow(rnd(), 0.6);
      return {
        ux: nx(c.x), uy: ny(c.y), sx: 0.5 + Math.cos(th) * rad, sy: 0.5 + Math.sin(th) * rad * 0.92,
        rgb: hexToRgb(PALETTE[Number(c.cluster) % PALETTE.length]), delay: rnd() * 0.35, ph: rnd() * Math.PI * 2,
        sp: 0.5 + rnd(), cl: Number(c.cluster)
      };
    });

    // Label position: median of each cluster
    labels = typeNames.map((name, k) => {
      const pts = healthy.filter(p => p.cl === k);
      const med = a => a.sort((p, q) => p - q)[Math.floor(a.length / 2)];
      return { name, x: med(pts.map(p => p.ux)), y: med(pts.map(p => p.uy)), rgb: hexToRgb(PALETTE[k % PALETTE.length]) };
    });

    if (lup) {
      const ifn = lup.conditions.indexOf('lupus_ifn');
      for (let i = 0; i < lup.x.length; i++) {
        if (lup.condition[i] !== ifn) continue;
        lupus.push({ ux: nx(lup.x[i]), uy: ny(lup.y[i]), isg: lup.isg[i], rgb: isgColor(lup.isg[i]), delay: rnd() * 0.5, ph: rnd() * 6.28 });
      }
    }
  }

  function setLegend(mode) {
    if (mode === legendMode) return;
    legendMode = mode;
    if (mode === 'types') {
      legend.innerHTML = typeNames.map((t, k) => `<span><b style="background:${PALETTE[k % PALETTE.length]}"></b>${t}</span>`).join('');
    } else if (mode === 'ifn') {
      legend.innerHTML = `<span>Interferon score&nbsp;</span><span style="display:inline-block;width:140px;height:8px;border-radius:4px;` +
        `background:linear-gradient(90deg,#3b3486,#6c63ff,#ff6b9d,#ffd166)"></span><span>&nbsp;high</span>`;
    }
    legend.classList.toggle('show', mode !== 'none');
  }

  function draw(time) {
    const p = shown;
    const morph = smooth(0.1, 0.42, p);
    const color = smooth(0.46, 0.58, p);
    const fire = smooth(0.7, 0.86, p);
    const t = REDUCED ? 0 : time / 1000;

    ctx.clearRect(0, 0, W, H);
    const r0 = Math.max(1.3, Math.min(box.w, box.h) / 300);

    // Healthy cells
    for (const c of healthy) {
      const m = smooth(0, 1, (morph * 1.35 - c.delay));
      const amp = (1 - m) * 7 + 0.8;
      let x = box.x + (c.sx + (c.ux - c.sx) * m) * box.w + Math.sin(t * c.sp + c.ph) * amp;
      let y = box.y + (c.sy + (c.uy - c.sy) * m) * box.h + Math.cos(t * c.sp * 0.8 + c.ph) * amp;
      const dx = x - mouse.x, dy = y - mouse.y, d2 = dx * dx + dy * dy;
      if (d2 < 6400) { const d = Math.sqrt(d2) || 1, f = (80 - d) / 80 * 16; x += dx / d * f; y += dy / d * f; }
      const rgb = c.rgb.map((v, j) => Math.round(GREY[j] + (v - GREY[j]) * color));
      const a = (0.75 + 0.2 * color) * (1 - 0.8 * fire);
      ctx.fillStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a})`;
      ctx.beginPath(); ctx.arc(x, y, r0, 0, 6.2832); ctx.fill();
    }

    // Cluster labels
    const la = color * (1 - fire);
    if (la > 0.01 && W > 420) {
      ctx.font = `600 ${W < 700 ? 10 : 12}px Segoe UI, sans-serif`;
      ctx.textAlign = 'center';
      for (const l of labels) {
        const x = box.x + l.x * box.w, y = box.y + l.y * box.h;
        const tw = ctx.measureText(l.name).width + 14;
        ctx.fillStyle = `rgba(10,12,24,${0.75 * la})`;
        ctx.beginPath(); ctx.roundRect(x - tw / 2, y - 11, tw, 22, 11); ctx.fill();
        ctx.fillStyle = `rgba(${l.rgb[0]},${l.rgb[1]},${l.rgb[2]},${la})`;
        ctx.fillText(l.name, x, y + 4);
      }
    }

    // Lupus cells after interferon-β, glowing
    if (fire > 0.01) {
      for (const c of lupus) {
        const a = smooth(0, 1, fire * 1.5 - c.delay);
        if (a <= 0) continue;
        const flick = REDUCED ? 1 : 0.85 + 0.15 * Math.sin(t * 3 + c.ph);
        const x = box.x + c.ux * box.w, y = box.y + c.uy * box.h;
        const [r, g, b] = c.rgb;
        if (c.isg > 2.2) {
          ctx.globalCompositeOperation = 'lighter';
          ctx.fillStyle = `rgba(${r},${g},${b},${0.035 * a * flick})`;
          ctx.beginPath(); ctx.arc(x, y, r0 * 4, 0, 6.2832); ctx.fill();
          ctx.globalCompositeOperation = 'source-over';
        }
        ctx.fillStyle = `rgba(${r},${g},${b},${0.8 * a})`;
        ctx.beginPath(); ctx.arc(x, y, r0 * (0.85 + Math.min(c.isg, 3) / 6) * a, 0, 6.2832); ctx.fill();
      }
    }

    setLegend(fire > 0.5 ? 'ifn' : color > 0.5 ? 'types' : 'none');
  }

  function updateSteps() {
    const p = progress;
    const idx = p < 0.24 ? 0 : p < 0.48 ? 1 : p < 0.7 ? 2 : 3;
    steps.forEach((s, i) => s.classList.toggle('active', i === idx));
    bars.forEach((b, i) => b.classList.toggle('on', i <= idx));
  }

  function frame(time) {
    progress = scrollProgress();
    shown = REDUCED ? progress : shown + (progress - shown) * 0.09;
    updateSteps();
    draw(time);
    if (visible) requestAnimationFrame(frame); else running = false;
  }

  function start() {
    if (running) return;
    running = true;
    requestAnimationFrame(frame);
  }

  canvas.addEventListener('pointermove', e => {
    const r = canvas.getBoundingClientRect();
    mouse = { x: e.clientX - r.left, y: e.clientY - r.top };
  });
  canvas.addEventListener('pointerleave', () => (mouse = { x: -1e4, y: -1e4 }));
  window.addEventListener('resize', resize);

  load().then(() => {
    resize();
    new IntersectionObserver(es => {
      visible = es[0].isIntersecting;
      if (visible) start();
    }, { rootMargin: '100px' }).observe(section);
    draw(0);
  }).catch(err => {
    console.error(err);
    canvas.parentElement.innerHTML = '<p style="color:#4a5272;font-size:.85rem;padding:2rem">Start the backend (python run.py) to see the live cell map.</p>';
  });
})();

// Author signature
console.log('%c🧬 Gene Expression Explorer%c\nDesigned & built by Devika Sanil · © 2026 · GEX-DS26-41F1CF', 'color:#6c63ff;font-size:16px;font-weight:800', 'color:#8892b0;font-size:12px');
