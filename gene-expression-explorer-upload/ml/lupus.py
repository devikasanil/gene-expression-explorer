# Gene Expression Explorer · Copyright (c) 2026 Devika Sanil · MIT License · GEX-DS26-41F1CF
"""
Healthy vs lupus comparison.

Cells from 8 lupus (SLE) patients (Kang et al. 2018), at rest and after interferon-beta
stimulation, are pushed through the autoencoder that was trained on healthy PBMCs
("reference mapping"):

  lupus counts -> same normalisation + the healthy reference's gene scaling
               -> encoder -> 64-D latent -> classifier = cell type, kNN = position on the UMAP

Then the three conditions are compared:
  * cell-type composition
  * interferon-stimulated gene (ISG) signature per cell type and per patient
  * genes that change most with interferon in each cell type (Wilcoxon test)

Run after ml/pipeline.py and ml/download_lupus.py:
    python ml/lupus.py
"""

from __future__ import annotations

import json
import warnings
from pathlib import Path

warnings.filterwarnings("ignore")

import numpy as np
import pandas as pd
import scanpy as sc
import torch

from nets import load_models, place_on_umap, scale_like_reference

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
MODEL_DIR = ROOT / "models"
OUT_DIR = ROOT / "outputs"
LUPUS_OUT = OUT_DIR / "lupus"

SEED = 0
CELLS_PER_CONDITION_PLOT = 2638  # cells drawn per condition on the map (stats use all cells)
TOP_DE = 10

# Classic interferon-stimulated genes (the "interferon signature" measured in lupus patients)
ISG_GENES = ["ISG15", "IFI6", "IFI27", "IFI44L", "IFIT1", "IFIT3", "MX1", "OAS1",
             "RSAD2", "LY6E", "ISG20", "XAF1", "IFITM3", "EPSTI1", "HERC5"]

CONDITIONS = {
    "healthy": "Healthy donor",
    "lupus": "Lupus (resting)",
    "lupus_ifn": "Lupus + IFN-β",
}

# Our cluster names -> the authors' annotation categories, to measure label-transfer accuracy
TO_AUTHOR = {
    "Naive CD4 T": "CD4 T cells", "Memory CD4 T": "CD4 T cells", "CD8 T": "CD8 T cells",
    "NK": "NK cells", "B": "B cells", "CD14 Monocyte": "CD14+ Monocytes",
    "FCGR3A Monocyte": "FCGR3A+ Monocytes", "Dendritic": "Dendritic cells",
    "Megakaryocyte": "Megakaryocytes",
}


def log(msg):
    print(msg, flush=True)


def load_reference():
    ref = np.load(OUT_DIR / "reference.npz")
    clusters = json.load(open(OUT_DIR / "clusters.json"))
    labels = {int(c["id"]): c["label"] for c in clusters}
    healthy = sc.read_h5ad(DATA_DIR / "pbmc3k_processed.h5ad")
    return ref, labels, healthy


def prepare_lupus() -> sc.AnnData:
    path = DATA_DIR / "lupus_kang2018.h5ad"
    if not path.exists():
        raise SystemExit("data/lupus_kang2018.h5ad not found - run  python ml/download_lupus.py  first")
    adata = sc.read_h5ad(path)
    # Same QC and normalisation as the healthy reference
    sc.pp.filter_cells(adata, min_genes=200)
    adata.var["mt"] = adata.var_names.str.startswith("MT-")
    sc.pp.calculate_qc_metrics(adata, qc_vars=["mt"], percent_top=None, log1p=False, inplace=True)
    adata = adata[(adata.obs.n_genes_by_counts < 2500) & (adata.obs.pct_counts_mt < 5)].copy()
    sc.pp.normalize_total(adata, target_sum=1e4)
    sc.pp.log1p(adata)
    adata.obs["condition"] = adata.obs["condition"].map({"ctrl": "lupus", "stim": "lupus_ifn"})
    return adata


def gene_matrix(adata: sc.AnnData, genes: list[str], use_raw=False) -> np.ndarray:
    """Dense (cells x genes) log-expression for `genes`; genes absent from the data are 0."""
    src = adata.raw if use_raw else adata
    names = pd.Index(src.var_names)
    out = np.zeros((adata.n_obs, len(genes)), dtype=np.float32)
    present = [i for i, g in enumerate(genes) if g in names]
    if present:
        cols = names.get_indexer([genes[i] for i in present])
        sub = src.X[:, cols]
        out[:, present] = sub.toarray() if hasattr(sub, "toarray") else np.asarray(sub)
    return out


def map_to_reference(adata, ref, ae, labels, k: int = 15):
    """Reference mapping. Genes are z-scored with the lupus dataset's own *resting* cells
    (a simple batch correction: it removes the technical shift between the two experiments
    while keeping the interferon effect, since stimulated cells use the same scaling).
    Each cell is then encoded, labelled by majority vote of its k nearest healthy cells in
    the latent space, and placed on the healthy UMAP."""
    genes = [str(g) for g in ref["genes"]]
    missing = [g for g in genes if g not in adata.var_names]
    log(f"  {len(genes) - len(missing)}/{len(genes)} model genes found in the lupus data")
    M = gene_matrix(adata, genes)
    rest = (adata.obs["condition"] == "lupus").to_numpy()
    X = scale_like_reference(M, M[rest].mean(0), M[rest].std(0) + 1e-3)

    with torch.no_grad():
        xt = torch.tensor(X)
        latent = torch.cat([ae.encoder(xt[i:i + 4096]) for i in range(0, len(xt), 4096)]).numpy()

    unit = lambda v: v / (np.linalg.norm(v, axis=1, keepdims=True) + 1e-8)
    ref_unit = unit(ref["latent"])
    pred = np.empty(len(latent), dtype=int)
    conf = np.empty(len(latent), dtype=np.float32)
    n_types = int(ref["clusters"].max()) + 1
    for i in range(0, len(latent), 4096):
        sims = unit(latent[i:i + 4096]) @ ref_unit.T
        nn_idx = np.argpartition(-sims, k, axis=1)[:, :k]
        votes = ref["clusters"][nn_idx]
        counts = np.stack([np.bincount(v, minlength=n_types) for v in votes])
        pred[i:i + 4096] = counts.argmax(1)
        conf[i:i + 4096] = counts.max(1) / k

    adata.obs["cluster"] = pred
    adata.obs["cell_type"] = [labels[p] for p in pred]
    adata.obs["confidence"] = conf
    adata.obsm["X_umap"] = place_on_umap(latent, ref["latent"], ref["umap"], k=k)
    return adata


def isg_score(adata, use_raw=False) -> np.ndarray:
    """Mean log-expression of the interferon-stimulated genes (comparable across datasets
    because both are normalised to 10,000 counts per cell + log1p)."""
    return gene_matrix(adata, ISG_GENES, use_raw=use_raw).mean(axis=1)


def de_per_cell_type(lupus: sc.AnnData, cell_types: list[str]) -> dict:
    """Genes changing with interferon-beta, within each cell type (same patients, same study)."""
    out = {}
    for ct in cell_types:
        sub = lupus[lupus.obs["cell_type"] == ct].copy()
        counts = sub.obs["condition"].value_counts()
        if counts.get("lupus", 0) < 10 or counts.get("lupus_ifn", 0) < 10:
            continue
        sc.tl.rank_genes_groups(sub, "condition", groups=["lupus_ifn"], reference="lupus", method="wilcoxon")
        r = sub.uns["rank_genes_groups"]
        names = r["names"]["lupus_ifn"]
        lfc = r["logfoldchanges"]["lupus_ifn"]
        padj = r["pvals_adj"]["lupus_ifn"]
        up = [{"gene": str(names[i]), "log2fc": round(float(lfc[i]), 2), "padj": float(padj[i])}
              for i in range(len(names)) if lfc[i] > 0][:TOP_DE]
        down = [{"gene": str(names[i]), "log2fc": round(float(lfc[i]), 2), "padj": float(padj[i])}
                for i in range(len(names) - 1, -1, -1) if lfc[i] < 0][:5]
        out[ct] = {"up": up, "down": down}
    return out


def main():
    LUPUS_OUT.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(SEED)

    log("Loading healthy reference + trained models")
    ref, labels, healthy = load_reference()
    ae, _, _ = load_models(MODEL_DIR)
    type_order = [labels[i] for i in sorted(labels)]

    log("Preparing lupus cells (Kang et al. 2018)")
    lupus = prepare_lupus()
    log(f"  {lupus.n_obs} cells after QC: {lupus.obs['condition'].value_counts().to_dict()}")

    log("Mapping lupus cells onto the healthy autoencoder")
    lupus = map_to_reference(lupus, ref, ae, labels)

    # ---------------------------------------------------------- label transfer check
    predicted = lupus.obs["cell_type"].map(TO_AUTHOR)
    agree = predicted == lupus.obs["author_cell_type"]
    acc_total = float(agree.mean())
    acc_by_cond = {c: round(float(agree[lupus.obs["condition"] == c].mean()), 4) for c in ["lupus", "lupus_ifn"]}
    # CD8 T and NK cells share the same cytotoxic genes; in the healthy reference many cytotoxic
    # CD8 T cells sit inside the NK cluster, so also report agreement with those two merged.
    merge = lambda s: s.astype(str).replace({"CD8 T cells": "Cytotoxic (CD8 T / NK)", "NK cells": "Cytotoxic (CD8 T / NK)"})
    acc_merged = float((merge(predicted) == merge(lupus.obs["author_cell_type"])).mean())
    per_type = {t: round(float(agree[lupus.obs["author_cell_type"] == t].mean()), 3)
                for t in sorted(lupus.obs["author_cell_type"].unique())}
    confusion = pd.crosstab(lupus.obs["author_cell_type"], predicted)
    log(f"  agreement with the authors' cell-type labels: {acc_total:.3f}  {acc_by_cond}")
    log(f"  agreement with CD8 T + NK merged: {acc_merged:.3f}")
    log(confusion.to_string())

    # ---------------------------------------------------------- per-cell table, all conditions
    healthy_df = pd.DataFrame({
        "condition": "healthy",
        "patient": "healthy donor",
        "cell_type": healthy.obs["leiden"].astype(int).map(labels).values,
        "x": ref["umap"][:, 0], "y": ref["umap"][:, 1],
        "isg": isg_score(healthy, use_raw=True),
    })
    lupus_df = pd.DataFrame({
        "condition": lupus.obs["condition"].values,
        "patient": "patient " + lupus.obs["patient"].astype(str).values,
        "cell_type": lupus.obs["cell_type"].values,
        "x": lupus.obsm["X_umap"][:, 0], "y": lupus.obsm["X_umap"][:, 1],
        "isg": isg_score(lupus),
    })
    cells = pd.concat([healthy_df, lupus_df], ignore_index=True)

    # ---------------------------------------------------------- statistics
    composition = (cells.groupby("condition")["cell_type"].value_counts(normalize=True)
                   .unstack(fill_value=0).reindex(columns=type_order, fill_value=0) * 100).round(2)
    isg_by_type = cells.groupby(["condition", "cell_type"])["isg"].mean().unstack().reindex(columns=type_order).round(3)
    isg_by_cond = cells.groupby("condition")["isg"].mean().round(3)
    isg_by_patient = cells.groupby(["patient", "condition"])["isg"].mean().unstack().round(3)

    log("Interferon signature (mean ISG log-expression) per condition:")
    log(isg_by_cond.to_string())

    log("Differential expression (IFN-β vs resting) per cell type")
    de = de_per_cell_type(lupus, type_order)
    for ct, d in de.items():
        log(f"  {ct:16s} up: {', '.join(g['gene'] for g in d['up'][:6])}")

    summary = {
        "author": "Devika Sanil · Gene Expression Explorer · GEX-DS26-41F1CF",
        "conditions": [{"id": k, "label": v, "n_cells": int((cells["condition"] == k).sum())} for k, v in CONDITIONS.items()],
        "cell_types": type_order,
        "isg_genes": ISG_GENES,
        "composition": {c: composition.loc[c].to_dict() for c in CONDITIONS if c in composition.index},
        "isg_by_type": {c: {k: (None if pd.isna(v) else v) for k, v in isg_by_type.loc[c].items()}
                        for c in CONDITIONS if c in isg_by_type.index},
        "isg_by_condition": isg_by_cond.to_dict(),
        "isg_by_patient": [
            {"patient": p, **{c: (None if pd.isna(row.get(c)) else float(row.get(c))) for c in CONDITIONS}}
            for p, row in isg_by_patient.iterrows()
        ],
        "isg_fold_change": round(float(isg_by_cond["lupus_ifn"] / isg_by_cond["lupus"]), 2),
        "de_ifn_vs_rest": de,
        "label_transfer": {
            "method": "kNN vote (k=15) in the autoencoder latent space",
            "agreement": round(acc_total, 4),
            "agreement_cytotoxic_merged": round(acc_merged, 4),
            "by_condition": acc_by_cond,
            "by_author_type": per_type,
            "n_cells": int(lupus.n_obs),
        },
        "source": {
            "lupus": "Kang et al. 2018, Nature Biotechnology - PBMCs from 8 lupus patients (GEO GSE96583)",
            "healthy": "10x Genomics PBMC 3k, healthy donor",
        },
        "caveat": ("Healthy and lupus cells come from different studies and 10x chemistries. Cell types can be "
                   "matched across them, but absolute expression levels (such as the interferon score) cannot be "
                   "compared fairly, so interferon is only compared between resting and IFN-β-stimulated cells of "
                   "the same lupus patients."),
    }

    # ---------------------------------------------------------- cells for the map (subsampled)
    keep = []
    for c in CONDITIONS:
        idx = np.where(cells["condition"].values == c)[0]
        keep.extend(rng.choice(idx, min(len(idx), CELLS_PER_CONDITION_PLOT), replace=False))
    plot = cells.iloc[np.sort(keep)]
    cond_ids = list(CONDITIONS)
    patients = sorted(plot["patient"].unique())
    plot_json = {
        "conditions": cond_ids,
        "cell_types": type_order,
        "patients": patients,
        "x": plot["x"].round(3).tolist(),
        "y": plot["y"].round(3).tolist(),
        "condition": [cond_ids.index(c) for c in plot["condition"]],
        "cell_type": [type_order.index(t) for t in plot["cell_type"]],
        "patient": [patients.index(p) for p in plot["patient"]],
        "isg": plot["isg"].round(3).tolist(),
    }

    with open(LUPUS_OUT / "summary.json", "w") as f:
        json.dump(summary, f, indent=1)
    with open(LUPUS_OUT / "cells.json", "w") as f:
        json.dump(plot_json, f, separators=(",", ":"))
    log(f"Saved outputs/lupus/summary.json and cells.json ({len(plot)} cells on the map)")


if __name__ == "__main__":
    main()
