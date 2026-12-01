# 🧬 Gene Expression Explorer

An interactive⁠​​‌​‌​​​​‌‌​​​‌‌​​‌​‌​​‌​​‌​​​​​​​‌‌​​‌​​​‌‌​​​​​​‌‌​​‌​​​‌‌​‌‌​​​‌​​​​​​‌​​​‌​​​‌‌​​‌​‌​‌‌‌​‌‌​​‌‌​‌​​‌​‌‌​‌​‌‌​‌‌​​​​‌​​‌​​​​​​‌​‌​​‌‌​‌‌​​​​‌​‌‌​‌‌‌​​‌‌​‌​​‌​‌‌​‌‌​​​​‌​​​​​​‌‌‌‌‌​​​​‌​​​​​​‌‌​​‌‌‌​‌‌​​‌​‌​‌‌​‌‌‌​​‌‌​​‌​‌​​‌​‌‌​‌​‌‌​​‌​‌​‌‌‌‌​​​​‌‌‌​​​​​‌‌‌​​‌​​‌‌​​‌​‌​‌‌‌​​‌‌​‌‌‌​​‌‌​‌‌​‌​​‌​‌‌​‌‌‌‌​‌‌​‌‌‌​​​‌​‌‌​‌​‌‌​​‌​‌​‌‌‌‌​​​​‌‌‌​​​​​‌‌​‌‌​​​‌‌​‌‌‌‌​‌‌‌​​‌​​‌‌​​‌​‌​‌‌‌​​‌​​​‌​​​​​​‌‌‌‌‌​​​​‌​​​​​​‌​​​‌‌‌​‌​​​‌​‌​‌​‌‌​​​​​‌​‌‌​‌​‌​​​‌​​​‌​‌​​‌‌​​‌‌​​‌​​​‌‌​‌‌​​​‌​‌‌​‌​​‌‌​‌​​​​‌‌​​​‌​‌​​​‌‌​​​‌‌​​​‌​‌​​​​‌‌​‌​​​‌‌​⁠ web app for exploring **single-cell RNA-seq** data from human blood. It has three parts:

1. **Explorer**: a **PyTorch denoising autoencoder** learns a 64-dimensional representation of 2,638 healthy blood
   cells. **UMAP** and **Leiden clustering** reveal 9 immune cell types, and **SHAP** explains which genes the model
   uses to recognise each one.
2. **Healthy vs Lupus**: 24,248 cells from 8 **lupus (SLE) patients** are mapped onto the healthy model, at rest
   and after **interferon-β**, the signalling molecule that drives lupus.
3. **Simulation Lab**: an **in-silico perturbation** tool. Knock genes out or switch them on in any cell, and watch
   the trained networks predict its new identity, move it across the map, and reveal the knock-on genes.

A **FastAPI** backend serves the results and runs the models live, and the frontend is built with **Plotly.js**.

![UMAP of the autoencoder latent space](outputs/umap_clusters.png)

## Pipeline

```
Healthy PBMC 3k (2,700 cells × 32,738 genes)
 └─ QC, normalisation, log1p, 1,838 highly-variable genes, z-scaling        (Scanpy)
     └─ Denoising autoencoder 1838 → 512 → 128 → 64 → … → 1838              (PyTorch)
         └─ kNN graph on the 64-D latent space (cosine)
             ├─ UMAP → 2-D map of cells
             └─ Leiden → 9 clusters → cell-type names from known marker genes
                 └─ Classifier (pretrained encoder + linear head)
                     └─ SHAP GradientExplainer → genes driving each cell type

Lupus PBMCs (Kang et al. 2018: 8 patients, resting + IFN-β)
 └─ same QC/normalisation → scaled on resting cells → encoder → 64-D latent
     ├─ cell type = majority vote of 15 nearest healthy cells (reference mapping)
     ├─ position on the healthy UMAP
     └─ interferon signature, composition, Wilcoxon tests per cell type

Simulation Lab
 └─ edited expression profile → classifier (cell type) + encoder (map position) + decoder (knock-on genes)
```

## 1 · Healthy reference

| Step | Details |
|---|---|
| QC | cells with < 200 or ≥ 2,500 genes, or ≥ 5 % mitochondrial reads removed → **2,638 cells** |
| Autoencoder | masking noise (20 % of genes zeroed), batch-norm + dropout, Adam, early stopping on a 10 % validation split |
| Clustering | Leiden (resolution 1.0) on a cosine kNN graph of the latent space; clusters < 10 cells merged into their neighbour |
| Annotation | one-to-one matching of clusters to PBMC cell types by standardised marker-gene scores |
| Explainability | SHAP values of the cluster classifier: genes up-regulated in a cluster that push cells towards it |

| Cluster | Cell type | Cells | Top SHAP genes |
|---|---|---|---|
| 0 | Naive CD4 T | 691 | TRABD2A, LTB, IL32, RP11-291B21.2, LDLRAP1 |
| 1 | CD14 Monocyte | 476 | S100A8, LGALS2, TYROBP, FCN1, CST3 |
| 2 | Memory CD4 T | 419 | TNFRSF4, MAL, LTB, IL32, GPR183 |
| 3 | NK | 379 | NKG7, CST7, CCL5, GZMA, GZMH |
| 4 | B | 345 | CD79A, MS4A1, CD79B, HLA-DQB1, HLA-DQA1 |
| 5 | FCGR3A Monocyte | 158 | FCGR3A, LST1, IFITM3, C1QA, CEBPB |
| 6 | CD8 T | 115 | GZMK, NCR3, IL32, MLLT6, LTB |
| 7 | Dendritic | 38 | FCER1A, CLEC10A, SERPINF1, ENHO, CD1C |
| 8 | Megakaryocyte | 17 | PPBP, PF4, MYL9, SDPR, AP001189.4 |

- Cluster classifier held-out accuracy: **80 %** overall, **91 %** when naive and memory CD4 T cells (which blend
  into each other) are counted together.
- SHAP recovers textbook markers (*CD79A/MS4A1* for B cells, *NKG7/GZMA* for NK cells, *PPBP/PF4* for megakaryocytes,
  *FCER1A/CD1C* for dendritic cells) and overlaps with a classical Wilcoxon test (`outputs/stats.json`).

![Autoencoder training curve](outputs/training_loss.png)

## 2 · Healthy vs Lupus

Lupus data: [Kang et al. 2018, *Nature Biotechnology*](https://www.nature.com/articles/nbt.4042) (GEO
[GSE96583](https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=GSE96583)). These are PBMCs from 8 lupus patients,
profiled at rest and after interferon-β stimulation. Over-active type-I interferon signalling is the molecular
hallmark of lupus.

- **Reference mapping works:** the autoencoder never saw a lupus cell, yet its cell-type calls agree with the
  authors' expert labels for **83.5 %** of 24,248 cells. That rises to **89.8 %** when CD8 T and NK cells are counted
  together, since both share the same killing genes and most cytotoxic CD8 T cells sit in the NK cluster of the
  healthy reference.
- **Interferon signature (15 classic ISGs) rises 9.9×** after IFN-β (0.22 → 2.17), in **every cell type** and
  **every one of the 8 patients**.
- **The top induced genes are the canonical interferon genes**, *ISG15, IFI6, IFIT1, IFIT3, MX1, LY6E, ISG20*. Monocytes
  also switch on *CXCL10* and *TNFSF10*, and dendritic cells switch on *IRF7*.
- ⚠️ The healthy and lupus cells come from different studies and 10x chemistries. Cell types can be matched across
  them, but absolute expression levels cannot be compared fairly. Interferon is therefore compared only between the
  same patients' resting and stimulated cells, and lupus genes are scaled on the resting lupus cells to remove the
  technical shift.

## 3 · Simulation Lab

Pick a cell (a preset or any cell on the map) and a set of gene edits. *Knockout* sets a gene to "not expressed",
and *overexpress* sets it to the level of the top 1 % of cells. The edit is applied at 0 → 100 % strength, and at
each step the **classifier** predicts the cell type, the **encoder** places the cell on the map, and the **decoder**
shows which other genes the model moves along with the edit.

| Scenario | What the model does |
|---|---|
| Make a T cell a killer (↑ NKG7, GNLY, GZMB, PRF1 …) | Naive CD4 T → **NK at 58 %** strength. On its own it lowers naive genes (*SELL, MAL, LTB*) and raises *CCL4, GZMK* |
| Lupus interferon storm (↑ ISGs in a monocyte) | Identity unchanged (interferon changes state, not type). Predicts ↑ ***TNFSF13B* (BAFF)**, the target of the lupus drug belimumab, plus *IL1B, PSME1* |
| Erase B-cell identity (✕ CD79A/B, MS4A1, HLA-II …) | B → T-cell-like at 75 % strength |
| Monocyte → dendritic cell (recipe built from SHAP genes) | CD14 Monocyte → **Dendritic at 92 %**, predicting ↑ HLA class II antigen-presentation genes |

You can also build your own edits, or load a "reprogramming recipe" between any two cell types (knock out the
source type's top SHAP genes and switch on the target type's).

> This is a "what-if" experiment on a model of healthy blood cells, a way to explore what the network has learned.
> It does not predict what a real cell would do.

## Project structure

```
gene_project/
├── ml/
│   ├── pipeline.py        # healthy reference: preprocessing → autoencoder → UMAP/Leiden → SHAP
│   ├── nets.py            # network definitions + reference-mapping helpers (shared with the backend)
│   ├── download_lupus.py  # downloads the lupus dataset from GEO
│   └── lupus.py           # maps lupus cells onto the reference and compares conditions
├── backend/
│   ├── main.py            # FastAPI JSON API + serves the frontend
│   └── simulator.py       # in-silico perturbation engine
├── frontend/              # index.html (landing), dashboard.html, compare.html, simulate.html
├── outputs/               # results used by the app (JSON, NumPy, plots, lupus/)
├── models/                # trained autoencoder and classifier weights
├── data/                  # datasets (git-ignored; downloaded automatically)
├── run.py                 # starts the web app
└── requirements.txt
```

## Run it

```bash
python -m venv .venv
.venv\Scripts\activate            # Windows  (macOS/Linux: source .venv/bin/activate)
pip install torch --index-url https://download.pytorch.org/whl/cpu
pip install -r requirements.txt

python run.py                     # open http://127.0.0.1:8000
```

The trained models and all outputs are in the repo, so `python run.py` works straight away. To rebuild everything
from scratch:

```bash
python ml/pipeline.py             # healthy reference (~3–4 min on a laptop CPU; downloads PBMC 3k if needed)
python ml/download_lupus.py       # ~59 MB from NCBI GEO
python ml/lupus.py                # healthy vs lupus analysis (~1 min)
```

> **Windows tip:** if `import torch` fails with *"An Application Control policy has blocked this file"*
> (Smart App Control), install an older build: `pip install torch==2.6.0 --index-url https://download.pytorch.org/whl/cpu`.

## API

| Endpoint | Returns |
|---|---|
| `GET /api/stats` | dataset size, number of clusters, model metrics |
| `GET /api/umap` | UMAP coordinates, cluster and cell type of every healthy cell |
| `GET /api/clusters` | cluster labels, sizes and Wilcoxon marker genes |
| `GET /api/shap` / `GET /api/shap/{cluster}` | top SHAP genes per cluster |
| `GET /api/cell/{id}` | one cell plus the top genes of its cluster |
| `GET /api/lupus/summary` | interferon scores, composition, differential expression, label-transfer accuracy |
| `GET /api/lupus/cells` | healthy + lupus cells on the shared map |
| `GET /api/simulate/options` | genes, preset scenarios, representative cell per type |
| `GET /api/simulate/recipe?source=…&target=…` | SHAP-based reprogramming recipe between two cell types |
| `POST /api/simulate` | runs a perturbation: `{cell_id, perturbations: [{gene, mode}], steps}` |

Interactive docs: http://127.0.0.1:8000/docs

## Tech stack

PyTorch · Scanpy · UMAP · Leiden · SHAP · scikit-learn · FastAPI · Plotly.js

## License

[MIT](LICENSE) © 2026 Devika Sanil

## Data

- [PBMC 3k](https://www.10xgenomics.com/datasets/3-k-pbm-cs-from-a-healthy-donor-1-standard-1-1-0): 10x Genomics,
  healthy donor.
- Kang, H. M. *et al.* (2018). Multiplexed droplet single-cell RNA-sequencing using natural genetic variation.
  *Nature Biotechnology* 36, 89–94. GEO: GSE96583.
