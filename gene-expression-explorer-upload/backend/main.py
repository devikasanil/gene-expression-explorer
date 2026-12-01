# Gene Expression Explorer · Copyright (c) 2026 Devika Sanil · MIT License · GEX-DS26-41F1CF
"""FastAPI backend for the Gene Expression Explorer.

Serves the outputs of `ml/pipeline.py` and `ml/lupus.py` as a JSON API, runs the
in-silico perturbation simulator, and serves the static frontend.
"""

import json
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from backend.simulator import Simulator

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "outputs"
MODEL_DIR = ROOT / "models"
FRONTEND_DIR = ROOT / "frontend"


def _load(name: str, required: bool = True):
    path = OUT_DIR / name
    if not path.exists():
        if not required:
            return None
        raise RuntimeError(
            f"{path.relative_to(ROOT)} not found. Run the ML pipeline first:  python ml/pipeline.py"
        )
    with open(path) as f:
        return json.load(f)


umap_data = _load("umap_data.json")
shap_genes = _load("shap_genes.json")
clusters = _load("clusters.json")
stats = _load("stats.json")
lupus_summary = _load("lupus/summary.json", required=False)
lupus_cells = _load("lupus/cells.json", required=False)
cluster_by_id = {c["id"]: c for c in clusters}

simulator = Simulator(OUT_DIR, MODEL_DIR, {int(c["id"]): c["label"] for c in clusters}, shap_genes)

app = FastAPI(title="Gene Expression Explorer", version="3.0")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["GET", "POST"], allow_headers=["*"])


# ------------------------------------------------------------------ healthy reference
@app.get("/api/stats")
def get_stats():
    return stats


@app.get("/api/umap")
def get_umap():
    return {"cells": umap_data, "total": len(umap_data)}


@app.get("/api/clusters")
def get_clusters():
    return {"clusters": clusters}


@app.get("/api/shap")
def get_all_shap():
    return {"clusters": shap_genes}


@app.get("/api/shap/{cluster_id}")
def get_shap(cluster_id: str):
    if cluster_id not in shap_genes:
        raise HTTPException(status_code=404, detail=f"Cluster {cluster_id} not found")
    return {
        "cluster": cluster_id,
        "label": cluster_by_id[cluster_id]["label"],
        "top_genes": shap_genes[cluster_id],
    }


@app.get("/api/cell/{cell_id}")
def get_cell(cell_id: int):
    if not 0 <= cell_id < len(umap_data):
        raise HTTPException(status_code=404, detail="Cell not found")
    cell = umap_data[cell_id]
    return {"cell": cell, "top_genes": shap_genes.get(cell["cluster"], [])}


# ------------------------------------------------------------------ healthy vs lupus
def _need_lupus():
    if lupus_summary is None:
        raise HTTPException(status_code=503, detail="Lupus analysis not built. Run: python ml/lupus.py")


@app.get("/api/lupus/summary")
def get_lupus_summary():
    _need_lupus()
    return lupus_summary


@app.get("/api/lupus/cells")
def get_lupus_cells():
    _need_lupus()
    return lupus_cells


# ------------------------------------------------------------------ simulator
class Perturbation(BaseModel):
    gene: str
    mode: Literal["knockout", "overexpress"]


class SimulationRequest(BaseModel):
    cell_id: int
    perturbations: list[Perturbation] = Field(..., min_length=1, max_length=30)
    steps: int = Field(12, ge=2, le=40)


@app.get("/api/simulate/options")
def get_simulation_options():
    return {
        "genes": simulator.genes,
        "presets": simulator.presets,
        "representative_cells": simulator.representative,
    }


@app.get("/api/simulate/recipe")
def get_reprogram_recipe(source: str, target: str):
    if source not in simulator.label_to_id or target not in simulator.label_to_id:
        raise HTTPException(status_code=404, detail="Unknown cell type")
    return {"genes": [g for g in simulator.reprogram_recipe(source, target) if g["gene"] in simulator.gene_idx],
            "start_cell": simulator.representative[source]}


@app.post("/api/simulate")
def simulate(req: SimulationRequest):
    if not 0 <= req.cell_id < len(umap_data):
        raise HTTPException(status_code=404, detail="Cell not found")
    return simulator.run(req.cell_id, [p.model_dump() for p in req.perturbations], req.steps)


# Static frontend (must be mounted last so /api routes take priority)
app.mount("/", StaticFiles(directory=FRONTEND_DIR, html=True), name="frontend")
