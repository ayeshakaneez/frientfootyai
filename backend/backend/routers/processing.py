"""FastAPI routes first, followed by the jobs that run after upload."""

from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from uuid import uuid4
import re
import threading
from time import perf_counter

import cv2
import httpx
import numpy as np
from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy import DateTime, text
from sqlalchemy.orm import Session

from feature_flags import load_features, separate_reels_enabled
from highlights import REEL_FILE_NAME, clips_from_events
from highlights.export import EVENT_REEL_FILES
from scorer_identifier import format_goal_event
from team_assigner import (
    TeamAssigner,
    TeamSample,
    crop_sharpness,
    rank_team_samples,
    kit_color_bgr,
    render_team_sample,
    safe_player_crop,
)

from .. import cleanup
from .. import match_lineups
from .. import written_summary
from ..pipeline_runtime import job_queue, model_cache
from ..database import SessionLocal, get_db
from ..models import Player, Team
from ..roster import find_team, get_roster_player, resolve_team
from ..sql_queries import insert_id
from ..schemas import TeamConfirmationRequest, VideoUrlRequest


router = APIRouter(tags=["processing"])
PROJECT_ROOT = Path(__file__).resolve().parents[2]
UPLOAD_DIR = PROJECT_ROOT / "backend" / "uploads"
OUTPUT_DIR = PROJECT_ROOT / "backend" / "static" / "outputs"
OCR_DIR = PROJECT_ROOT / "backend" / "static" / "ocr_debug"
TEAM_SAMPLE_DIR = PROJECT_ROOT / "backend" / "static" / "team_samples"
PLAYER_IMAGE_DIR = PROJECT_ROOT / "backend" / "static" / "player_images"
CLIP_DIR = PROJECT_ROOT / "backend" / "static" / "clips"
MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024
for directory in (
    UPLOAD_DIR,
    OUTPUT_DIR,
    OCR_DIR,
    TEAM_SAMPLE_DIR,
    PLAYER_IMAGE_DIR,
    CLIP_DIR,
):
    directory.mkdir(parents=True, exist_ok=True)

# Team calibration sampling. The old code hardcoded 12 frames over the first 45
# seconds and would accept a two-team model built from as few as two crops.
CALIBRATION_MIN_FRAMES = 24
CALIBRATION_MAX_FRAMES = 60
CALIBRATION_MIN_SAMPLES = 40
CALIBRATION_MIN_PER_CLUSTER = 12
CALIBRATION_MIN_SEPARATION = 12.0
# Player images per detected kit: the first plus alternatives the user can
# step through on the confirmation screen.
TEAM_SAMPLE_IMAGES_PER_TEAM = 6

# The band of the progress bar that the frame loop reports into.
PROGRESS_ANALYSIS_START = 15
PROGRESS_ANALYSIS_END = 90
PROGRESS_PERSIST = 94

# Clip URLs are built from a job uuid and a generated file name; both are matched
# strictly so a path cannot escape CLIP_DIR.
_SAFE_JOB_ID = re.compile(r"[0-9a-fA-F-]{8,64}")
_SAFE_CLIP_NAME = re.compile(r"[A-Za-z0-9_-]{1,64}\.mp4")

_jobs: dict[str, dict[str, Any]] = {}
_jobs_lock = threading.Lock()


# Upload, confirm the kits and check progress.
@router.get("/api/processing/lineups")
def available_lineups():
    return match_lineups.options()


@router.post("/api/processing/submit-file", status_code=202)
async def submit_file(
    background_tasks: BackgroundTasks,
    video: UploadFile = File(...),
    user_id: int | None = Form(None),
    fixture_id: str | None = Depends(match_lineups.upload_selection),
):
    # UploadScreen.jsx sends one file under the FormData key "video".
    suffix = Path(video.filename or "match.mp4").suffix.lower()
    if suffix not in {".mp4", ".mov", ".avi", ".mkv"}:
        raise HTTPException(status_code=415, detail="Unsupported video format.")

    # Save 1 MB at a time so a large video does not fill memory.
    temporary_path = UPLOAD_DIR / f"{uuid4()}{suffix}"
    size = 0
    try:
        with temporary_path.open("wb") as destination:
            while True:
                chunk = await video.read(1024 * 1024)
                if not chunk:
                    break
                size += len(chunk)
                if size > MAX_UPLOAD_BYTES:
                    raise HTTPException(status_code=413, detail="Video exceeds the 2 GB limit.")
                destination.write(chunk)
    except Exception:
        temporary_path.unlink(missing_ok=True)
        raise
    finally:
        await video.close()

    # Keep form values on the job until _persist_match saves the match.
    job_id = _create_job(temporary_path, user_id)
    _set_job(
        job_id,
        status="queued",
        stage="Queued for team detection",
        fixture_id=fixture_id,
    )
    job_queue.submit(_detect_team_candidates, job_id)
    return {"job_id": job_id, "status": "queued"}


@router.post("/api/processing/submit-url", status_code=202)
def submit_url(payload: VideoUrlRequest, background_tasks: BackgroundTasks):
    target = UPLOAD_DIR / f"{uuid4()}.mp4"
    try:
        with httpx.stream("GET", str(payload.video_url), follow_redirects=True, timeout=90) as response:
            response.raise_for_status()
            size = 0
            with target.open("wb") as destination:
                for chunk in response.iter_bytes(1024 * 1024):
                    size += len(chunk)
                    if size > MAX_UPLOAD_BYTES:
                        raise HTTPException(status_code=413, detail="Video exceeds the 2 GB limit.")
                    destination.write(chunk)
    except Exception:
        target.unlink(missing_ok=True)
        raise
    job_id = _create_job(target, payload.user_id)
    _set_job(job_id, status="queued", stage="Queued for team detection")
    job_queue.submit(_detect_team_candidates, job_id)
    return {"job_id": job_id, "status": "queued"}


def _confirmed_team_names(payload: TeamConfirmationRequest) -> tuple[str, str]:
    with SessionLocal() as db:
        first = _team_name(db, payload.team_1_id, payload.team_1_name)
        second = _team_name(db, payload.team_2_id, payload.team_2_name)
    return first, second


def _team_name(db, team_id, raw_name):
    # When a client sends an ID, use its database name.
    if team_id is not None:
        query = text("SELECT team_name FROM teams WHERE team_id = :team_id")
        team_name = db.execute(query, {"team_id": team_id}).scalar()
        if team_name is None:
            raise HTTPException(status_code=422, detail="Choose a team from the list.")
        return team_name

    # React sends the selected name. Resolve aliases such as team abbreviations.
    name = (raw_name or "").strip()
    if not name:
        raise HTTPException(status_code=422, detail="Choose a team for each kit.")
    existing = find_team(db, name)
    if existing is not None:
        return existing.team_name
    return name


@router.post("/api/processing/confirm-teams/{job_id}", status_code=202)
def confirm_teams(
    job_id: str,
    payload: TeamConfirmationRequest,
    background_tasks: BackgroundTasks,
):
    team_1_name, team_2_name = _confirmed_team_names(payload)
    if team_1_name.casefold() == team_2_name.casefold():
        raise HTTPException(status_code=422, detail="Choose a different team for each kit.")
    with _jobs_lock:
        job = _jobs.get(job_id)
        if job is None:
            raise HTTPException(status_code=404, detail="Processing job not found.")
        if job["status"] != "awaiting_team_confirmation":
            raise HTTPException(
                status_code=409,
                detail=f"Team names cannot be confirmed while the job is {job['status']}.",
            )
        if job.get("fixture_id"):
            try:
                match_lineups.validate_teams(job["fixture_id"], team_1_name, team_2_name)
            except ValueError as exc:
                raise HTTPException(422, str(exc)) from exc
        colors = job.get("detected_team_colors")
        if not colors or len(colors) != 2:
            raise HTTPException(status_code=409, detail="Detected team colors are unavailable.")
        job["team_a_name"] = team_1_name
        job["team_a_color"] = _rgb_hex(colors[0])
        job["team_b_name"] = team_2_name
        job["team_b_color"] = _rgb_hex(colors[1])
        job["status"] = "queued"
        job["stage"] = "Team names confirmed"
        job["progress_percent"] = 14
    job_queue.submit(_process_job, job_id)
    return {"job_id": job_id, "status": "queued"}


@router.get("/api/processing/clips/{job_id}/{file_name}")
def job_clip(job_id: str, file_name: str):
    """FileResponse lets the player seek to a specific point in the clip."""
    if not _SAFE_JOB_ID.fullmatch(job_id) or not _SAFE_CLIP_NAME.fullmatch(file_name):
        raise HTTPException(status_code=404, detail="Clip not found.")
    if file_name.lower() in EVENT_REEL_FILES.values() and not separate_reels_enabled():
        raise HTTPException(status_code=404, detail="Clip not found.")

    path = (CLIP_DIR / job_id / file_name).resolve()
    # Keep the requested video inside the clips folder.
    if not path.is_file() or CLIP_DIR.resolve() not in path.parents:
        raise HTTPException(status_code=404, detail="Clip not found.")
    return FileResponse(
        path,
        media_type="video/mp4",
        headers={"Accept-Ranges": "bytes", "Cache-Control": "public, max-age=3600"},
    )


@router.get("/api/processing/status/{job_id}")
def job_status(job_id: str):
    job = _job_snapshot(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Processing job not found.")
    return {
        "job_id": job.get("job_id"),
        "status": job.get("status"),
        "stage": job.get("stage"),
        "progress_percent": job.get("progress_percent"),
        "team_candidates": job.get("team_candidates"),
        "error": job.get("error"),
    }


@router.get("/api/processing/result/{job_id}")
def job_result(job_id: str):
    job = _job_snapshot(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Processing job not found.")
    if job["status"] != "completed":
        raise HTTPException(status_code=409, detail=f"Job is {job['status']}.")
    return {"job_id": job_id, "status": "completed", "result": job["result"]}


# History list. Both routes below read the same SQL rows.
def _saved_match_rows(db, user_id):
    # AS names the fields for React. Only the server needs the job_id.
    sql = """
        SELECT job_id, match_id AS matchId, match_date AS matchDate,
               location, user_id AS userId, status
        FROM matches
    """
    parameters = {}
    if user_id is not None:
        sql += " WHERE user_id = :user_id"
        parameters["user_id"] = user_id
    sql += " ORDER BY match_date DESC"

    query = text(sql).columns(matchDate=DateTime())
    result = db.execute(query, parameters)
    history = []
    for row in result.mappings():
        card = dict(row)
        job_id = card.pop("job_id")
        history.append((job_id, card))
    return history


@router.get("/api/history")
def match_history(user_id: int | None = None, db: Session = Depends(get_db)):
    """Home and Match History show one card for all clips from the same upload."""
    from . import batches

    # Prevent deletion between reading the videos and grouping them by job ID.
    with batches.LOCK:
        saved_rows = _saved_match_rows(db, user_id)
        return batches.grouped_history(saved_rows, user_id)


@router.get("/api/matches")
def get_matches(user_id: int | None = None, db: Session = Depends(get_db)):
    """One entry per video saved in SQL."""
    cards = []
    for job_id, card in _saved_match_rows(db, user_id):
        cards.append(card)
    return cards


@router.get("/api/matches/{match_id}")
def get_match_summary(match_id: int, db: Session = Depends(get_db)):
    # GET /api/matches/25 gives match_id = 25. Each query uses that same value.
    parameters = {"match_id": match_id}
    match_query = text("""
        SELECT match_id, match_date, location, user_id, job_id
        FROM matches
        WHERE match_id = :match_id
    """).columns(match_date=DateTime())
    result = db.execute(match_query, parameters)
    match = result.mappings().first()
    if match is None:
        raise HTTPException(status_code=404, detail="Match not found.")

    # Scores and teams. The frontend pairs each score with its teamId.
    plays_query = text("""
        SELECT play_id AS playId, team_id AS teamId, match_id AS matchId, score
        FROM plays
        WHERE match_id = :match_id
        ORDER BY play_id
    """)
    result = db.execute(plays_query, parameters)
    # mappings() gives each row column names. dict(row) makes a normal Python dictionary.
    plays = []
    for row in result.mappings():
        plays.append(dict(row))

    teams_query = text("""
        SELECT team_id AS teamId, team_name AS teamName, primary_color AS primaryColor
        FROM teams
        WHERE team_id IN (SELECT team_id FROM plays WHERE match_id = :match_id)
        ORDER BY team_id
    """)
    result = db.execute(teams_query, parameters)
    teams = []
    for row in result.mappings():
        teams.append(dict(row))

    # Each occurrence connects a player to an event. A foul can have two players.
    occurrences_query = text("""
        SELECT o.occurrence_id AS occurId, o.event_id AS eventId,
               o.play_id AS playId, o.player_id AS playerId,
               o.start_time AS startTime, o.end_time AS endTime,
               o.detected_track_id AS detectedPlayerTrackId,
               o.detected_jersey_no AS detectedJerseyNo,
               o.detected_player_name AS detectedPlayerName,
               o.detected_team_name AS teamName,
               o.team_confidence AS teamConfidence,
               o.jersey_confidence AS jerseyConfidence,
               o.name_confidence AS nameConfidence, o.role
        FROM occurrences AS o
        JOIN events AS e ON e.event_id = o.event_id
        WHERE e.match_id = :match_id
        ORDER BY o.occurrence_id
    """)
    result = db.execute(occurrences_query, parameters)
    occurrences = []
    first_player = {}
    fouler = {}
    match_shirts = {}
    for occurrence in result.mappings():
        row = dict(occurrence)
        occurrences.append(row)

        # A foul can list the victim before the fouler.
        event_id = row["eventId"]
        if event_id not in first_player:
            first_player[event_id] = row
        if row["role"] == "fouler" and event_id not in fouler:
            fouler[event_id] = row

        # Use a match-day number only when all recorded numbers agree.
        player_id = row["playerId"]
        number = row["detectedJerseyNo"]
        if player_id is None or number is None:
            continue
        if player_id not in match_shirts:
            match_shirts[player_id] = number
        elif match_shirts[player_id] != number:
            match_shirts[player_id] = None

    players_query = text("""
        SELECT player_id AS playerId, name, jersey_no AS jerseyNo, team_id AS teamId
        FROM players
        WHERE player_id IN (
            SELECT o.player_id
            FROM occurrences AS o
            JOIN events AS e ON e.event_id = o.event_id
            WHERE e.match_id = :match_id
        )
        ORDER BY player_id
    """)
    result = db.execute(players_query, parameters)
    players = []
    for row in result.mappings():
        player = dict(row)
        number = match_shirts.get(player["playerId"])
        if number is not None:
            player["jerseyNo"] = number
        players.append(player)

    show_event_reels = separate_reels_enabled()
    event_reels = {}
    if show_event_reels:
        event_reels = _event_reel_urls(match["job_id"])

    # Add one item to the screen for each event, even if its player is unknown.
    events_query = text("""
        SELECT event_id, event_type, description, video_path,
               time_seconds, clip_start_seconds, clip_end_seconds
        FROM events
        WHERE match_id = :match_id
        ORDER BY event_id
    """)
    result = db.execute(events_query, parameters)
    events = []
    for event in result.mappings():
        event_id = event["event_id"]
        event_type = event["event_type"]
        actor = first_player.get(event_id, {})
        if event_type == "foul":
            actor = fouler.get(event_id, actor)
            if actor.get("role") == "fouled":
                actor = {}  # The victim must never appear as the fouler.

        events.append({
            "eventId": event_id,
            "eventType": event_type,
            "eventName": event_type.replace("_", " ").title(),
            "description": event["description"],
            "clipFileLocation": event["video_path"],
            "typeReelUrl": event_reels.get(event_type),
            "timeSec": event["time_seconds"],
            "clipStartSec": event["clip_start_seconds"],
            "clipEndSec": event["clip_end_seconds"],
            "teamName": actor.get("teamName"),
            "jerseyNumber": actor.get("detectedJerseyNo"),
            "playerName": actor.get("detectedPlayerName"),
        })

    reel = _reel(match["job_id"])
    reel_url = None
    if reel:
        reel_url = reel["url"]

    return {
        "match": {
            "matchId": match["match_id"],
            "matchDate": match["match_date"],
            "location": match["location"],
            "userId": match["user_id"],
        },
        "reelUrl": reel_url,
        "separateGoalFoulReels": show_event_reels,
        "teams": teams,
        "play": plays,
        "events": events,
        "occurBy": occurrences,
        "players": players,
    }


# Written summaries use the same details as the match screen.
@router.get("/api/matches/{match_id}/written-summary")
def read_match_summary(match_id: int, team: str | None = None):
    flags = load_features(log=False)
    if not flags["save_written_summary"]:
        return {"summary": None}
    team = written_summary.selected_team(team, flags)
    with SessionLocal() as db:
        saved = written_summary.find_saved_summary(db, team, match_id=match_id)
        if not saved:
            return {"summary": None}
        return {"summary": saved.summary_text}


@router.post("/api/matches/{match_id}/written-summary")
def write_match_summary(match_id: int, team: str | None = None):
    # Release the database connection before waiting for local text generation.
    with SessionLocal() as db:
        saved_match = get_match_summary(match_id, db)

    flags = load_features(log=False)
    team = written_summary.selected_team(team, flags, [saved_match])
    if team:
        saved_match = written_summary.for_team(saved_match, team)

    paragraph = written_summary.generate_summary(saved_match)
    if flags["save_written_summary"]:
        with SessionLocal.begin() as db:
            written_summary.save_summary(db, paragraph, team, match_id=match_id)
    return {"match_id": match_id, "model": written_summary.MODEL, "summary": paragraph}


# Saved video files
def _event_reel_urls(job_id: str | None) -> dict:
    """Only advertise files that were successfully created for this upload."""
    urls = {}
    if not job_id or not _SAFE_JOB_ID.fullmatch(job_id):
        return urls
    for event_type, filename in EVENT_REEL_FILES.items():
        if (CLIP_DIR / job_id / filename).is_file():
            urls[event_type] = f"/api/processing/clips/{job_id}/{filename}"
    return urls


def _reel(job_id: str | None) -> dict | None:
    """The joined highlight reel of a job, if one was written and not yet expired."""
    if not job_id or not _SAFE_JOB_ID.fullmatch(job_id):
        return None
    path = CLIP_DIR / job_id / REEL_FILE_NAME
    if not path.is_file():
        return None
    return {
        "url": f"/api/processing/clips/{job_id}/{REEL_FILE_NAME}",
        "size_bytes": path.stat().st_size,
    }


# Background jobs and match storage
def _get_tracker():
    """Per-task tracking state backed by the process-wide person model."""
    from trackers import Tracker

    path = PROJECT_ROOT / "models" / "best.pt"
    return Tracker(str(path), model=model_cache.yolo(path), image_size=640)


def _set_job(job_id: str, **changes) -> None:
    with _jobs_lock:
        _jobs[job_id].update(changes)
        snapshot = dict(_jobs[job_id])
    if snapshot.get('batch_id'):
        from .batches import update_from_job
        update_from_job(snapshot)


def _job_snapshot(job_id: str) -> dict[str, Any] | None:
    with _jobs_lock:
        job = _jobs.get(job_id)
        if not job:
            return None
        return dict(job)


def sweep_media() -> None:
    """Delete stale uploaded source videos (backend.cleanup).

    Highlights are never deleted: clips, reels and player images under
    backend/static stay so old matches can still show them.
    """
    with _jobs_lock:
        active_paths = []
        for job in _jobs.values():
            if job.get("status") not in ("completed", "failed"):
                active_paths.append(job.get("video_path"))
    try:
        report = cleanup.sweep(UPLOAD_DIR, active_uploads=active_paths)
    except OSError as exc:
        print(f"Upload clean-up failed: {exc}")
        return
    if report.deleted_uploads:
        print(f"Upload clean-up: {report.describe()}")


def _release_job_files(job_id: str) -> None:
    """A finished job no longer needs its uploaded source video."""
    job = _job_snapshot(job_id)
    if job is not None:
        cleanup.delete_upload(job.get("video_path"), UPLOAD_DIR)
    sweep_media()


def _create_job(video_path: Path, user_id: int | None) -> str:
    job_id = str(uuid4())
    with _jobs_lock:
        _jobs[job_id] = {
            "job_id": job_id,
            "status": "uploaded",
            "stage": "Video uploaded",
            "progress_percent": 10,
            "video_path": str(video_path),
            "user_id": user_id,
            "team_a_name": None,
            "team_a_color": None,
            "team_b_name": None,
            "team_b_color": None,
            "team_candidates": None,
            "result": None,
            "error": None,
        }
    return job_id


def _rgb_hex(rgb: list[int] | tuple[int, int, int]) -> str:
    return "#{:02X}{:02X}{:02X}".format(*[int(value) for value in rgb])


def _detect_team_candidates(job_id: str) -> None:
    job = _job_snapshot(job_id)
    if job is None:
        return
    started = perf_counter()
    try:
        _set_job(
            job_id,
            status="detecting_teams",
            stage="Finding representative players",
            progress_percent=11,
        )

        capture = cv2.VideoCapture(job["video_path"])
        if not capture.isOpened():
            raise RuntimeError("The uploaded video could not be opened.")
        try:
            fps = float(capture.get(cv2.CAP_PROP_FPS)) or 25.0
            frame_count = int(capture.get(cv2.CAP_PROP_FRAME_COUNT))
            frame_height = int(capture.get(cv2.CAP_PROP_FRAME_HEIGHT)) or 480

            # Scan the whole video, not just the first 45 seconds, and take more
            # frames from longer clips. The old fixed 12 frames over the opening
            # 45s is how the two-team model could end up resting on a couple of
            # players.
            duration = frame_count / max(fps, 1.0)
            sample_frames = int(
                min(CALIBRATION_MAX_FRAMES, max(CALIBRATION_MIN_FRAMES, duration / 2.0))
            )
            last_frame = max(frame_count - 1, 0)
            positions = (
                np.linspace(0, last_frame, num=sample_frames, dtype=int)
                if last_frame
                else np.asarray([0])
            )

            frames = []
            for position in positions:
                capture.set(cv2.CAP_PROP_POS_FRAMES, int(position))
                ok, frame = capture.read()
                if ok:
                    frames.append(frame)
        finally:
            capture.release()
        if not frames:
            raise RuntimeError("No readable frames were found in the uploaded video.")

        tracker = _get_tracker()
        detections = tracker.detect_outfield_players(frames)
        # Do not admit crops so small the kit colour is mostly noise, but scale the
        # floor to the source resolution so 720p and 1080p are not held to a 480p
        # threshold.
        min_crop_height = max(28, int(frame_height * 0.06))
        samples: list[TeamSample] = []
        for frame, boxes in zip(frames, detections):
            for bbox in boxes:
                crop = safe_player_crop(
                    frame, bbox, min_height=min_crop_height, min_width=12
                )
                if crop is None:
                    continue
                color = kit_color_bgr(frame, bbox, for_confirmation=True)
                if color is None:
                    continue
                samples.append(
                    TeamSample(
                        color=color,
                        crop=crop,
                        frame=frame,
                        bbox=bbox,
                        sharpness=crop_sharpness(crop),
                    )
                )

        centers_rgb, ranked = rank_team_samples(
            samples,
            min_samples=CALIBRATION_MIN_SAMPLES,
            min_per_cluster=CALIBRATION_MIN_PER_CLUSTER,
            min_separation=CALIBRATION_MIN_SEPARATION,
            per_team=TEAM_SAMPLE_IMAGES_PER_TEAM,
        )
        candidates = []
        for index, choices in enumerate(ranked, start=1):
            # A zoomed-out view with the player outlined, at a fixed readable size.
            # Writing the raw box produced 28x46 px files the app then blew up ~25x.
            # Alternatives let the user step to another player of the same kit
            # when the first image shows the other team (sample_images).
            urls = []
            for choice_index, choice in enumerate(choices):
                suffix = "" if choice_index == 0 else f"-{choice_index}"
                image_path = TEAM_SAMPLE_DIR / f"{job_id}-team-{index}{suffix}.jpg"
                if not cv2.imwrite(str(image_path), render_team_sample(choice), [cv2.IMWRITE_JPEG_QUALITY, 90]):
                    raise RuntimeError("A representative player image could not be saved.")
                urls.append(f"/static/team_samples/{image_path.name}")
            candidates.append(
                {
                    "cluster_id": index,
                    "label": f"Detected team {index}",
                    "sample_image": urls[0],
                    "sample_images": urls,
                }
            )
        _set_job(
            job_id,
            status="awaiting_team_confirmation",
            stage="Name the detected teams",
            progress_percent=13,
            team_candidates=candidates,
            detected_team_colors=centers_rgb,
            team_sampling_seconds=round(perf_counter() - started, 3),
        )
    except Exception as exc:
        _set_job(
            job_id,
            status="failed",
            stage="Team detection failed",
            progress_percent=0,
            error=str(exc),
        )
        _release_job_files(job_id)


def _get_or_create_team(db: Session, name: str, color: str) -> Team:
    """The team row for a name the user typed at the confirmation step.

    Resolution lives in backend.roster so the seeder matches teams the same
    way. Without that, "Real Madrid" and "real madrid cf" become two rows and
    the seeded squad attaches to only one of them, so _roster_player below
    finds nothing and every scorer comes back as a bare number.
    """
    return resolve_team(db, name, color)


def _roster_player(db: Session, team: Team | None, jersey_number, create_slot: bool = True) -> Player | None:
    """Roster row for a (team, shirt number), creating an unnamed slot if needed.

    The roster is the authority on names, never OCR. A slot with no name is
    inserted so a real line-up can fill it in later, keyed on the
    (team_id, jersey_no) unique constraint.
    """
    if jersey_number is None or team is None:
        return None
    number = int(jersey_number)
    player = get_roster_player(db, team.team_id, number)
    if player is None and create_slot:
        db.execute(text("INSERT INTO players (team_id, jersey_no) VALUES (:team_id, :number)"),
                   {"team_id": team.team_id, "number": number})
        player = get_roster_player(db, team.team_id, number)
    return player


def _clean_team_name(raw_team_name) -> str | None:
    # "unknown_team" is an internal token. Store NULL instead so the app can
    # degrade gracefully rather than printing it as a team name.
    if raw_team_name and str(raw_team_name) != "unknown_team":
        return str(raw_team_name)
    return None


def _persist_match(
    job: dict[str, Any],
    events: list[dict],
    fps: float,
    final_score: dict[int, int] | None = None,
) -> int:
    from main import describe_event

    with SessionLocal() as db:
        user_id = job.get("user_id")
        if user_id is not None:
            user_id = db.execute(text("SELECT user_id FROM users WHERE user_id = :id"),
                                 {"id": user_id}).scalar()

        # Save the match once, then give each team a play_id for its score.
        team_a = _get_or_create_team(db, job["team_a_name"], job["team_a_color"])
        team_b = _get_or_create_team(db, job["team_b_name"], job["team_b_color"])
        match_id = insert_id(db, """
            INSERT INTO matches (match_date, location, user_id, job_id, source_video, status)
            OUTPUT INSERTED.match_id
            VALUES (:date, 'Uploaded video', :user_id, :job_id, :video, 'completed')
        """, {"date": datetime.now(timezone.utc).replace(tzinfo=None), "user_id": user_id,
               "job_id": job["job_id"], "video": job["video_path"]})
        teams_by_name = {team_a.team_name: team_a, team_b.team_name: team_b}
        play_ids = {}
        for team in teams_by_name.values():
            play_ids[team.team_name] = insert_id(db, """
                INSERT INTO plays (team_id, match_id, score)
                OUTPUT INSERTED.play_id
                VALUES (:team_id, :match_id, 0)
            """, {"team_id": team.team_id, "match_id": match_id})

        scores = dict.fromkeys(play_ids, 0)
        fixture = job.get("match_lineup")
        fixture_players = {}
        if fixture:
            for name, team in teams_by_name.items():
                fixture_players[name] = match_lineups.roster_players(db, team.team_id)

        # Save each detected event and its participants in the same transaction.
        for detected in events:
            event_type = str(detected.get("event", "event")).lower()
            scorer = detected.get("scorer") or {}
            # Every participant of the event: passer and receiver, shooter and
            # keeper, booked player and referee. The primary actor comes first
            # and is the one the old single-occurrence readers see.
            actors = [dict(actor) for actor in (detected.get("actors") or [])]
            if not actors and scorer:
                actors = [dict(scorer)]
            if actors and scorer and actors[0].get("track_id") != scorer.get("track_id"):
                actors.sort(key=lambda actor: 0 if actor.get("track_id") == scorer.get("track_id") else 1)

            frame_number = int(detected.get("frame", 0))
            time_seconds = frame_number / max(fps, 1.0)
            end_frame = int(detected.get("end_frame", frame_number))
            end_seconds = max(time_seconds, end_frame / max(fps, 1.0))

            # Resolve every actor against the roster before writing anything, so
            # the description can carry the roster names.
            resolved: list[tuple[dict, Player | None, Team | None, str | None]] = []
            for actor in actors:
                team_name = _clean_team_name(actor.get("team_name"))
                team = teams_by_name.get(team_name) if team_name else None
                if fixture:
                    player = match_lineups.saved_player(actor, team, fixture, fixture_players.get(team_name))
                    if actor.get("unconfirmed"):
                        actor["player_name"] = None
                    resolved.append((actor, player, team, team_name))
                    continue
                player = _roster_player(db, team, actor.get("jersey_number"))
                from track_events.attribution import roster_name_agrees
                if player is not None and not roster_name_agrees(actor.get('player_name'), player.name):
                    # A team/number mismatch must not silently rename a recognised player.
                    actor['jersey_number'] = None
                    actor['unconfirmed'] = True
                    player = None
                if actor.get("unconfirmed"):
                    # Goal scorer evidence too thin to name (goal_scorer.fuse_scorer):
                    # keep the number, attach no roster player or name.
                    player = None
                historical = (
                    actor.get("identity_source") == "historical_commentary"
                    and actor.get("historical_source")
                    and actor.get("jersey_number") is None
                )
                if player is not None:
                    actor["player_name"] = player.name
                elif historical:
                    actor["player_name"] = actor.get("player_name")
                else:
                    actor["player_name"] = None
                resolved.append((actor, player, team, team_name))

            event_team_name = _clean_team_name(detected.get("team_name"))
            if not event_team_name and resolved:
                event_team_name = resolved[0][3]
            event_play_id = play_ids.get(event_team_name)

            if event_type == "goal":
                primary_name = resolved[0][0].get("player_name") if resolved else None
                description = format_goal_event(
                    {**detected, "scorer": {**scorer, "player_name": primary_name}}
                )
            elif actors:
                description = describe_event({**detected, "actors": [row[0] for row in resolved]})
            else:
                description = detected.get("description") or f"{event_type.upper()} detected"

            event_id = insert_id(db, """
                INSERT INTO events (match_id, event_type, description, video_path,
                                    time_seconds, clip_start_seconds, clip_end_seconds)
                OUTPUT INSERTED.event_id
                VALUES (:match_id, :event_type, :description, :video_path,
                        :time_seconds, :clip_start, :clip_end)
            """, {"match_id": match_id, "event_type": event_type,
                   "description": description[:500],
                   "video_path": detected.get("clip_url") or detected.get("clip_path"),
                   "time_seconds": time_seconds, "clip_start": detected.get("clip_start_seconds"),
                   "clip_end": detected.get("clip_end_seconds")})

            # Even without an identified participant the event has one occurrence.
            if not resolved:
                resolved.append(({}, None, None, event_team_name))
            for actor, player, _, team_name in resolved:
                occurrence_query = text("""
                    INSERT INTO occurrences (
                        event_id, play_id, player_id, start_time, end_time, detected_track_id,
                        detected_jersey_no, detected_player_name, detected_team_name,
                        team_confidence, jersey_confidence, name_confidence, role
                    ) VALUES (
                        :event_id, :play_id, :player_id, :start_time, :end_time, :track_id,
                        :jersey_no, :player_name, :team_name, :team_confidence,
                        :jersey_confidence, :name_confidence, :role
                    )
                """)
                occurrence = {
                    "event_id": event_id,
                    "play_id": play_ids.get(team_name) if team_name else event_play_id,
                    "player_id": player.player_id if player else None,
                    "start_time": time_seconds,
                    "end_time": end_seconds,
                    "track_id": actor.get("track_id"),
                    "jersey_no": actor.get("jersey_number"),
                    "player_name": actor.get("player_name"),
                    "team_name": team_name,
                    "team_confidence": actor.get("team_confidence"),
                    "jersey_confidence": actor.get("jersey_confidence"),
                    "name_confidence": actor.get("name_confidence"),
                    "role": actor.get("role"),
                }
                db.execute(occurrence_query, occurrence)

            if event_type == "goal" and event_play_id is not None and final_score is None:
                scores[event_team_name] += 1

        if final_score is not None:
            scores[team_a.team_name] = int(final_score.get(1, 0))
            scores[team_b.team_name] = int(final_score.get(2, 0))
        for name, score in scores.items():
            db.execute(text("UPDATE plays SET score = :score WHERE play_id = :id"),
                       {"score": score, "id": play_ids[name]})

        db.commit()
        return match_id


def _team_codes(name: str) -> str:
    """Scoreboard codes for a typed team name, from teams.short_code and
    three-letter aliases. Empty when the team or the database is unavailable -
    the pipeline then falls back to data/rosters and to spelling."""
    try:
        with SessionLocal() as db:
            team = find_team(db, name)
            if team is None:
                return ""
            codes = {team.short_code.upper()} if team.short_code else set()
            aliases = db.execute(text("SELECT alias FROM team_aliases WHERE team_id = :team_id"),
                                 {"team_id": team.team_id}).scalars()
            codes.update(alias.upper() for alias in aliases if len(alias) == 3 and alias.isalpha())
            return ",".join(sorted(codes))
    except Exception:
        return ""


def _db_squad(name: str) -> list[dict]:
    """The team's players from the database ([] when unknown or unreachable).

    The pipeline names players from this: commentary mentions, shirt numbers,
    and the number-one keeper for saves (players.position = 'GK').
    """
    try:
        with SessionLocal() as db:
            team = find_team(db, name)
            if team is None:
                return []
            squad = db.execute(text("""
                SELECT jersey_no, name, position FROM players
                WHERE team_id = :team_id AND jersey_no IS NOT NULL AND name IS NOT NULL
            """), {"team_id": team.team_id}).mappings()
            return [dict(player) for player in squad if player["name"]]
    except Exception:
        return []


def _process_job(job_id: str) -> None:
    job = _job_snapshot(job_id)
    if job is None:
        return
    try:
        _set_job(job_id, status="processing", stage="Detecting match events", progress_percent=15)
        capture = cv2.VideoCapture(job["video_path"])
        fps = float(capture.get(cv2.CAP_PROP_FPS)) or 25.0
        capture.release()

        from main import DEFAULT_BALL_MODEL, process_video
        from pipeline_config import PipelineConfig

        config = PipelineConfig.short_clip(debug_ocr=False)
        tracking_path = PROJECT_ROOT / "models" / "best.pt"
        ball_path = Path(DEFAULT_BALL_MODEL)
        ocr_engine = model_cache.paddle_ocr()

        def report_progress(frame_index: int, total_frames: int) -> None:
            # The frame loop used to run start to finish with no progress channel
            # at all, so the bar sat at 15% for the whole job.
            if total_frames > 0:
                fraction = min(1.0, max(0.0, frame_index / float(total_frames)))
            else:
                fraction = 0.0
            _set_job(
                job_id,
                stage=f"Analysing frame {frame_index} of {total_frames or '?'}",
                progress_percent=int(
                    PROGRESS_ANALYSIS_START
                    + fraction * (PROGRESS_ANALYSIS_END - PROGRESS_ANALYSIS_START)
                ),
            )

        clip_dir = CLIP_DIR / job_id
        fixture = match_lineups.for_video(job["video_path"], job.get("fixture_id"),
                                          job["team_a_name"], job["team_b_name"])
        job["match_lineup"] = fixture
        teams = {1: job["team_a_name"], 2: job["team_b_name"]}
        squads = {key: match_lineups.squad(fixture, name) if fixture else _db_squad(name)
                  for key, name in teams.items()}
        arguments = SimpleNamespace(
            video=job["video_path"],
            output=str(OUTPUT_DIR / f"{job_id}.mp4"),
            tracking_model=str(tracking_path),
            person_model=model_cache.yolo(tracking_path),
            ball_model_instance=model_cache.yolo(ball_path) if ball_path.is_file() else None,
            ocr_engine=ocr_engine,
            pipeline_config=config,
            spotting_bundle=model_cache.spotting(),
            reid_embedder=model_cache.reid(),
            whisper_model_instance=model_cache.whisper(),
            squads=squads,
            match_lineup=bool(fixture),
            confirmed_team_centers=True,
            return_pipeline_result=True,
            team_a_name=job["team_a_name"],
            team_a_color=job["team_a_color"],
            team_b_name=job["team_b_name"],
            team_b_color=job["team_b_color"],
            team_a_code=_team_codes(job["team_a_name"]),
            team_b_code=_team_codes(job["team_b_name"]),
            ocr_debug_dir=None,
            player_image_dir=str(PLAYER_IMAGE_DIR / job_id),
            player_image_url_prefix=f"/static/player_images/{job_id}",
            clip_dir=str(clip_dir),
            clip_url_prefix=f"/api/processing/clips/{job_id}",
            # Disable the pitch-keypoint/field-calibration pipeline for web jobs.
            # It runs an extra YOLO pass every few frames and the current model's
            # homographies are rejected, so it adds substantial latency without
            # contributing usable event evidence. Player and ball tracking remain on.
            pitch_model=None,
            # Yellow/red cards follow features.yaml (detect_cards).
            detect_cards=config.detect_cards,
            no_ocr=ocr_engine is None,
            no_scoreboard=ocr_engine is None,
            no_scorer_captions=False,
            # The full annotated render is off: it produced a 327 MB MJPG AVI that
            # Android cannot decode, and cost a copy and an encode every frame.
            write_annotated_video=False,
            no_display=True,
        )
        pipeline_result = process_video(arguments, progress_cb=report_progress)
        events = pipeline_result["events"]
        score_by_team_id = pipeline_result["score_by_team_id"]
        _set_job(job_id, stage="Saving match summary", progress_percent=PROGRESS_PERSIST)
        persistence_started = perf_counter()
        match_id = _persist_match(job, events, fps, score_by_team_id)
        pipeline_metrics = pipeline_result.setdefault("metrics", {})
        phases = pipeline_metrics.setdefault("phases_seconds", {})
        phases["team_sampling"] = float(job.get("team_sampling_seconds", 0.0))
        phases["persistence"] = round(perf_counter() - persistence_started, 3)

        # Keyed by team id, not by the typed name. Matching on the name string
        # meant any event without a confident team silently left the sheet 0-0.
        team_names = {1: job["team_a_name"], 2: job["team_b_name"]}
        player_results = []
        for event in events:
            if str(event.get("event", "")).lower() != "goal":
                continue
            scorer = event.get("scorer") or {}
            team_id = int(scorer.get("team_id") or 0)
            assister = next((a for a in event.get("actors") or [] if a.get("role") == "assister"), None)
            player_results.append(
                {
                    "team_name": team_names.get(team_id),
                    "jersey_number": scorer.get("jersey_number"),
                    "player_name": scorer.get("player_name"),
                    "player_image": scorer.get("player_image"),
                    "name_source": scorer.get("identity_source"),
                    "assister": (
                        {
                            "jersey_number": assister.get("jersey_number"),
                            "player_name": assister.get("player_name"),
                            "name_source": assister.get("identity_source"),
                        }
                        if assister
                        else None
                    ),
                    "time_seconds": int(event.get("frame", 0)) / max(fps, 1.0),
                    "clip_url": event.get("clip_url"),
                }
            )
        from track_events import summarise_passes

        event_counts: dict[str, int] = {}
        # Shots on target per team. Stored in the events table like every
        # other event; the app's summary page does not list them.
        shots_on_target: dict[str, int] = {}
        for event in events:
            key = str(event.get("event", "event")).lower()
            event_counts[key] = event_counts.get(key, 0) + 1
            if key == "shot" and (event.get("details") or {}).get("on_target", True):
                team = _clean_team_name(event.get("team_name")) or "unknown team"
                shots_on_target[team] = shots_on_target.get(team, 0) + 1
        result = {
            "db_response": {"success": True, "matchId": match_id},
            "match_id": match_id,
            "events": events,
            "event_counts": event_counts,
            "shots_on_target": shots_on_target,
            "pass_summary": summarise_passes(events),
            "score_sheet": [
                {"team_name": team_names[team_id], "score": score}
                for team_id, score in score_by_team_id.items()
            ],
            "players": player_results,
            # One entry per merged clip; a goal and the shot before it share one.
            "clips": clips_from_events(events),
            "reel": _reel(job_id),
            "pipeline_metrics": pipeline_metrics,
            # The features.yaml switches this analysis ran with.
            "features": pipeline_result.get("features", {}),
        }
        if fixture:
            result["lineup"] = {key: fixture[key] for key in ("id", "label", "source")}
        _set_job(
            job_id,
            status="completed",
            stage="Analysis complete",
            progress_percent=100,
            result=result,
        )
    except Exception as exc:
        _set_job(
            job_id,
            status="failed",
            stage="Processing failed",
            progress_percent=0,
            error=str(exc),
        )
    finally:
        _release_job_files(job_id)
