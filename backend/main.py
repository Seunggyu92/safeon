"""Run with: python -m uvicorn backend.main:app --host 127.0.0.1 --port 8001"""

from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware

from .api.facilities import router as facilities_router
from .rdf_store import load_store
from .alerts import AlertIndex
from .api.alerts import router as alerts_router
from .api.statistics import router as statistics_router
from .connections import ConnectionIndex
from .api.connections import router as connections_router


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.rdf_store = load_store()
    app.state.alert_index = AlertIndex(app.state.rdf_store.graph("alerts"))
    app.state.connection_index = ConnectionIndex(app.state.rdf_store, app.state.alert_index)
    yield
    del app.state.connection_index
    del app.state.alert_index
    del app.state.rdf_store


app = FastAPI(title="SafeOn facility API", version="1.0.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:8000", "http://127.0.0.1:8000",
        "http://localhost:5173", "http://127.0.0.1:5173",
        "http://localhost:5500", "http://127.0.0.1:5500",
    ],
    allow_methods=["GET"], allow_headers=["*"],
)
app.include_router(facilities_router)
app.include_router(alerts_router)
app.include_router(statistics_router)
app.include_router(connections_router)


@app.get("/api/health", tags=["system"])
def health(request: Request):
    store = request.app.state.rdf_store
    return {"status": "ready", "counts": store.validation["counts"],
            "sources": store.validation["source_files"]}


@app.get("/api/validation", tags=["system"])
def validation(request: Request):
    return request.app.state.rdf_store.validation
