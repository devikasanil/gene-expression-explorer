/* Gene Expression Explorer · Copyright (c) 2026 Devika Sanil · MIT License · GEX-DS26-41F1CF */
const API = '';

const PALETTE = ['#6c63ff', '#00d4aa', '#ff6b9d', '#ffd166', '#4cc9f0', '#ff9f43', '#c77dff', '#f72585', '#90e0ef', '#a3e635'];
const COND_COLORS = { healthy: '#00d4aa', lupus: '#6c63ff', lupus_ifn: '#ff6b9d' };
const ISG_SCALE = [[0, '#1c2035'], [0.25, '#3b3486'], [0.5, '#6c63ff'], [0.75, '#ff6b9d'], [1, '#ffd166']];

const BASE_LAYOUT = {
  paper_bgcolor: '#141728',
  plot_bgcolor: '#141728',
  font: { color: '#e2e8f0', size: 11, family: 'Segoe UI, sans-serif' },
  margin: { t: 10, b: 30, l: 100, r: 10 },
  xaxis: { gridcolor: '#2a2f4a', zeroline: false },
  yaxis: { gridcolor: '#2a2f4a', zeroline: false, automargin: true },
  legend: { orientation: 'h', y: -0.18, font: { size: 10 } },
  hoverlabel: { bgcolor: '#1c2035', bordercolor: '#2a2f4a' }
};
const CONFIG = { responsive: true, displayModeBar: false };

// On narrow screens put legends/colour bars under the map instead of beside it
const narrow = () => window.innerWidth < 900;
const mapLegend = () => narrow()
  ? { orientation: 'h', y: -0.15, bgcolor: 'rgba(0,0,0,0)', font: { size: 10 } }
  : { bgcolor: '#1c2035', bordercolor: '#2a2f4a', borderwidth: 1 };

let summary, cells;
let condLabels = {};
let state = { condition: 'all', colorBy: 'interferon' };

async function fetchJSON(url) {
  const res = await fetch(url, { headers: { 'ngrok-skip-browser-warning': 'true' } });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.json();
}

async function init() {
  try {
    [summary, cells] = await Promise.all([fetchJSON(`${API}/api/lupus/summary`), fetchJSON(`${API}/api/lupus/cells`)]);
  } catch (err) {
    console.error(err);
    document.getElementById('map-plot').innerHTML =
      '<p class="hint" style="padding:1rem">Lupus analysis not available. Run <code>python ml/download_lupus.py</code> and <code>python ml/lupus.py</code>, then restart the server.</p>';
    return;
  }
  summary.conditions.forEach(c => (condLabels[c.id] = c.label));

  renderGlance();
  buildControls();
  renderMap();
  renderIsgByType();
  buildDeSelect();
  renderPatients();
  renderComposition();
  document.getElementById('about-note').innerHTML =
    `<strong>Lupus:</strong> ${summary.source.lupus}.<br><strong>Healthy:</strong> ${summary.source.healthy}.<br><br>` +
    `Lupus cells were labelled by the autoencoder trained only on healthy cells (reference mapping) and agree with the ` +
    `original authors' expert labels for <strong>${(summary.label_transfer.agreement * 100).toFixed(1)}%</strong> of cells ` +
    `(<strong>${(summary.label_transfer.agreement_cytotoxic_merged * 100).toFixed(1)}%</strong> when CD8 T and NK cells, which share ` +
    `the same killing genes, are counted together).<br><br>` +
    `⚠️ ${summary.caveat}`;
}

function renderGlance() {
  const n = id => summary.conditions.find(c => c.id === id).n_cells;
  const fmt = v => v.toLocaleString('en-US');
  document.getElementById('g-healthy').textContent = fmt(n('healthy'));
  document.getElementById('g-lupus').textContent = fmt(n('lupus') + n('lupus_ifn'));
  document.getElementById('g-fold').textContent = summary.isg_fold_change + '×';
  document.getElementById('g-agree').textContent = (summary.label_transfer.agreement * 100).toFixed(0) + '%';
}

function makeButton(text, active, onClick, extraClass = '') {
  const b = document.createElement('button');
  b.className = `filter-btn ${extraClass}` + (active ? ' active' : '');
  b.textContent = text;
  b.addEventListener('click', () => onClick(b));
  return b;
}

function buildControls() {
  const condBox = document.getElementById('condition-filters');
  const opts = [['all', 'All'], ...summary.conditions.map(c => [c.id, c.label])];
  opts.forEach(([id, label]) => {
    condBox.appendChild(makeButton(label, id === state.condition, btn => {
      condBox.querySelectorAll('.filter-btn').forEach(x => x.classList.remove('active'));
      btn.classList.add('active');
      state.condition = id;
      renderMap();
    }, id === 'all' ? 'all' : ''));
  });

  const colorBox = document.getElementById('color-toggle');
  [['interferon', 'Interferon'], ['cell_type', 'Cell type'], ['condition', 'Condition']].forEach(([id, label]) => {
    colorBox.appendChild(makeButton(label, id === state.colorBy, btn => {
      colorBox.querySelectorAll('.filter-btn').forEach(x => x.classList.remove('active'));
      btn.classList.add('active');
      state.colorBy = id;
      renderMap();
    }));
  });
}

function selectedIndices() {
  const condIdx = state.condition === 'all' ? -1 : cells.conditions.indexOf(state.condition);
  const idx = [];
  for (let i = 0; i < cells.x.length; i++) if (condIdx < 0 || cells.condition[i] === condIdx) idx.push(i);
  return idx;
}

function hoverText(i) {
  return `${condLabels[cells.conditions[cells.condition[i]]]} · ${cells.patients[cells.patient[i]]}<br>` +
         `${cells.cell_types[cells.cell_type[i]]}<br>Interferon score: ${cells.isg[i].toFixed(2)}`;
}

function renderMap() {
  const idx = selectedIndices();
  let data;

  if (state.colorBy === 'interferon') {
    // Interferon levels are only comparable within the lupus study, so healthy cells are grey.
    const healthyIdx = cells.conditions.indexOf('healthy');
    const grey = idx.filter(i => cells.condition[i] === healthyIdx);
    const lit = idx.filter(i => cells.condition[i] !== healthyIdx).sort((a, b) => cells.isg[a] - cells.isg[b]);
    const maxIsg = Math.max(...cells.isg);
    data = [
      {
        x: grey.map(i => cells.x[i]), y: grey.map(i => cells.y[i]), text: grey.map(hoverText),
        name: 'Healthy (reference)', mode: 'markers', type: 'scattergl', hovertemplate: '%{text}<extra></extra>',
        marker: { size: 5, opacity: 0.35, color: '#4a5272' }
      },
      {
        x: lit.map(i => cells.x[i]), y: lit.map(i => cells.y[i]), text: lit.map(hoverText),
        name: 'Lupus', mode: 'markers', type: 'scattergl', hovertemplate: '%{text}<extra></extra>', showlegend: false,
        marker: {
          size: 5, opacity: 0.85, color: lit.map(i => cells.isg[i]),
          colorscale: ISG_SCALE, cmin: 0, cmax: maxIsg * 0.8,
          colorbar: narrow()
            ? { title: { text: 'IFN score', font: { size: 11 }, side: 'top' }, orientation: 'h', y: -0.3, thickness: 8, len: 0.8, outlinewidth: 0, tickfont: { size: 10 } }
            : { title: { text: 'IFN<br>score', font: { size: 11 } }, thickness: 10, len: 0.6, outlinewidth: 0, tickfont: { size: 10 } }
        }
      }
    ].filter(t => t.x.length);
  } else {
    const key = state.colorBy === 'cell_type' ? 'cell_type' : 'condition';
    const names = key === 'cell_type' ? cells.cell_types : cells.conditions.map(c => condLabels[c]);
    const colors = key === 'cell_type' ? PALETTE : cells.conditions.map(c => COND_COLORS[c]);
    const groups = {};
    idx.forEach(i => (groups[cells[key][i]] ??= []).push(i));
    data = Object.keys(groups).sort((a, b) => a - b).map(g => ({
      x: groups[g].map(i => cells.x[i]), y: groups[g].map(i => cells.y[i]), text: groups[g].map(hoverText),
      name: names[g], mode: 'markers', type: 'scattergl', hovertemplate: '%{text}<extra></extra>',
      marker: { size: 5, opacity: 0.75, color: colors[g % colors.length] }
    }));
  }

  const layout = {
    paper_bgcolor: '#141728',
    plot_bgcolor: '#0d0f1a',
    font: { color: '#e2e8f0', size: 12 },
    xaxis: { title: { text: 'UMAP 1' }, gridcolor: '#2a2f4a', zeroline: false },
    yaxis: { title: { text: 'UMAP 2' }, gridcolor: '#2a2f4a', zeroline: false },
    legend: mapLegend(),
    margin: { t: 20, b: 50, l: 50, r: 20 },
    hovermode: 'closest',
    uirevision: 'keep-zoom'
  };
  Plotly.react('map-plot', data, layout, CONFIG);
}

const shortName = t => t.replace(' Monocyte', ' Mono').replace('Megakaryocyte', 'Megakaryo.');

function renderIsgByType() {
  const types = summary.cell_types;
  const data = summary.conditions.filter(c => c.id !== 'healthy').map(c => ({
    type: 'bar', orientation: 'h', name: c.label,
    y: types.map(shortName), x: types.map(t => summary.isg_by_type[c.id]?.[t] ?? null),
    marker: { color: COND_COLORS[c.id] },
    hovertemplate: `${c.label}<br>%{y}: %{x:.2f}<extra></extra>`
  }));
  const layout = {
    ...BASE_LAYOUT, barmode: 'group', bargap: 0.25, height: 330,
    yaxis: { ...BASE_LAYOUT.yaxis, autorange: 'reversed' },
    xaxis: { ...BASE_LAYOUT.xaxis, title: { text: 'Mean ISG expression', font: { size: 10 } } },
    legend: { orientation: 'h', y: -0.22, font: { size: 10 } },
    margin: { t: 5, b: 55, l: 90, r: 10 }
  };
  document.getElementById('isg-plot').style.height = '330px';
  Plotly.newPlot('isg-plot', data, layout, CONFIG);
}

function buildDeSelect() {
  const sel = document.getElementById('de-type');
  Object.keys(summary.de_ifn_vs_rest).forEach(t => {
    const o = document.createElement('option');
    o.value = t;
    o.textContent = t;
    sel.appendChild(o);
  });
  sel.value = summary.de_ifn_vs_rest['CD14 Monocyte'] ? 'CD14 Monocyte' : sel.options[0]?.value;
  sel.addEventListener('change', () => renderDe(sel.value));
  renderDe(sel.value);
}

function renderDe(type) {
  const d = summary.de_ifn_vs_rest[type];
  if (!d) return;
  const max = Math.max(...d.up.map(g => g.log2fc));
  const container = document.createElement('div');
  container.className = 'shap-bar-container';
  d.up.forEach(g => {
    const row = document.createElement('div');
    row.className = 'shap-row';
    row.innerHTML = `
      <div class="shap-gene"></div>
      <div class="shap-bar-wrap"><div class="shap-bar" style="width:${(g.log2fc / max * 100).toFixed(1)}%"></div></div>
      <div class="shap-val">+${g.log2fc.toFixed(1)}</div>`;
    row.querySelector('.shap-gene').textContent = g.gene;
    row.title = `${g.gene}: log2 fold change ${g.log2fc}, adjusted p = ${g.padj.toExponential(1)}`;
    container.appendChild(row);
  });
  const note = document.createElement('p');
  note.className = 'hint';
  note.textContent = 'Values are log2 fold changes, IFN-β vs resting (+1 = 2× higher, +5 = 32× higher).';
  container.appendChild(note);
  document.getElementById('de-chart').replaceChildren(container);
}

function renderPatients() {
  const pts = summary.isg_by_patient.filter(p => p.patient.startsWith('patient'));
  const data = pts.map((p, k) => ({
    x: ['Resting', 'IFN-β'], y: [p.lupus, p.lupus_ifn], mode: 'lines+markers', type: 'scatter',
    name: p.patient, showlegend: false,
    line: { color: PALETTE[k % PALETTE.length], width: 2 }, marker: { size: 7 },
    hovertemplate: `${p.patient}<br>%{x}: %{y:.2f}<extra></extra>`
  }));
  const layout = {
    ...BASE_LAYOUT, margin: { t: 10, b: 30, l: 45, r: 15 },
    yaxis: { ...BASE_LAYOUT.yaxis, title: { text: 'ISG score', font: { size: 10 } }, rangemode: 'tozero' }
  };
  Plotly.newPlot('patient-plot', data, layout, CONFIG);
}

function renderComposition() {
  const conds = summary.conditions;
  const data = summary.cell_types.map((t, k) => ({
    type: 'bar', orientation: 'h', name: t,
    y: conds.map(c => c.label), x: conds.map(c => summary.composition[c.id]?.[t] ?? 0),
    marker: { color: PALETTE[k % PALETTE.length] },
    hovertemplate: `${t}<br>%{y}: %{x:.1f}%<extra></extra>`
  }));
  const layout = {
    ...BASE_LAYOUT, barmode: 'stack', showlegend: false,
    margin: { t: 5, b: 30, l: 100, r: 10 },
    yaxis: { ...BASE_LAYOUT.yaxis, autorange: 'reversed' },
    xaxis: { ...BASE_LAYOUT.xaxis, ticksuffix: '%', range: [0, 100] }
  };
  Plotly.newPlot('comp-plot', data, layout, CONFIG);
}

init();

// Author signature
console.log('%c🧬 Gene Expression Explorer%c\nDesigned & built by Devika Sanil · © 2026 · GEX-DS26-41F1CF', 'color:#6c63ff;font-size:16px;font-weight:800', 'color:#8892b0;font-size:12px');
