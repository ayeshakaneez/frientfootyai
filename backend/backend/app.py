from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from .database import Base, engine
from .schema import ensure_schema
from .routers import features, players, processing, teams, users, batches, history, favorites


# Find the folder beside this file where the backend serves pages and photos.
static_folder = Path(__file__).resolve().parent / "static"
static_folder.mkdir(exist_ok=True)

# Create missing tables and apply existing table updates in SQL Server.
Base.metadata.create_all(bind=engine)
ensure_schema(engine)

app = FastAPI(
    title="Footy AI API",
    description="Flutter, SQL Server, and football video-processing backend",
    version="2.0.0",
)

# Let the React frontend send requests to the backend.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.mount("/static", StaticFiles(directory=static_folder), name="static")
# Each router adds a group of URLs to the API.
app.include_router(users.router)
app.include_router(processing.router)
app.include_router(players.router)
app.include_router(teams.router)
app.include_router(features.router)
app.include_router(batches.router)
app.include_router(history.router)
app.include_router(favorites.router)


@app.on_event("startup")
def on_server_start():
    batches.restore_batches()
    processing.sweep_media()


@app.get("/")
def root():
    return FileResponse(static_folder / "index.html")


@app.get("/health")
def health():
    return {"status": "healthy"}
