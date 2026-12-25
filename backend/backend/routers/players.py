"""Player roster teams and reference images for naming players in footage.

Images are stored in data/player_gallery (identity.PlayerGallery), outside the
public static folder, keyed by the player's team and shirt number. The player
must already exist in the roster (scripts/seed_roster.py) with a team and a
shirt number.
"""

from pathlib import Path
from threading import Lock

import cv2
import numpy as np
from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from sqlalchemy import text
from sqlalchemy.engine import RowMapping
from sqlalchemy.orm import Session

from identity import MAX_IMAGES_PER_PLAYER, PlayerGallery
from identity.enroll import crops_from_images

from ..database import get_db

router = APIRouter(prefix="/api/players", tags=["players"])
PROJECT_ROOT = Path(__file__).resolve().parents[2]
MAX_IMAGE_BYTES = 10 * 1024 * 1024


@router.get("/roster")
def list_photo_players(db: Session = Depends(get_db)):
    # A photo gallery needs a team and a shirt number. Keep each player ID.
    query = text("""
        SELECT p.player_id AS id, p.name, p.jersey_no AS number, t.team_name AS team
        FROM players AS p
        JOIN teams AS t ON p.team_id = t.team_id
        WHERE p.jersey_no IS NOT NULL
        ORDER BY t.team_name, p.name, p.player_id
    """)
    result = db.execute(query)
    players = []
    for row in result.mappings():
        players.append(dict(row))
    return players


@router.get("/roster-teams")
def list_player_teams(db: Session = Depends(get_db)):
    # Read the roster directly so teams with no recorded events are included.
    query = text("""
        SELECT DISTINCT p.name, t.team_id AS teamId, t.team_name AS team
        FROM players AS p
        JOIN teams AS t ON p.team_id = t.team_id
        WHERE p.name IS NOT NULL AND p.name <> ''
        ORDER BY t.team_name, p.name
    """)
    result = db.execute(query)
    teams = []
    for row in result.mappings():
        teams.append(dict(row))
    return teams


class _EnrolmentDetector:
    """A YOLO instance of its own, used under a lock.

    Ultralytics predictors keep per-instance state, so the model shared with
    the video job (ModelCache.yolo) must not be called from a request thread
    while a job is running.
    """

    def __init__(self) -> None:
        self._lock = Lock()
        self._model = None

    def crops(self, images):
        with self._lock:
            if self._model is None:
                from ultralytics import YOLO

                self._model = YOLO(str(PROJECT_ROOT / "models" / "best.pt"))
            return crops_from_images(images, self._model)


detector = _EnrolmentDetector()


def _player(db: Session, player_id: int) -> RowMapping:
    find_player = text("""
        SELECT players.player_id, players.name, players.jersey_no, teams.team_name
        FROM players
        LEFT JOIN teams ON teams.team_id = players.team_id
        WHERE players.player_id = :player_id
    """)
    result = db.execute(find_player, {"player_id": player_id})
    player = result.mappings().first()
    if player is None:
        raise HTTPException(status_code=404, detail="Player not found.")
    if player["team_name"] is None or player["jersey_no"] is None:
        raise HTTPException(status_code=422, detail="The player needs a team and a shirt number first.")
    return player


def _listing(player: RowMapping) -> dict:
    gallery = PlayerGallery()
    images = gallery.list_images(player["team_name"], player["jersey_no"])
    # The image ID is the filename without the folder or extension.
    image_ids = []
    for path in images:
        image_ids.append(Path(path).stem)
    return {
        "player_id": player["player_id"],
        "team": player["team_name"],
        "jersey_no": player["jersey_no"],
        "name": player["name"],
        "images": image_ids,
        "max_images": MAX_IMAGES_PER_PLAYER,
    }


@router.get("/{player_id}/reference-images")
def list_reference_images(player_id: int, db: Session = Depends(get_db)):
    player = _player(db, player_id)
    return _listing(player)


@router.post("/{player_id}/reference-images", status_code=201)
def add_reference_images(
    player_id: int,
    images: list[UploadFile] = File(...),
    db: Session = Depends(get_db),
):
    # A normal def lets FastAPI run image processing in a worker thread.
    player = _player(db, player_id)
    if not 1 <= len(images) <= MAX_IMAGES_PER_PLAYER:
        raise HTTPException(status_code=422, detail=f"Send between 1 and {MAX_IMAGES_PER_PLAYER} images.")
    # Read one extra byte to tell when a file exceeds the limit.
    decoded = []
    for upload in images:
        data = upload.file.read(MAX_IMAGE_BYTES + 1)
        upload.file.close()
        if len(data) > MAX_IMAGE_BYTES:
            raise HTTPException(status_code=413, detail=f"{upload.filename}: image exceeds 10 MB.")
        image_bytes = np.frombuffer(data, dtype=np.uint8)
        image = cv2.imdecode(image_bytes, cv2.IMREAD_COLOR)
        if image is None:
            raise HTTPException(status_code=415, detail=f"{upload.filename}: not a readable image.")
        decoded.append(image)

    crops, rejected = detector.crops(decoded)
    if not crops:
        raise HTTPException(status_code=422, detail="No player could be found in the images.")
    try:
        PlayerGallery().enroll(player["team_name"], player["jersey_no"], player["name"], crops)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error

    response = _listing(player)
    response["stored"] = len(crops)
    rejected_files = []
    for index in rejected:
        rejected_files.append(images[index].filename)
    response["rejected"] = rejected_files
    return response


@router.delete("/{player_id}/reference-images/{image_id}", status_code=204)
def delete_reference_image(player_id: int, image_id: str, db: Session = Depends(get_db)):
    player = _player(db, player_id)
    gallery = PlayerGallery()
    removed = gallery.remove_image(player["team_name"], player["jersey_no"], image_id)
    if not removed:
        raise HTTPException(status_code=404, detail="Image not found.")
