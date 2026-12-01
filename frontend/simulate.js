/* Gene Expression Explorer · Copyright (c) 2026 Devika Sanil · MIT License · GEX-DS26-41F1CF */
const API = '';

const PALETTE = ['#6c63ff', '#00d4aa', '#ff6b9d', '#ffd166', '#4cc9f0', '#ff9f43', '#c77dff', '#f72585', '#90e0ef', '#a3e635'];
const CONFIG = { responsive: true, displayModeBar: false };

let refCells = [];          // healthy reference cells (from /api/umap)
let clusterLabels = [];     // index = cluster id
let options = null;         // genes, presets, representative cells
let state = { startCell: null, genes: [], result: null, step: 0, playing: null, preset: null };

const colorForType = label => PALETTE[clusterLabels.indexOf(label) % PALETTE.length] || '#888';

async function fetchJSON(url, init = {}) {
  const res = await fetch(url, { ...init, headers: { 'ngrok-skip-browser-warning': 'true', 'Content-Type': 'application/json', ...(init.headers || {}) } });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.json();
}

async function init() {
  const [umap, clusters, opts] = await Promise.all([
    fetchJSON(`${API}/api/umap`), fetchJSON(`${API}/api/clusters`), fetchJSON(`${API}/api/simulate/options`)
  ]);
  refCells = umap.cells;
  clusterLabels = clusters.clusters.sort((a, b) => a.id - b.id).map(c => c.label);
  options = opts;

  buildPresets();
  buildSelects();
  document.getElementById('gene-list').innerHTML = options.genes.map(g => `<option value="${g}">`).join('');

  document.getElementById('add-gene').addEventListener('click', addGeneFromInput);
  document.getElementById('gene-input').addEventListener('keydown', e => { if (e.key === 'Enter') addGeneFromInput(); });
  document.getElementById('clear-genes').addEventListener('click', () => { state.genes = []; clearPreset(); renderChips(); });
  document.getElementById('rp-load').addEventListener('click', loadRecipe);
  document.getElementById('run').addEventListener('click', run);
  document.getElementById('strength').addEventListener('input', e => { stopPlaying(); showStep(Number(e.target.value)); });

  renderMap();
  applyPreset(options.presets[0]);
}

/* ───────────── Setup ───────────── */
function buildPresets() {
  const box = document.getElementById('presets');
  options.presets.forEach(p => {
    const b = document.createElement('button');
    b.className = 'preset';
    b.textContent = p.name;
    b.dataset.id = p.id;
    b.addEventListener('click', () => applyPreset(p));
    box.appendChild(b);
  });
}

function buildSelects() {
  const typeOptions = clusterLabels.map(l => `<option value="${l}">${l}</option>`).join('');
  const start = document.getElementById('start-type');
  start.innerHTML = typeOptions;
  start.addEventListener('change', () => { clearPreset(); setStartCell(options.representative_cells[start.value]); });

  document.getElementById('rp-from').innerHTML = typeOptions;
  document.getElementById('rp-to').innerHTML = typeOptions;
  document.getElementById('rp-from').value = 'CD14 Monocyte';
  document.getElementById('rp-to').value = 'Dendritic';
}

function applyPreset(p) {
  state.preset = p.id;
  document.querySelectorAll('.preset').forEach(b => b.classList.toggle('active', b.dataset.id === p.id));
  document.getElementById('preset-desc').textContent = p.description;
  state.genes = p.genes.map(g => ({ ...g }));
  renderChips();
  setStartCell(p.start_cell);
}

function clearPreset() {
  state.preset = null;
  document.querySelectorAll('.preset').forEach(b => b.classList.remove('active'));
  document.getElementById('preset-desc').textContent = '';
}

function setStartCell(cellId) {
  state.startCell = cellId;
  state.result = null;
  stopPlaying();
  const cell = refCells[cellId];
  document.getElementById('start-type').value = cell.cell_type;
  document.getElementById('start-info').innerHTML =
    `<span class="cell-badge" style="background:${colorForType(cell.cell_type)};margin:0">Cell ${cell.cell_id} · ${cell.cell_type}</span>`;
  document.getElementById('strength').disabled = true;
  document.getElementById('strength').value = 0;
  document.getElementById('strength-val').textContent = '0%';
  document.getElementById('verdict').style.display = 'none';
  document.getElementById('downstream').innerHTML = '';
  document.getElementById('probs').innerHTML = '<p class="hint">Run the simulation to see predictions.</p>';
  document.getElementById('map-caption').textContent = `Starting from cell ${cellId} (${cell.cell_type})`;
  renderMap();
}

/* ───────────── Gene edits ───────────── */
function addGeneFromInput() {
  const input = document.getElementById('gene-input');
  const gene = input.value.trim().toUpperCase();
  const match = options.genes.find(g => g.toUpperCase() === gene);
  if (!match) {
    input.style.borderColor = '#ff6b9d';
    input.title = 'Not one of the 1,838 genes the model uses';
    return;
  }
  input.style.borderColor = '';
  if (!state.genes.some(g => g.gene === match)) {
    state.genes.push({ gene: match, mode: document.getElementById('gene-mode').value });
    clearPreset();
    renderChips();
  }
  input.value = '';
}

async function loadRecipe() {
  const from = document.getElementById('rp-from').value;
  const to = document.getElementById('rp-to').value;
  if (from === to) return;
  const r = await fetchJSON(`${API}/api/simulate/recipe?source=${encodeURIComponent(from)}&target=${encodeURIComponent(to)}`);
  clearPreset();
  document.getElementById('preset-desc').textContent =
    `Recipe: knock out the top SHAP genes of ${from}, switch on the top SHAP genes of ${to}.`;
  state.genes = r.genes;
  renderChips();
  setStartCell(r.start_cell);
}

function renderChips() {
  const box = document.getElementById('gene-chips');
  box.replaceChildren();
  state.genes.forEach((g, i) => {
    const chip = document.createElement('span');
    chip.className = `gene-chip ${g.mode}`;
    chip.title = 'Click to flip knockout / overexpress';
    const label = document.createElement('span');
    label.textContent = `${g.mode === 'overexpress' ? '↑' : '✕'} ${g.gene}`;
    const x = document.createElement('span');
    x.className = 'x';
    x.textContent = '×';
    x.addEventListener('click', e => { e.stopPropagation(); state.genes.splice(i, 1); clearPreset(); renderChips(); });
    chip.append(label, x);
    chip.addEventListener('click', () => { g.mode = g.mode === 'overexpress' ? 'knockout' : 'overexpress'; clearPreset(); renderChips(); });
    box.appendChild(chip);
  });
  document.getElementById('chips-hint').textContent = state.genes.length
    ? `${state.genes.length} edits · click a chip to flip knockout ↔ overexpress`
    : 'No edits yet — pick a scenario or add genes below.';
}

/* ───────────── Simulation ───────────── */
async function run() {
  if (state.startCell == null || !state.genes.length) return;
  const btn = document.getElementById('run');
  btn.disabled = true;
  btn.textContent = 'Simulating…';
  try {
    state.result = await fetchJSON(`${API}/api/simulate`, {
      method: 'POST',
      body: JSON.stringify({ cell_id: state.startCell, perturbations: state.genes, steps: 12 })
    });
  } catch (err) {
    console.error(err);
    btn.textContent = 'Error — check the server';
    btn.disabled = false;
    return;
  }
  btn.disabled = false;
  btn.textContent = '↻ Run again';

  const slider = document.getElementById('strength');
  slider.max = state.result.steps.length - 1;
  slider.disabled = false;
  renderDownstream();
  play();
}

function play() {
  stopPlaying();
  let k = 0;
  showStep(0);
  state.playing = setInterval(() => {
    k += 1;
    if (k >= state.result.steps.length) return stopPlaying();
    showStep(k);
  }, 140);
}

function stopPlaying() {
  if (state.playing) clearInterval(state.playing);
  state.playing = null;
}

function showStep(k) {
  const r = state.result;
  if (!r) return;
  state.step = k;
  const s = r.steps[k];
  document.getElementById('strength').value = k;
  document.getElementById('strength-val').textContent = `${Math.round(s.strength * 100)}%`;
  renderProbs(r.steps[0].probs, s.probs, r.labels);
  renderVerdict(k);
  renderMap();
}

function renderVerdict(k) {
  const r = state.result;
  const first = r.steps[0], cur = r.steps[k];
  const flip = r.steps.find(s => s.predicted !== first.predicted);
  const el = document.getElementById('verdict');
  el.style.display = 'block';
  const pct = v => `${Math.round(v * 100)}%`;
  if (cur.predicted !== first.predicted) {
    el.innerHTML = `The model now calls this cell <strong>${cur.predicted}</strong> ` +
      `(${pct(Math.max(...cur.probs))} confident). It switched identity at <strong>${pct(flip.strength)}</strong> strength.`;
  } else if (flip) {
    el.innerHTML = `Still <strong>${cur.predicted}</strong> — keep going: it becomes <strong>${flip.predicted}</strong> at ${pct(flip.strength)}.`;
  } else {
    const startP = first.probs[r.labels.indexOf(first.predicted)];
    const nowP = cur.probs[r.labels.indexOf(first.predicted)];
    el.innerHTML = `The cell keeps its identity: <strong>${cur.predicted}</strong> (${pct(startP)} → ${pct(nowP)} confident).` +
      (k === r.steps.length - 1 ? ' Check the knock-on genes below to see how its <em>state</em> changed.' : '');
  }
}

function renderProbs(before, now, labels) {
  const box = document.getElementById('probs');
  box.replaceChildren();
  labels.forEach((label, i) => {
    const row = document.createElement('div');
    row.className = 'prob-row';
    row.innerHTML = `
      <div class="prob-name"></div>
      <div class="prob-wrap">
        <div class="prob-bar" style="width:${(now[i] * 100).toFixed(1)}%;background:${PALETTE[i % PALETTE.length]}"></div>
        <div class="prob-before" style="left:calc(${(before[i] * 100).toFixed(1)}% - 1px)"></div>
      </div>
      <div class="prob-val">${Math.round(now[i] * 100)}%</div>`;
    row.querySelector('.prob-name').textContent = label;
    box.appendChild(row);
  });
}

function renderDownstream() {
  const r = state.result;
  const box = document.getElementById('downstream');
  box.replaceChildren();
  const all = [...r.downstream_up, ...r.downstream_down];
  if (!all.length) { box.innerHTML = '<p class="hint">No clear knock-on effects.</p>'; return; }
  const max = Math.max(...all.map(g => Math.abs(g.change)));

  const section = (title, genes, down) => {
    if (!genes.length) return;
    const lbl = document.createElement('div');
    lbl.className = 'section-label';
    lbl.textContent = title;
    box.appendChild(lbl);
    genes.forEach(g => {
      const row = document.createElement('div');
      row.className = 'shap-row';
      row.innerHTML = `
        <div class="shap-gene"></div>
        <div class="shap-bar-wrap"><div class="shap-bar ${down ? 'down' : ''}" style="width:${(Math.abs(g.change) / max * 100).toFixed(1)}%"></div></div>
        <div class="shap-val">${g.change > 0 ? '+' : ''}${g.change.toFixed(2)}</div>`;
      row.querySelector('.shap-gene').textContent = g.gene;
      row.querySelector('.shap-gene').title = g.gene;
      box.appendChild(row);
    });
  };
  section('Predicted to go up', r.downstream_up, false);
  section('Predicted to go down', r.downstream_down, true);
}

/* ───────────── Map ───────────── */
function renderMap() {
  const groups = {};
  refCells.forEach(c => (groups[c.cluster] ??= []).push(c));
  const data = Object.keys(groups).sort((a, b) => a - b).map(k => ({
    x: groups[k].map(c => c.x), y: groups[k].map(c => c.y),
    customdata: groups[k].map(c => c.cell_id),
    text: groups[k].map(c => `Cell ${c.cell_id} · ${c.cell_type}<br>Click to start here`),
    name: clusterLabels[k], mode: 'markers', type: 'scattergl', hovertemplate: '%{text}<extra></extra>',
    marker: { size: 4, opacity: state.result ? 0.22 : 0.45, color: PALETTE[k % PALETTE.length] }
  }));

  if (state.startCell != null) {
    const start = refCells[state.startCell];
    const r = state.result;
    if (r) {
      const path = r.steps.slice(0, state.step + 1);
      const cur = path[path.length - 1];
      data.push({
        x: path.map(s => s.x), y: path.map(s => s.y), mode: 'lines+markers', type: 'scatter',
        name: 'Trajectory', hoverinfo: 'skip', showlegend: false,
        line: { color: 'rgba(255,255,255,0.7)', width: 2, dash: 'dot' },
        marker: { size: 6, color: path.map(s => colorForType(s.predicted)), line: { color: '#fff', width: 1 } }
      });
      data.push({
        x: [cur.x], y: [cur.y], mode: 'markers', type: 'scatter', name: 'Simulated cell', showlegend: false,
        text: [`${Math.round(cur.strength * 100)}% strength · ${cur.predicted}`], hovertemplate: '%{text}<extra></extra>',
        marker: { size: 22, symbol: 'star', color: colorForType(cur.predicted), line: { color: '#fff', width: 2 } }
      });
    }
    data.push({
      x: [start.x], y: [start.y], mode: 'markers', type: 'scatter', name: 'Start', showlegend: false,
      text: [`Start · ${start.cell_type}`], hovertemplate: '%{text}<extra></extra>',
      marker: { size: 14, color: 'rgba(0,0,0,0)', line: { color: '#fff', width: 2.5 } }
    });
  }

  const layout = {
    paper_bgcolor: '#141728',
    plot_bgcolor: '#0d0f1a',
    font: { color: '#e2e8f0', size: 12 },
    xaxis: { title: { text: 'UMAP 1' }, gridcolor: '#2a2f4a', zeroline: false },
    yaxis: { title: { text: 'UMAP 2' }, gridcolor: '#2a2f4a', zeroline: false },
    legend: window.innerWidth < 900
      ? { orientation: 'h', y: -0.15, bgcolor: 'rgba(0,0,0,0)', font: { size: 10 } }
      : { bgcolor: '#1c2035', bordercolor: '#2a2f4a', borderwidth: 1 },
    margin: { t: 20, b: 50, l: 50, r: 20 },
    hovermode: 'closest',
    uirevision: 'keep-zoom'
  };
  const el = document.getElementById('map-plot');
  Plotly.react(el, data, layout, CONFIG);
  if (!el.dataset.bound) {
    el.on('plotly_click', ev => {
      const id = ev.points[0].customdata;
      if (id == null) return;
      clearPreset();
      setStartCell(id);
    });
    el.dataset.bound = '1';
  }
}

init().catch(err => {
  console.error(err);
  document.getElementById('map-plot').innerHTML = '<p class="hint" style="padding:1rem">Could not reach the backend. Start it with <code>python run.py</code>.</p>';
});

// Author signature
console.log('%c🧬 Gene Expression Explorer%c\nDesigned & built by Devika Sanil · © 2026 · GEX-DS26-41F1CF', 'color:#6c63ff;font-size:16px;font-weight:800', 'color:#8892b0;font-size:12px');
