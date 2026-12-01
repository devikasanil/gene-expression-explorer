/* Gene Expression Explorer · Copyright (c) 2026 Devika Sanil · MIT License · GEX-DS26-41F1CF */
const API = '';

// Same palette as the pipeline's umap_clusters.png, so plot and image match.
const PALETTE = ['#6c63ff', '#00d4aa', '#ff6b9d', '#ffd166', '#4cc9f0', '#ff9f43', '#c77dff', '#f72585', '#90e0ef', '#a3e635'];
const colorFor = c => PALETTE[Number(c) % PALETTE.length];

let allCells = [];
let clusterInfo = {};   // id -> { id, label, n_cells }
let shapCache = {};     // id -> top genes
let plotReady = false;

async function fetchJSON(url) {
  const res = await fetch(url, { headers: { 'ngrok-skip-browser-warning': 'true' } });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.json();
}

async function init() {
  try {
    const [stats, umapData, clusterData, shapData] = await Promise.all([
      fetchJSON(`${API}/api/stats`),
      fetchJSON(`${API}/api/umap`),
      fetchJSON(`${API}/api/clusters`),
      fetchJSON(`${API}/api/shap`)
    ]);

    allCells = umapData.cells;
    clusterData.clusters.forEach(c => (clusterInfo[c.id] = c));
    shapCache = shapData.clusters;

    renderStats(stats);
    buildFilters();
    renderUMAP(allCells);
    renderShap(shapCache['0'], '0');
  } catch (err) {
    console.error(err);
    document.getElementById('umap-plot').innerHTML =
      '<p class="hint" style="padding:1rem">Could not load data from the backend. Start it with <code>python run.py</code>.</p>';
  }
}

function renderStats(s) {
  const fmt = n => Number(n).toLocaleString('en-US');
  document.getElementById('stat-cells').textContent = fmt(s.n_cells);
  document.getElementById('stat-genes').textContent = fmt(s.n_genes);
  document.getElementById('stat-clusters').textContent = s.n_clusters;
  document.getElementById('stat-latent').textContent = s.latent_dim;
  document.getElementById('subtitle').textContent =
    `PBMC Single-Cell RNA-seq · ${fmt(s.n_cells)} Cells · ${s.n_clusters} Clusters`;
}

function buildFilters() {
  const container = document.getElementById('cluster-filters');
  const ids = ['all', ...Object.keys(clusterInfo).sort((a, b) => a - b)];

  ids.forEach(c => {
    const btn = document.createElement('button');
    btn.className = 'filter-btn' + (c === 'all' ? ' all active' : '');
    btn.textContent = c === 'all' ? 'All' : `Cluster ${c}`;
    if (c !== 'all') btn.title = `${clusterInfo[c].label} · ${clusterInfo[c].n_cells} cells`;
    btn.addEventListener('click', () => filterCluster(c, btn));
    container.appendChild(btn);
  });
}

function filterCluster(cluster, btn) {
  document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');

  const filtered = cluster === 'all' ? allCells : allCells.filter(c => c.cluster === cluster);
  renderUMAP(filtered);

  if (cluster !== 'all') renderShap(shapCache[cluster], cluster);
}

function renderUMAP(cells) {
  const traces = {};

  cells.forEach(cell => {
    const c = cell.cluster;
    if (!traces[c]) {
      traces[c] = {
        x: [], y: [], text: [], mode: 'markers', type: 'scatter',
        name: `${c} · ${clusterInfo[c]?.label ?? 'Cluster ' + c}`,
        marker: { color: colorFor(c), size: 5, opacity: 0.8 },
        hovertemplate: '%{text}<extra></extra>',
        customdata: []
      };
    }
    traces[c].x.push(cell.x);
    traces[c].y.push(cell.y);
    traces[c].text.push(`Cell ${cell.cell_id} | Cluster ${c} · ${cell.cell_type}`);
    traces[c].customdata.push(cell.cell_id);
  });

  const data = Object.keys(traces).sort((a, b) => a - b).map(k => traces[k]);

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
    hovermode: 'closest'
  };

  const config = { responsive: true, displayModeBar: false };
  const plotEl = document.getElementById('umap-plot');

  Plotly.react(plotEl, data, layout, config);

  // Attach the click handler only once (Plotly.react keeps listeners).
  if (!plotReady) {
    plotEl.on('plotly_click', ev => {
      const cell = allCells[ev.points[0].customdata];
      if (!cell) return;
      showCellInfo(cell);
      fetchJSON(`${API}/api/cell/${cell.cell_id}`)
        .then(d => renderShap(d.top_genes, cell.cluster))
        .catch(console.error);
    });
    plotReady = true;
  }
}

function showCellInfo(cell) {
  document.getElementById('cell-details').style.display = 'block';
  document.querySelector('#cell-info-card .hint').style.display = 'none';

  const badge = document.getElementById('cell-badge');
  badge.textContent = `Cluster ${cell.cluster} · ${cell.cell_type}`;
  badge.style.background = colorFor(cell.cluster);

  document.getElementById('info-cell-id').textContent = cell.cell_id;
  document.getElementById('info-cluster').textContent = cell.cluster;
  document.getElementById('info-type').textContent = cell.cell_type;
  document.getElementById('info-genes').textContent = cell.n_genes.toLocaleString('en-US');
  document.getElementById('info-x').textContent = cell.x.toFixed(3);
  document.getElementById('info-y').textContent = cell.y.toFixed(3);
}

function renderShap(genes, clusterId) {
  if (!genes || !genes.length) return;
  document.getElementById('shap-hint').style.display = 'none';
  const label = clusterInfo[clusterId]?.label;
  document.getElementById('shap-cluster-label').textContent =
    `— Cluster ${clusterId}${label ? ' · ' + label : ''}`;

  const max = Math.max(...genes.map(g => g.shap_value));
  const container = document.createElement('div');
  container.className = 'shap-bar-container';

  genes.forEach(g => {
    const row = document.createElement('div');
    row.className = 'shap-row';
    row.innerHTML = `
      <div class="shap-gene"></div>
      <div class="shap-bar-wrap"><div class="shap-bar" style="width:${(g.shap_value / max * 100).toFixed(1)}%"></div></div>
      <div class="shap-val">${g.shap_value.toFixed(4)}</div>`;
    row.querySelector('.shap-gene').textContent = g.gene;
    row.querySelector('.shap-gene').title = g.gene;
    container.appendChild(row);
  });

  const chart = document.getElementById('shap-chart');
  chart.replaceChildren(container);
}

init();

// Author signature
console.log('%c🧬 Gene Expression Explorer%c\nDesigned & built by Devika Sanil · © 2026 · GEX-DS26-41F1CF', 'color:#6c63ff;font-size:16px;font-weight:800', 'color:#8892b0;font-size:12px');
