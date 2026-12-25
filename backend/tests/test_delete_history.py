"""Exercise saved history, written summaries and deletion with a temporary database."""

import json
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.orm import DeclarativeBase, sessionmaker
from sqlalchemy.pool import StaticPool


class Base(DeclarativeBase):
    pass


# Avoid importing the real SQL Server connection during tests.
engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
Session = sessionmaker(bind=engine)


def get_db():
    with Session() as db:
        yield db


database = types.ModuleType("backend.database")
database.Base, database.engine = Base, engine
database.SessionLocal, database.get_db = Session, get_db
sys.modules.setdefault("backend.database", database)

from backend import models
from backend.routers import batches, history, processing


class DeleteHistoryTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.flags = {"delete_match": True, "save_written_summary": True, "summary_team_filter": True}
        for change in (
            patch.object(batches, "ROOT", self.root),
            patch.object(batches, "STATES", {}),
            patch.object(processing, "_jobs", {}),
            patch.object(processing, "SessionLocal", Session),
            patch.object(processing, "load_features", return_value=self.flags),
            patch.object(batches, "load_features", return_value=self.flags),
            patch.object(history, "load_features", return_value=self.flags),
        ):
            change.start()
            self.addCleanup(change.stop)
        models.Base.metadata.drop_all(engine)
        models.Base.metadata.create_all(engine)
        with Session.begin() as db:
            db.execute(text("PRAGMA foreign_keys = ON"))
            db.add(models.Team(team_id=1, team_name="France"))
            db.flush()
            db.add(models.Player(player_id=1, name="Player", team_id=1, jersey_no=7))
            for mid in (25, 26, 27):
                db.add(models.Match(match_id=mid, job_id=f"job-{mid}", status="completed"))
                processing._jobs[f"job-{mid}"] = {"status": "completed"}
                db.flush()
                db.add(models.Play(match_id=mid, play_id=mid, team_id=1, score=1))
                db.add(models.Event(match_id=mid, event_id=mid, event_type="goal"))
                db.flush()
                db.add(models.Occurrence(event_id=mid, play_id=mid, player_id=1))
        app = FastAPI()
        app.include_router(history.router)
        app.include_router(processing.router)
        app.include_router(batches.router)
        app.dependency_overrides[history.get_db] = get_db
        app.dependency_overrides[processing.get_db] = get_db
        self.client = TestClient(app, raise_server_exceptions=False)
        self.addCleanup(self.client.close)

    def make_batch(self):
        self.batch = str(uuid4())
        self.url = "/api/batches/" + self.batch
        self.folder = self.root / self.batch
        self.state = {
            "batch_id": self.batch, "status": "completed", "created_at": "2026-01-01T10:00:00",
            "chunks": [{"index": mid, "job_id": f"job-{mid}", "status": "completed", "result": {"match_id": mid}}
                       for mid in (25, 26)],
        }
        batches._save(self.state)

    def check_remaining(self, expected):
        with Session() as db:
            for column in (models.Match.match_id, models.Play.match_id,
                           models.Event.match_id, models.Occurrence.event_id):
                self.assertEqual([row[0] for row in db.query(column).order_by(column)], expected)
            self.assertEqual(db.query(models.Player).count(), 1)
            self.assertEqual(db.query(models.Team).count(), 1)

    def test_generate_read_regenerate_and_delete_each_kind_of_card(self):
        self.make_batch()
        for card, generator in [("/api/matches/27", "generate_summary"),
                                (self.url, "generate_batch_summary")]:
            url = card + "/written-summary"
            with patch.object(processing.written_summary, generator,
                              side_effect=["First.", "France.", "New – Mbappé."]) as generate:
                self.assertIsNone(self.client.get(url).json()["summary"])
                self.assertEqual(self.client.post(url).json()["summary"], "First.")
                with Session() as db:
                    first_id = db.query(models.MatchSummary).one().summary_id
                self.assertEqual(self.client.post(url + "?team=Unknown").status_code, 400)
                self.assertEqual(self.client.post(url + "?team=france").status_code, 200)
                self.assertEqual(self.client.post(url).json()["summary"], "New – Mbappé.")
                self.assertEqual(self.client.get(url).json()["summary"], "New – Mbappé.")
                self.assertEqual(self.client.get(url + "?team=France").json()["summary"], "France.")
                self.assertEqual(generate.call_count, 3)
                with Session() as db:
                    saved = db.get(models.MatchSummary, first_id)
                    self.assertEqual(saved.summary_text, "New – Mbappé.")
                    self.assertEqual(saved.match_id, 27 if card != self.url else None)
                    self.assertEqual(saved.batch_id, self.batch if card == self.url else None)
                    self.assertEqual(db.query(models.MatchSummary).count(), 2)

            self.assertEqual(self.client.delete(card).status_code, 204)
            with Session() as db:
                self.assertEqual(db.query(models.MatchSummary).count(), 0)

    def test_failure_and_disabled_saving_keep_existing_summary(self):
        self.make_batch()
        for card, generator in [("/api/matches/27", "generate_summary"),
                                (self.url, "generate_batch_summary")]:
            url = card + "/written-summary"
            with patch.object(processing.written_summary, generator,
                              side_effect=["Original.", "", "Temporary."]):
                self.assertEqual(self.client.post(url).status_code, 200)
                self.assertEqual(self.client.post(url).status_code, 502)
                self.flags["save_written_summary"] = False
                self.assertIsNone(self.client.get(url).json()["summary"])
                self.assertEqual(self.client.post(url).json()["summary"], "Temporary.")
                self.flags["save_written_summary"] = True
                self.assertEqual(self.client.get(url).json()["summary"], "Original.")

    def test_database_error_does_not_erase_the_saved_text(self):
        url = "/api/matches/27/written-summary"
        with patch.object(processing.written_summary, "generate_summary",
                          side_effect=["Original.", "Replacement."]):
            self.assertEqual(self.client.post(url).status_code, 200)
            with patch.object(engine.dialect, "do_commit", side_effect=RuntimeError("test failure")):
                self.assertEqual(self.client.post(url).status_code, 500)
            self.assertEqual(self.client.get(url).json()["summary"], "Original.")

    def test_only_the_selected_card_is_deleted(self):
        url = "/api/matches/25"
        self.assertEqual(self.client.delete(url, headers={"Origin": "http://127.0.0.1:5173"}).status_code, 204)
        self.check_remaining([26, 27])
        self.assertEqual(self.client.get(url).status_code, 404)
        self.assertEqual(self.client.delete(url).status_code, 404)
        self.assertEqual(set(processing._jobs), {"job-26", "job-27"})

    def test_disabled_and_unrelated_browser_origins_are_rejected(self):
        self.make_batch()
        for url in (self.url, "/api/matches/27"):
            self.flags["delete_match"] = False
            self.assertEqual(self.client.delete(url).status_code, 403)
            self.flags["delete_match"] = True
            self.assertEqual(self.client.delete(url, headers={"Origin": "https://example.org"}).status_code, 403)
        self.check_remaining([25, 26, 27])

    def test_cannot_delete_an_active_batch_or_an_individual_chunk(self):
        self.make_batch()
        self.assertEqual(self.client.delete("/api/matches/25").status_code, 409)
        self.state["status"] = "processing"
        self.assertEqual(self.client.delete(self.url).status_code, 409)
        processing._jobs["job-27"]["status"] = "processing"
        self.assertEqual(self.client.delete("/api/matches/27").status_code, 409)
        self.check_remaining([25, 26, 27])

    def test_batch_delete_survives_restart_and_preserves_media(self):
        self.make_batch()
        video = self.folder / "main-highlight.mp4"
        video.write_bytes(b"saved reel")
        self.state["chunks"].append({"excluded": True, "status": "failed", "job_id": "failed"})
        batches._save(self.state)
        self.assertEqual(self.client.delete(self.url).status_code, 204)
        self.check_remaining([27])
        self.assertNotIn(self.batch, batches.STATES)
        self.assertEqual(set(processing._jobs), {"job-27"})
        batches.restore_batches()
        self.assertEqual(self.client.get(self.url).status_code, 404)
        self.assertEqual([card["matchId"] for card in self.client.get("/api/history").json()], [27])
        self.assertEqual(video.read_bytes(), b"saved reel")

    def test_previously_hidden_copy_stays_hidden_without_deleting_its_data(self):
        self.make_batch()
        (self.root / "history-duplicates.json").write_text(json.dumps({"job-27": self.batch}))
        self.assertEqual(len(self.client.get("/api/history").json()), 1)
        self.assertEqual(self.client.delete(self.url).status_code, 204)
        batches.restore_batches()
        self.assertEqual(self.client.get("/api/history").json(), [])
        self.check_remaining([27])

    def test_wrong_job_in_second_clip_rolls_back_the_first(self):
        self.make_batch()
        self.state["chunks"][1]["result"]["match_id"] = 27
        self.assertEqual(self.client.delete(self.url).status_code, 409)
        self.check_remaining([25, 26, 27])
        self.assertTrue((self.folder / "state.json").exists())

    def test_commit_failure_restores_the_batch_and_all_results(self):
        self.make_batch()
        with patch.object(engine.dialect, "do_commit", side_effect=RuntimeError("test failure")):
            self.assertEqual(self.client.delete(self.url).status_code, 500)
        self.check_remaining([25, 26, 27])
        self.assertTrue((self.folder / "state.json").exists())
        self.assertIn(self.batch, batches.STATES)

    def test_interrupted_delete_recovers_if_sql_was_not_committed(self):
        self.make_batch()
        (self.folder / "state.json").rename(self.folder / "state.deleted")
        batches.STATES.clear()
        batches.restore_batches()
        self.assertTrue((self.folder / "state.json").exists())
        self.assertIn(self.batch, batches.STATES)
        self.check_remaining([25, 26, 27])

    def test_interrupted_delete_stays_deleted_after_sql_commit(self):
        self.make_batch()
        saved = (self.folder / "state.json").read_bytes()
        self.assertEqual(self.client.delete(self.url).status_code, 204)
        marker = self.folder / "state.deleted"
        marker.write_bytes(saved)
        batches.restore_batches()
        self.assertEqual(marker.read_bytes(), b"")
        self.assertNotIn(self.batch, batches.STATES)
        self.check_remaining([27])
