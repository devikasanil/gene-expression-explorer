# Gene Expression Explorer · Copyright (c) 2026 Devika Sanil · MIT License · GEX-DS26-41F1CF
"""
Gene Expression Explorer - end-to-end ML pipeline.

Raw PBMC 3k counts
  -> QC + normalisation + highly-variable genes (Scanpy)
  -> PyTorch autoencoder (1838 genes -> 64-D latent space)
  -> neighbour graph on the latent space -> UMAP (2-D) + Leiden clusters
  -> marker-based cell-type annotation of each cluster
  -> cluster classifier (pretrained encoder + linear head)
  -> SHAP (GradientExplainer) on the classifier: which genes drive each cluster
  -> JSON / NumPy / PNG outputs consumed by the FastAPI backend

Run from the project root:
    python ml/pipeline.py
"""

from __future__ import annotations

import argparse
import json
import os
import random
import time
import warnings
from pathlib import Path

warnings.filterwarnings("ignore", category=FutureWarning)
warnings.filterwarnings("ignore", message=".*inplace.*")
warnings.filterwarnings("ignore", message=".*faster on contiguous arrays.*")

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import scanpy as sc
import shap
import torch
import torch.nn as nn
from sklearn.model_selection import train_test_split

from nets import LATENT_DIM, Autoencoder, ClusterClassifier, Encoder

# --------------------------------------------------------------------------- #
# Config
# --------------------------------------------------------------------------- #
ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
MODEL_DIR = ROOT / "models"
OUT_DIR = ROOT / "outputs"

AUTHOR = "Devika Sanil · Gene Expression Explorer · GEX-DS26-41F1CF"
SEED = 0
AE_EPOCHS = 200       # upper bound; early stopping usually ends sooner
AE_PATIENCE = 15
AE_LR = 1e-3
MASK_PROB = 0.2       # fraction of genes zeroed at the input (denoising AE)
BATCH_SIZE = 128
N_NEIGHBORS = 10
LEIDEN_RESOLUTION = 1.0
MIN_CLUSTER_SIZE = 10
CLF_EPOCHS = 40
TOP_GENES = 10
SHAP_CELLS_PER_CLUSTER = 80
SHAP_BACKGROUND = 200

# Well-known PBMC marker genes, used only to put a biological name on each
# Leiden cluster (the clustering itself is fully unsupervised).
CELL_TYPE_MARKERS = {
    "Naive CD4 T": ["CCR7", "LEF1", "SELL", "TCF7", "LDHB"],
    "Memory CD4 T": ["CD40LG", "IL7R", "AQP3", "GPR183", "TNFRSF4"],
    "CD8 T": ["CD8A", "CD8B", "GZMK"],
    "NK": ["GNLY", "NKG7", "GZMB", "PRF1", "FCGR3A"],
    "B": ["MS4A1", "CD79A", "CD79B", "CD19"],
    "CD14 Monocyte": ["CD14", "LYZ", "S100A8", "S100A9"],
    "FCGR3A Monocyte": ["FCGR3A", "MS4A7", "LST1", "IFITM2"],
    "Dendritic": ["FCER1A", "CST3", "CLEC10A", "HLA-DQA1"],
    "Megakaryocyte": ["PPBP", "PF4", "GNG11"],
}


def set_seed(seed: int = SEED) -> None:
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    torch.use_deterministic_algorithms(True)
    os.environ["PYTHONHASHSEED"] = str(seed)


def log(msg: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


# --------------------------------------------------------------------------- #
# 1. Data + preprocessing
# --------------------------------------------------------------------------- #
def load_raw() -> sc.AnnData:
    raw_path = DATA_DIR / "pbmc3k_raw.h5ad"
    if raw_path.exists():
        log(f"Loading {raw_path.relative_to(ROOT)}")
        return sc.read_h5ad(raw_path)
    log("Raw data not found - downloading PBMC 3k from 10x Genomics via scanpy")
    DATA_DIR.mkdir(exist_ok=True)
    adata = sc.datasets.pbmc3k()
    adata.write_h5ad(raw_path)
    return adata


def preprocess(adata: sc.AnnData) -> sc.AnnData:
    """Standard Seurat/Scanpy PBMC 3k recipe."""
    adata = adata.copy()
    adata.var_names_make_unique()

    sc.pp.filter_cells(adata, min_genes=200)
    sc.pp.filter_genes(adata, min_cells=3)
    adata.var["mt"] = adata.var_names.str.startswith("MT-")
    sc.pp.calculate_qc_metrics(adata, qc_vars=["mt"], percent_top=None, log1p=False, inplace=True)
    adata = adata[(adata.obs.n_genes_by_counts < 2500) & (adata.obs.pct_counts_mt < 5)].copy()

    sc.pp.normalize_total(adata, target_sum=1e4)
    sc.pp.log1p(adata)
    adata.raw = adata  # keep log-normalised expression of all genes for annotation

    sc.pp.highly_variable_genes(adata, min_mean=0.0125, max_mean=3, min_disp=0.5)
    adata = adata[:, adata.var.highly_variable].copy()
    # Plain z-scaling (no regress_out) so that new datasets can be scaled with exactly the
    # same per-gene mean/std and mapped into the trained model (see ml/lupus.py).
    sc.pp.scale(adata, max_value=10)
    log(f"Preprocessed: {adata.n_obs} cells x {adata.n_vars} highly-variable genes")
    return adata


# --------------------------------------------------------------------------- #
# 2. Models (network definitions live in nets.py, shared with the backend)
# --------------------------------------------------------------------------- #


def train_autoencoder(X: np.ndarray) -> tuple[Autoencoder, list[float], list[float]]:
    """Denoising autoencoder: random genes are masked at the input and the network
    must reconstruct the full profile. Early stopping keeps the best validation model."""
    X_tr, X_val = train_test_split(X, test_size=0.1, random_state=SEED)
    X_tr, X_val = torch.tensor(X_tr), torch.tensor(X_val)

    model = Autoencoder(X.shape[1])
    opt = torch.optim.Adam(model.parameters(), lr=AE_LR, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.ReduceLROnPlateau(opt, factor=0.5, patience=5)
    loss_fn = nn.MSELoss()
    gen = torch.Generator().manual_seed(SEED)

    train_hist, val_hist = [], []
    best_val, best_state, bad_epochs = float("inf"), None, 0
    for epoch in range(1, AE_EPOCHS + 1):
        model.train()
        perm = torch.randperm(len(X_tr), generator=gen)
        total = 0.0
        for i in range(0, len(X_tr), BATCH_SIZE):
            xb = X_tr[perm[i : i + BATCH_SIZE]]
            if len(xb) < 2:
                continue
            mask = (torch.rand(xb.shape, generator=gen) > MASK_PROB).float()
            recon, _ = model(xb * mask)
            loss = loss_fn(recon, xb)
            opt.zero_grad()
            loss.backward()
            opt.step()
            total += loss.item() * len(xb)
        train_hist.append(total / len(X_tr))

        model.eval()
        with torch.no_grad():
            val_hist.append(loss_fn(model(X_val)[0], X_val).item())
        sched.step(val_hist[-1])
        if epoch == 1 or epoch % 10 == 0:
            log(f"  AE epoch {epoch:3d}  train MSE {train_hist[-1]:.4f}  val MSE {val_hist[-1]:.4f}")

        if val_hist[-1] < best_val - 1e-4:
            best_val, bad_epochs = val_hist[-1], 0
            best_state = {k: v.clone() for k, v in model.state_dict().items()}
        else:
            bad_epochs += 1
            if bad_epochs >= AE_PATIENCE:
                log(f"  early stop at epoch {epoch} (best val MSE {best_val:.4f})")
                break
    model.load_state_dict(best_state)
    model.eval()
    return model, train_hist, val_hist


def train_classifier(encoder: Encoder, X: np.ndarray, y: np.ndarray, n_clusters: int):
    idx_tr, idx_te = train_test_split(np.arange(len(X)), test_size=0.2, random_state=SEED, stratify=y)
    Xt, yt = torch.tensor(X), torch.tensor(y, dtype=torch.long)

    clf = ClusterClassifier(encoder, n_clusters)
    opt = torch.optim.Adam(clf.parameters(), lr=5e-4, weight_decay=1e-4)
    loss_fn = nn.CrossEntropyLoss()
    gen = torch.Generator().manual_seed(SEED)
    tr = torch.tensor(idx_tr)

    for _ in range(CLF_EPOCHS):
        clf.train()
        perm = tr[torch.randperm(len(tr), generator=gen)]
        for i in range(0, len(perm), BATCH_SIZE):
            b = perm[i : i + BATCH_SIZE]
            if len(b) < 2:
                continue
            loss = loss_fn(clf(Xt[b]), yt[b])
            opt.zero_grad()
            loss.backward()
            opt.step()

    clf.eval()
    with torch.no_grad():
        acc = (clf(Xt[idx_te]).argmax(1) == yt[idx_te]).float().mean().item()
    return clf, acc


# --------------------------------------------------------------------------- #
# 3. Clustering clean-up, annotation + explanation
# --------------------------------------------------------------------------- #
def merge_small_clusters(adata: sc.AnnData, min_size: int = MIN_CLUSTER_SIZE) -> np.ndarray:
    """Merge clusters with fewer than `min_size` cells into the cluster they are most
    connected to in the kNN graph, then renumber clusters by size (0 = largest)."""
    y = adata.obs["leiden"].astype(int).to_numpy().copy()
    conn = adata.obsp["connectivities"].tocsr()
    while True:
        sizes = np.bincount(y)
        small = [c for c in np.unique(y) if sizes[c] < min_size]
        if not small:
            break
        c = small[0]
        idx = np.where(y == c)[0]
        weights = np.bincount(y[conn[idx].indices], weights=conn[idx].data, minlength=len(sizes))
        weights[c] = 0
        y[idx] = int(np.argmax(weights))
        log(f"  merged tiny cluster {c} ({len(idx)} cells) into cluster {int(np.argmax(weights))}")

    order = np.argsort(-np.bincount(y))
    order = [c for c in order if np.bincount(y)[c] > 0]
    remap = {old: new for new, old in enumerate(order)}
    y = np.array([remap[v] for v in y])
    adata.obs["leiden"] = pd.Categorical(y.astype(str), categories=[str(i) for i in range(len(order))])
    return y


def annotate_clusters(adata: sc.AnnData) -> dict[str, str]:
    """Name each Leiden cluster after the PBMC cell type whose markers it expresses most."""
    raw_genes = set(adata.raw.var_names)
    score_cols = []
    for ct, genes in CELL_TYPE_MARKERS.items():
        genes = [g for g in genes if g in raw_genes]
        col = f"score_{ct}"
        sc.tl.score_genes(adata, genes, score_name=col, use_raw=True, random_state=SEED)
        score_cols.append(col)

    mean_scores = adata.obs.groupby("leiden", observed=True)[score_cols].mean()
    mean_scores.columns = list(CELL_TYPE_MARKERS)
    adata.obs.drop(columns=score_cols, inplace=True)
    return match_cell_types(mean_scores)


def match_cell_types(mean_scores: pd.DataFrame) -> dict[str, str]:
    """One-to-one matching of clusters to cell types. Each type's score is standardised
    across clusters (so marker sets of different strength are comparable), then the
    best (cluster, type) pairs are taken greedily. Extra clusters get their best type + suffix."""
    z = (mean_scores - mean_scores.mean()) / (mean_scores.std() + 1e-9)
    pairs = z.stack().sort_values(ascending=False)
    labels, used = {}, set()
    for (cl, ct), _ in pairs.items():
        if str(cl) in labels or ct in used:
            continue
        labels[str(cl)] = ct
        used.add(ct)
    for cl in z.index:
        if str(cl) not in labels:
            ct = z.loc[cl].idxmax()
            labels[str(cl)] = f"{ct} (2)"
    return labels


def explain_with_shap(clf: ClusterClassifier, X: np.ndarray, y: np.ndarray, genes: list[str], n_clusters: int):
    rng = np.random.default_rng(SEED)
    background = torch.tensor(X[rng.choice(len(X), SHAP_BACKGROUND, replace=False)])
    explainer = shap.GradientExplainer(clf, background)

    result = {}
    for c in range(n_clusters):
        idx = np.where(y == c)[0]
        idx = rng.choice(idx, min(len(idx), SHAP_CELLS_PER_CLUSTER), replace=False)
        sv = explainer.shap_values(torch.tensor(X[idx]), nsamples=100, rseed=SEED)
        # shap returns either a list (one array per class) or an array [cells, genes, classes]
        sv_c = sv[c] if isinstance(sv, list) else sv[..., c]
        mean_contrib = sv_c.mean(axis=0)  # signed: genes pushing cells *towards* cluster c
        # Report genes that are *up* in this cluster (positive marker genes). Genes whose
        # absence defines the cluster (e.g. HLA genes for T cells) are left out of the list.
        upregulated = X[y == c].mean(axis=0) > 0
        mean_contrib = np.where(upregulated, mean_contrib, -np.inf)
        top = np.argsort(mean_contrib)[::-1][:TOP_GENES]
        result[str(c)] = [{"gene": genes[i], "shap_value": float(mean_contrib[i])} for i in top]
        log(f"  SHAP cluster {c}: {', '.join(genes[i] for i in top[:6])}")
    return result


# --------------------------------------------------------------------------- #
# 4. Plots
# --------------------------------------------------------------------------- #
PALETTE = ["#6c63ff", "#00d4aa", "#ff6b9d", "#ffd166", "#4cc9f0", "#ff9f43", "#c77dff", "#f72585", "#90e0ef", "#a3e635"]


def plot_loss(train_hist, val_hist, path: Path):
    fig, ax = plt.subplots(figsize=(7, 4), facecolor="#0d0f1a")
    ax.set_facecolor("#0d0f1a")
    ax.plot(train_hist, color="#6c63ff", lw=2, label="train")
    ax.plot(val_hist, color="#00d4aa", lw=2, label="validation")
    ax.set_xlabel("Epoch", color="#e2e8f0")
    ax.set_ylabel("Reconstruction MSE", color="#e2e8f0")
    ax.set_title("Autoencoder training", color="#e2e8f0")
    ax.tick_params(colors="#8892b0")
    for s in ax.spines.values():
        s.set_color("#2a2f4a")
    ax.legend(facecolor="#1c2035", edgecolor="#2a2f4a", labelcolor="#e2e8f0")
    fig.tight_layout()
    fig.savefig(path, dpi=150)
    plt.close(fig)


def plot_umap(emb: np.ndarray, y: np.ndarray, labels: dict[str, str], path: Path):
    fig, ax = plt.subplots(figsize=(8, 7), facecolor="#0d0f1a")
    ax.set_facecolor("#0d0f1a")
    for c in sorted(set(y)):
        m = y == c
        ax.scatter(emb[m, 0], emb[m, 1], s=6, alpha=0.8, color=PALETTE[c % len(PALETTE)],
                   label=f"{c}: {labels[str(c)]}")
        cx, cy = np.median(emb[m], axis=0)
        ax.text(cx, cy, str(c), color="white", fontsize=12, weight="bold", ha="center", va="center")
    ax.set_xlabel("UMAP 1", color="#e2e8f0")
    ax.set_ylabel("UMAP 2", color="#e2e8f0")
    ax.set_title("PBMC 3k - autoencoder latent space", color="#e2e8f0")
    ax.tick_params(colors="#8892b0")
    for s in ax.spines.values():
        s.set_color("#2a2f4a")
    ax.legend(markerscale=3, fontsize=8, facecolor="#1c2035", edgecolor="#2a2f4a", labelcolor="#e2e8f0",
              loc="center left", bbox_to_anchor=(1, 0.5))
    fig.tight_layout()
    fig.savefig(path, dpi=150, bbox_inches="tight")
    plt.close(fig)


# --------------------------------------------------------------------------- #
# Main
# --------------------------------------------------------------------------- #
def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--resolution", type=float, default=LEIDEN_RESOLUTION,
                        help=f"Leiden resolution (higher = more clusters, default {LEIDEN_RESOLUTION})")
    args = parser.parse_args()

    set_seed()
    torch.set_num_threads(1)  # single thread keeps training bit-for-bit reproducible
    MODEL_DIR.mkdir(exist_ok=True)
    OUT_DIR.mkdir(exist_ok=True)
    sc.settings.verbosity = 0

    adata = preprocess(load_raw())
    X = np.asarray(adata.X, dtype=np.float32)
    genes = adata.var_names.tolist()

    log("Training autoencoder")
    ae, train_hist, val_hist = train_autoencoder(X)
    with torch.no_grad():
        latent = ae.encoder(torch.tensor(X)).numpy()
    adata.obsm["X_ae"] = latent

    log("Building neighbour graph, UMAP and Leiden clusters on the latent space")
    sc.pp.neighbors(adata, use_rep="X_ae", n_neighbors=N_NEIGHBORS, metric="cosine", random_state=SEED)
    sc.tl.umap(adata, random_state=SEED)
    sc.tl.leiden(adata, resolution=args.resolution, random_state=SEED,
                 flavor="igraph", n_iterations=2, directed=False)
    y = merge_small_clusters(adata)
    n_clusters = int(y.max()) + 1
    log(f"  {n_clusters} clusters, sizes: {np.bincount(y).tolist()}")

    labels = annotate_clusters(adata)
    adata.obs["cell_type"] = adata.obs["leiden"].map(labels)
    for c in range(n_clusters):
        log(f"  cluster {c}: {labels[str(c)]}")

    # Classical differential expression, saved for comparison with SHAP
    sc.tl.rank_genes_groups(adata, "leiden", method="wilcoxon", use_raw=True)
    de_markers = {str(c): [str(g) for g in adata.uns["rank_genes_groups"]["names"][str(c)][:TOP_GENES]]
                  for c in range(n_clusters)}

    log("Training cluster classifier on top of the encoder")
    ae_copy = Autoencoder(X.shape[1])
    ae_copy.load_state_dict(ae.state_dict())
    clf, acc = train_classifier(ae_copy.encoder, X, y, n_clusters)
    log(f"  held-out accuracy: {acc:.3f}")

    log("Computing SHAP values")
    shap_genes = explain_with_shap(clf, X, y, genes, n_clusters)

    overlap = {c: len({g["gene"] for g in shap_genes[c]} & set(de_markers[c])) for c in shap_genes}
    log(f"  SHAP top-{TOP_GENES} overlap with Wilcoxon markers: {overlap}")

    # ------------------------------------------------------------------ save
    log("Saving outputs")
    torch.save({"state_dict": ae.state_dict(), "n_genes": X.shape[1], "latent_dim": LATENT_DIM, "genes": genes,
                "author": AUTHOR}, MODEL_DIR / "autoencoder.pth")
    torch.save({"state_dict": clf.state_dict(), "n_genes": X.shape[1], "n_clusters": n_clusters, "genes": genes,
                "author": AUTHOR}, MODEL_DIR / "classifier.pth")

    emb = adata.obsm["X_umap"]
    np.save(OUT_DIR / "latent_rep.npy", latent)
    np.save(OUT_DIR / "umap_embedding.npy", emb)
    np.save(OUT_DIR / "cluster_labels.npy", y.astype(np.int64))
    # Everything needed to map new cells into this reference (lupus analysis, simulator)
    np.savez_compressed(
        OUT_DIR / "reference.npz",
        genes=np.array(genes),
        mean=adata.var["mean"].to_numpy(np.float32),
        std=adata.var["std"].to_numpy(np.float32),
        X=X.astype(np.float16),
        latent=latent.astype(np.float32),
        umap=emb.astype(np.float32),
        clusters=y.astype(np.int64),
    )

    cells = [
        {
            "cell_id": i,
            "barcode": str(bc),
            "x": float(emb[i, 0]),
            "y": float(emb[i, 1]),
            "cluster": str(y[i]),
            "cell_type": labels[str(y[i])],
            "n_genes": int(adata.obs["n_genes_by_counts"].iloc[i]),
            "total_counts": int(adata.obs["total_counts"].iloc[i]),
        }
        for i, bc in enumerate(adata.obs_names)
    ]
    clusters = [
        {"id": str(c), "label": labels[str(c)], "n_cells": int((y == c).sum()), "de_markers": de_markers[str(c)]}
        for c in range(n_clusters)
    ]
    stats = {
        "author": AUTHOR,
        "n_cells": int(adata.n_obs),
        "n_genes": int(adata.n_vars),
        "n_clusters": n_clusters,
        "latent_dim": LATENT_DIM,
        "ae_final_val_mse": round(val_hist[-1], 4),
        "classifier_accuracy": round(acc, 4),
        "shap_de_overlap": overlap,
    }

    for name, obj in [("umap_data.json", cells), ("shap_genes.json", shap_genes),
                      ("clusters.json", clusters), ("stats.json", stats)]:
        with open(OUT_DIR / name, "w") as f:
            json.dump(obj, f, indent=1 if name != "umap_data.json" else None)

    plot_loss(train_hist, val_hist, OUT_DIR / "training_loss.png")
    plot_umap(emb, y, labels, OUT_DIR / "umap_clusters.png")
    adata.write_h5ad(DATA_DIR / "pbmc3k_processed.h5ad")
    log("Done.")


if __name__ == "__main__":
    main()
