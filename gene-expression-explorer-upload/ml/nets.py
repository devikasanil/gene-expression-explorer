# Gene Expression Explorer · Copyright (c) 2026 Devika Sanil · MIT License · GEX-DS26-41F1CF
"""Neural networks and helpers shared by the pipeline, the lupus analysis and the backend."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import torch
import torch.nn as nn

LATENT_DIM = 64
MAX_SCALED = 10.0


class Encoder(nn.Module):
    def __init__(self, n_genes: int, latent_dim: int = LATENT_DIM):
        super().__init__()
        self.net = nn.Sequential(
            nn.Linear(n_genes, 512), nn.BatchNorm1d(512), nn.ReLU(), nn.Dropout(0.1),
            nn.Linear(512, 128), nn.BatchNorm1d(128), nn.ReLU(),
            nn.Linear(128, latent_dim),
        )

    def forward(self, x):
        return self.net(x)


class Decoder(nn.Module):
    def __init__(self, n_genes: int, latent_dim: int = LATENT_DIM):
        super().__init__()
        self.net = nn.Sequential(
            nn.Linear(latent_dim, 128), nn.BatchNorm1d(128), nn.ReLU(),
            nn.Linear(128, 512), nn.BatchNorm1d(512), nn.ReLU(),
            nn.Linear(512, n_genes),
        )

    def forward(self, z):
        return self.net(z)


class Autoencoder(nn.Module):
    def __init__(self, n_genes: int, latent_dim: int = LATENT_DIM):
        super().__init__()
        self.encoder = Encoder(n_genes, latent_dim)
        self.decoder = Decoder(n_genes, latent_dim)

    def forward(self, x):
        z = self.encoder(x)
        return self.decoder(z), z


class ClusterClassifier(nn.Module):
    """Pretrained encoder + linear head: genes -> cluster logits (explained with SHAP)."""

    def __init__(self, encoder: Encoder, n_clusters: int):
        super().__init__()
        self.encoder = encoder
        self.head = nn.Sequential(nn.ReLU(), nn.Linear(LATENT_DIM, n_clusters))

    def forward(self, x):
        return self.head(self.encoder(x))


# --------------------------------------------------------------------------- #
# Loading + reference mapping
# --------------------------------------------------------------------------- #
def load_models(model_dir: Path) -> tuple[Autoencoder, ClusterClassifier, list[str]]:
    ae_ckpt = torch.load(model_dir / "autoencoder.pth", map_location="cpu", weights_only=False)
    clf_ckpt = torch.load(model_dir / "classifier.pth", map_location="cpu", weights_only=False)
    ae = Autoencoder(ae_ckpt["n_genes"], ae_ckpt["latent_dim"])
    ae.load_state_dict(ae_ckpt["state_dict"])
    clf = ClusterClassifier(Encoder(clf_ckpt["n_genes"]), clf_ckpt["n_clusters"])
    clf.load_state_dict(clf_ckpt["state_dict"])
    ae.eval()
    clf.eval()
    return ae, clf, ae_ckpt["genes"]


def scale_like_reference(lognorm: np.ndarray, mean: np.ndarray, std: np.ndarray) -> np.ndarray:
    """Z-score log-normalised expression with the *reference* gene means/stds (as sc.pp.scale did)."""
    x = (lognorm - mean) / std
    return np.clip(x, -MAX_SCALED, MAX_SCALED).astype(np.float32)


def _unit(v: np.ndarray) -> np.ndarray:
    return v / (np.linalg.norm(v, axis=1, keepdims=True) + 1e-8)


def place_on_umap(latent_new: np.ndarray, latent_ref: np.ndarray, umap_ref: np.ndarray, k: int = 15):
    """Place new cells on the reference UMAP: weighted mean position of their k nearest
    reference cells in the latent space (cosine similarity)."""
    sims = _unit(latent_new) @ _unit(latent_ref).T
    idx = np.argpartition(-sims, k, axis=1)[:, :k]
    w = np.take_along_axis(sims, idx, axis=1).clip(min=1e-3)
    w = w / w.sum(axis=1, keepdims=True)
    return np.einsum("nk,nkd->nd", w, umap_ref[idx])
