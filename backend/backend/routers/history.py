"""Delete one saved card. A combined card owns one SQL match per included video."""

from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import text
from sqlalchemy.orm import Session

from feature_flags import load_features
from ..database import get_db
from . import batches, processing


def check_delete_enabled(request: Request):
    flags = load_features(log=False)
    if not flags["delete_match"]:
        raise HTTPException(403, "Match deletion is disabled.")
    # The local app uses different ports for React and FastAPI.
    origin = request.headers.get("origin")
    if origin:
        host = urlsplit(origin).hostname
        if host not in {"localhost", "127.0.0.1", "::1"}:
            raise HTTPException(403, "Open Footy AI locally to delete a match.")


router = APIRouter(tags=["history"], dependencies=[Depends(check_delete_enabled)])


def delete_results(db, match_id, batch_id=None, expected_job=None):
    parameters = {"match_id": match_id}
    query = text("SELECT job_id, status FROM matches WHERE match_id = :match_id")
    result = db.execute(query, parameters)
    match = result.first()
    if match is None:
        raise HTTPException(404, "Match not found.")

    job = processing._job_snapshot(match.job_id)
    finished = match.status == "completed"
    if finished and job:
        finished = job["status"] in ("completed", "failed")
    if not finished:
        raise HTTPException(409, "Wait for this match to finish.")
    if batch_id and (not expected_job or match.job_id != expected_job):
        raise HTTPException(409, "The clip does not belong to this saved match.")

    # A clip in another card must never be deleted separately.
    for other_id, state in batches.STATES.items():
        if other_id == batch_id:
            continue
        for chunk in state["chunks"]:
            saved = chunk.get("result") or {}
            same_match = saved.get("match_id") == match_id
            same_job = match.job_id and chunk.get("job_id") == match.job_id
            if same_match or same_job:
                raise HTTPException(409, "This video belongs to a combined match.")

    # Delete the linked rows first and the match last.
    queries = [
        """DELETE FROM occurrences
           WHERE event_id IN (
               SELECT event_id FROM events WHERE match_id = :match_id
           )""",
        "DELETE FROM events WHERE match_id = :match_id",
        "DELETE FROM plays WHERE match_id = :match_id",
        "DELETE FROM matches WHERE match_id = :match_id",
    ]

    for query in queries:
        db.execute(text(query), parameters)

    return match.job_id


def forget_jobs(job_ids):
    with processing._jobs_lock:
        for job_id in job_ids:
            processing._jobs.pop(job_id, None)


def clear_card_favorites(db, card_id):
    # Only permanent History deletion removes the card from everyone's list.
    db.execute(text("DELETE FROM favorites WHERE card_id = :card_id"), {"card_id": card_id})


@router.delete("/api/matches/{match_id}", status_code=204)
def delete_match(match_id: int, db: Session = Depends(get_db)):
    with batches.LOCK:
        with db.begin():
            job_id = delete_results(db, match_id)
            clear_card_favorites(db, "match:" + str(match_id))
        forget_jobs([job_id])


@router.delete("/api/batches/{batch_id}", status_code=204)
def delete_batch(batch_id: str, db: Session = Depends(get_db)):
    with batches.LOCK:
        # 1. Read the saved card and check that all included clips finished.
        state = batches._load(batch_id)
        if state["status"] != "completed" or not batches.batch_ready(state["chunks"]):
            raise HTTPException(409, "Wait for all included clips to finish.")

        folder = batches._folder(batch_id)
        saved = folder / "state.json"
        marker = folder / "state.deleted"
        moved = False
        job_ids = []

        # 2. Delete the clips and their shared summary in one SQL transaction.
        try:
            with db.begin():
                for chunk in state["chunks"]:
                    if chunk.get("excluded"):
                        continue
                    result = chunk.get("result") or {}
                    match_id = result.get("match_id")
                    if not match_id:
                        raise HTTPException(409, "A clip is missing its saved match ID.")

                    job_id = delete_results(db, match_id, batch_id, chunk.get("job_id"))
                    job_ids.append(job_id)

                query = text("DELETE FROM match_summaries WHERE batch_id = :batch_id")
                db.execute(query, {"batch_id": batch_id})
                clear_card_favorites(db, "batch:" + batch_id)
                saved.rename(marker)
                moved = True
        except Exception:
            # SQL rolls back automatically. Restore the file if it was renamed.
            if moved:
                marker.rename(saved)
            raise

        # 3. Clear memory only after SQL commits. Keep the videos on disk.
        batches.STATES.pop(batch_id, None)
        forget_jobs(job_ids)
        try:
            # An empty marker keeps older duplicate cards hidden.
            marker.write_bytes(b"")
        except OSError:
            # Startup finishes clearing the marker after an interrupted deletion.
            pass
