# Gene Expression Explorer · Copyright (c) 2026 Devika Sanil · MIT License · GEX-DS26-41F1CF
"""In-silico perturbation simulator.

Takes one cell's expression profile, knocks genes out or over-expresses them, and runs the
edited profile through the trained models at increasing strength:

  * classifier -> how the predicted cell type changes
  * encoder + kNN to reference cells -> where the cell moves on the UMAP
  * decoder -> which *other* genes the autoencoder expects to change with it

This is a model-based "what if" experiment, not a causal biological prediction.
"""

from __future__ import annotations

from pathlib import Path

import numpy as np
import torch

from ml.nets import load_models, place_on_umap

ROOT = Path(__file__).resolve().parent.parent

PRESETS = [
    {
        "id": "make_cytotoxic",
        "name": "Make a T cell a killer",
        "description": "Give a naive CD4 T cell the cytotoxic toolkit of NK cells (granzymes, perforin, granulysin). "
                       "Watch it cross the map — and see which naive genes the model switches off by itself.",
        "start_type": "Naive CD4 T",
        "genes": [{"gene": g, "mode": "overexpress"} for g in
                  ["NKG7", "GNLY", "GZMB", "GZMA", "GZMH", "PRF1", "CST7", "CTSW", "FGFBP2", "CCL5"]],
    },
    {
        "id": "ifn_storm",
        "name": "Lupus interferon storm",
        "description": "Switch on the interferon genes that are over-active in lupus. Interferon changes a cell's "
                       "state, not its identity, so the monocyte should stay a monocyte — look at the downstream "
                       "genes the model predicts (e.g. TNFSF13B = BAFF, the target of the lupus drug belimumab).",
        "start_type": "CD14 Monocyte",
        "genes": [{"gene": g, "mode": "overexpress"} for g in
                  ["ISG15", "IFI6", "IFIT3", "IFIT1", "MX1", "LY6E", "ISG20", "IFI27", "IFITM3", "OAS1", "IFI35", "IRF7"]],
    },
    {
        "id": "b_identity_ko",
        "name": "Erase B-cell identity",
        "description": "Knock out the B-cell receptor complex and antigen-presentation (HLA class II) genes. "
                       "How many genes does it take before the model stops calling it a B cell?",
        "start_type": "B",
        "genes": [{"gene": g, "mode": "knockout"} for g in
                  ["CD79A", "CD79B", "MS4A1", "TCL1A", "LINC00926", "CD37", "CD72", "VPREB3", "BANK1", "CD22",
                   "FCRLA", "IGLL5", "HLA-DQA1", "HLA-DQB1", "HLA-DPB1", "HLA-DRB1", "HLA-DPA1", "HLA-DMA",
                   "HLA-DMB", "CD74", "HLA-DRA"]],
    },
    {
        "id": "mono_to_dc",
        "name": "Monocyte → dendritic cell",
        "description": "Reprogramming using the model's own explanation: knock out the top SHAP genes of CD14 "
                       "monocytes and switch on the top SHAP genes of dendritic cells.",
        "start_type": "CD14 Monocyte",
        "reprogram": ["CD14 Monocyte", "Dendritic"],
        "genes": [],
    },
]


class Simulator:
    def __init__(self, out_dir: Path, model_dir: Path, labels: dict[int, str], shap_genes: dict | None = None):
        ref = np.load(out_dir / "reference.npz")
        self.genes = [str(g) for g in ref["genes"]]
        self.gene_idx = {g: i for i, g in enumerate(self.genes)}
        self.X = ref["X"].astype(np.float32)
        self.mean, self.std = ref["mean"], ref["std"]
        self.latent_ref, self.umap_ref = ref["latent"], ref["umap"]
        self.clusters = ref["clusters"]
        self.labels = labels
        self.ae, self.clf, _ = load_models(model_dir)

        # Scaled value meaning "gene not expressed", and "as high as the top 1 % of cells"
        self.off_level = ((0 - self.mean) / self.std).astype(np.float32)
        self.high_level = np.percentile(self.X, 99, axis=0).astype(np.float32)
        self.high_level = np.maximum(self.high_level, self.X.max(axis=0) * 0.5)

        # A representative cell per cluster: the cell closest to its cluster's latent centroid
        self.representative = {}
        for c in np.unique(self.clusters):
            idx = np.where(self.clusters == c)[0]
            centroid = self.latent_ref[idx].mean(0)
            self.representative[labels[int(c)]] = int(idx[np.argmin(((self.latent_ref[idx] - centroid) ** 2).sum(1))])

        self.shap_genes = shap_genes or {}
        self.label_to_id = {v: str(k) for k, v in labels.items()}

        presets = []
        for p in PRESETS:
            genes = p["genes"]
            if "reprogram" in p:
                genes = self.reprogram_recipe(*p["reprogram"])
            genes = [g for g in genes if g["gene"] in self.gene_idx]
            presets.append({**p, "genes": genes, "start_cell": self.representative.get(p["start_type"], 0)})
        self.presets = presets

    def reprogram_recipe(self, source: str, target: str, n: int = 10) -> list[dict]:
        """Knock out the source type's top SHAP genes, over-express the target type's."""
        src = [g["gene"] for g in self.shap_genes.get(self.label_to_id.get(source, ""), [])][:n]
        tgt = [g["gene"] for g in self.shap_genes.get(self.label_to_id.get(target, ""), [])][:n]
        return ([{"gene": g, "mode": "overexpress"} for g in tgt]
                + [{"gene": g, "mode": "knockout"} for g in src if g not in tgt])

    def run(self, cell_id: int, perturbations: list[dict], steps: int = 12) -> dict:
        x0 = self.X[cell_id].copy()
        target = x0.copy()
        applied = []
        for p in perturbations:
            i = self.gene_idx.get(p["gene"])
            if i is None:
                continue
            target[i] = self.off_level[i] if p["mode"] == "knockout" else max(self.high_level[i], x0[i])
            applied.append(i)

        alphas = np.linspace(0, 1, steps + 1, dtype=np.float32)
        batch = x0[None, :] + alphas[:, None] * (target - x0)[None, :]

        with torch.no_grad():
            xt = torch.tensor(batch)
            probs = torch.softmax(self.clf(xt), 1).numpy()
            latent = self.ae.encoder(xt).numpy()
            recon = self.ae.decoder(torch.tensor(latent)).numpy()
        pos = place_on_umap(latent, self.latent_ref, self.umap_ref)
        # Start exactly on the cell's real UMAP position and fade that correction out as the
        # perturbation grows, so the path begins on the clicked cell and ends where the model puts it.
        pos = pos + (1 - alphas)[:, None] * (self.umap_ref[cell_id] - pos[0])[None, :]

        # Downstream genes: change in the decoder's reconstruction, in log-expression units,
        # excluding the genes we edited ourselves.
        delta = (recon[-1] - recon[0]) * self.std
        delta[applied] = 0
        order = np.argsort(delta)
        up = [{"gene": self.genes[i], "change": round(float(delta[i]), 3)} for i in order[::-1][:8] if delta[i] > 0]
        down = [{"gene": self.genes[i], "change": round(float(delta[i]), 3)} for i in order[:8] if delta[i] < 0]

        n = len(self.labels)
        label_list = [self.labels[i] for i in range(n)]
        return {
            "cell_id": cell_id,
            "start_type": self.labels[int(self.clusters[cell_id])],
            "applied": [self.genes[i] for i in applied],
            "skipped": [p["gene"] for p in perturbations if p["gene"] not in self.gene_idx],
            "labels": label_list,
            "steps": [
                {"strength": round(float(a), 3), "x": round(float(pos[k, 0]), 3), "y": round(float(pos[k, 1]), 3),
                 "probs": [round(float(v), 4) for v in probs[k]], "predicted": label_list[int(probs[k].argmax())]}
                for k, a in enumerate(alphas)
            ],
            "downstream_up": up,
            "downstream_down": down,
        }
