# Gene Expression Explorer · Copyright (c) 2026 Devika Sanil · MIT License · GEX-DS26-41F1CF
"""
Download the lupus PBMC dataset (Kang et al. 2018, Nature Biotechnology, GEO: GSE96583, batch 2)
and save it as data/lupus_kang2018.h5ad.

PBMCs from 8 lupus (SLE) patients, profiled at rest ("ctrl") and after interferon-beta
stimulation ("stim") - interferon over-activity is the hallmark of lupus.

    python ml/download_lupus.py
"""

import gzip
import urllib.request
from pathlib import Path

import anndata as ad
import numpy as np
import pandas as pd
import scipy.io
import scipy.sparse as sp

ROOT = Path(__file__).resolve().parent.parent
RAW_DIR = ROOT / "data" / "kang2018_raw"
OUT = ROOT / "data" / "lupus_kang2018.h5ad"

GEO = "https://ftp.ncbi.nlm.nih.gov/geo"
FILES = {
    "ctrl.mtx.gz": f"{GEO}/samples/GSM2560nnn/GSM2560248/suppl/GSM2560248_2.1.mtx.gz",
    "ctrl_barcodes.tsv.gz": f"{GEO}/samples/GSM2560nnn/GSM2560248/suppl/GSM2560248_barcodes.tsv.gz",
    "stim.mtx.gz": f"{GEO}/samples/GSM2560nnn/GSM2560249/suppl/GSM2560249_2.2.mtx.gz",
    "stim_barcodes.tsv.gz": f"{GEO}/samples/GSM2560nnn/GSM2560249/suppl/GSM2560249_barcodes.tsv.gz",
    "genes.tsv.gz": f"{GEO}/series/GSE96nnn/GSE96583/suppl/GSE96583_batch2.genes.tsv.gz",
    "annotation.tsv.gz": f"{GEO}/series/GSE96nnn/GSE96583/suppl/GSE96583_batch2.total.tsne.df.tsv.gz",
}


def download():
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    for name, url in FILES.items():
        dest = RAW_DIR / name
        if dest.exists():
            continue
        print(f"Downloading {name} ...", flush=True)
        urllib.request.urlretrieve(url, dest)


def build() -> ad.AnnData:
    genes = pd.read_csv(RAW_DIR / "genes.tsv.gz", sep="\t", header=None, names=["gene_ids", "symbol"])
    ann = pd.read_csv(RAW_DIR / "annotation.tsv.gz", sep="\t", index_col=0)
    ann = ann[ann["multiplets"] == "singlet"]

    parts = []
    for cond in ["ctrl", "stim"]:
        with gzip.open(RAW_DIR / f"{cond}.mtx.gz") as f:
            m = sp.csr_matrix(scipy.io.mmread(f, spmatrix=True).T, dtype=np.float32)  # cells x genes
        barcodes = pd.read_csv(RAW_DIR / f"{cond}_barcodes.tsv.gz", header=None)[0].tolist()
        a = ad.AnnData(X=m)
        a.obs_names = barcodes
        a.var_names = genes["symbol"].values
        a.var["gene_ids"] = genes["gene_ids"].values
        a.var_names_make_unique()

        # The same barcode can occur in both runs, so match annotations per condition.
        cond_ann = ann[ann["stim"] == cond]
        cond_ann = cond_ann[~cond_ann.index.duplicated(keep=False)]
        keep = a.obs_names.intersection(cond_ann.index)
        a = a[keep].copy()
        a.obs["condition"] = cond
        a.obs["patient"] = cond_ann.loc[keep, "ind"].astype(str).values
        a.obs["author_cell_type"] = cond_ann.loc[keep, "cell"].astype(str).values
        a.obs_names = [f"{bc}_{cond}" for bc in a.obs_names]
        parts.append(a)

    return ad.concat(parts, join="outer", merge="same")


if __name__ == "__main__":
    download()
    adata = build()
    adata.write_h5ad(OUT)
    print(adata)
    print(adata.obs.groupby(["condition", "author_cell_type"], observed=True).size().unstack(0))
