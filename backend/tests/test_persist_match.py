"""Persistence of multi-participant events, against an in-memory SQLite copy.

backend.database connects to SQL Server at import time. It is replaced here
with a stand-in module that binds the same declarative models to SQLite, so the
test exercises the real _persist_match without touching the local server or
its schema.
"""

import sys
import tempfile
import types
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

from sqlalchemy import create_engine, select
from sqlalchemy.orm import DeclarativeBase, sessionmaker


class _Base(DeclarativeBase):
    pass


_engine = create_engine("sqlite://", future=True)
_fake_database = types.ModuleType("backend.database")
_fake_database.Base = _Base
_fake_database.engine = _engine
_fake_database.SessionLocal = sessionmaker(bind=_engine, autocommit=False, autoflush=False, future=True)


def _get_db():
    database = _fake_database.SessionLocal()
    try:
        yield database
    finally:
        database.close()


_fake_database.get_db = _get_db
sys.modules.setdefault("backend.database", _fake_database)

from backend import models  # noqa: E402
from backend.routers import processing  # noqa: E402


class PersistMatchTests(unittest.TestCase):
    def setUp(self):
        _Base.metadata.drop_all(_engine)
        _Base.metadata.create_all(_engine)
        with _fake_database.SessionLocal() as db:
            team = models.Team(team_name="Real Madrid", primary_color="#FFFFFF")
            db.add(team)
            db.flush()
            db.add(models.Player(team_id=team.team_id, jersey_no=7, name="Vinicius"))
            db.commit()

    @staticmethod
    def _job():
        return {
            "job_id": "11111111-2222-3333-4444-555555555555",
            "video_path": "match.mp4",
            "user_id": None,
            "team_a_name": "Real Madrid",
            "team_a_color": "#FFFFFF",
            "team_b_name": "Atletico",
            "team_b_color": "#D71920",
        }

    def test_separate_reels_are_optional_for_saved_events(self):
        job = self._job()
        events = [{"event": "goal", "frame": 100}, {"event": "foul", "frame": 500}]
        mid = processing._persist_match(job, events, 25)
        with tempfile.TemporaryDirectory() as folder, _fake_database.SessionLocal() as db:
            directory = Path(folder) / job["job_id"]
            directory.mkdir()
            (directory / "goals.mp4").write_bytes(b"goal")
            with patch.object(processing, "CLIP_DIR", Path(folder)), patch.object(processing, "separate_reels_enabled") as enabled:
                enabled.return_value = True
                summary = processing.get_match_summary(mid, db)
                self.assertTrue(summary["separateGoalFoulReels"])
                urls = {event["eventType"]: event["typeReelUrl"] for event in summary["events"]}
                self.assertEqual(urls, {"goal": f"/api/processing/clips/{job['job_id']}/goals.mp4", "foul": None})
                enabled.return_value = False
                summary = processing.get_match_summary(mid, db)
                self.assertFalse(summary["separateGoalFoulReels"])
                self.assertTrue(all(event["typeReelUrl"] is None for event in summary["events"]))
                self.assertTrue((directory / "goals.mp4").is_file())

    def test_match_day_shirt_links_the_right_player_across_seasons(self):
        from backend.match_lineups import validate_teams
        fixture = validate_teams("world-cup-2022-final", "France", "Argentina")
        job = dict(self._job(), team_a_name="France", team_b_name="Argentina", match_lineup=fixture)
        with _fake_database.SessionLocal() as db:
            france = models.Team(team_name="France")
            db.add(france)
            db.flush()
            db.add_all([models.Player(team_id=france.team_id, jersey_no=7, name="Ousmane Dembele"),
                        models.Player(team_id=france.team_id, jersey_no=11, name="Another player")])
            db.commit()
        actor = {"role": "fouler", "team_name": "France", "jersey_number": 11, "player_name": "Ousmane Dembele"}
        mid = processing._persist_match(job, [{"event": "foul", "scorer": actor, "actors": [actor]}], 25)
        with _fake_database.SessionLocal() as db:
            summary = processing.get_match_summary(mid, db)
            self.assertEqual(summary["events"][0]["jerseyNumber"], 11)
            self.assertIn("#11 Ousmane Dembele", summary["events"][0]["description"])
            self.assertEqual(summary["players"][0]["jerseyNo"], 11)
            linked = db.get(models.Player, summary["occurBy"][0]["playerId"])
            self.assertEqual((linked.name, linked.jersey_no), ("Ousmane Dembele", 7))

    def test_history_groups_existing_batches_without_exposing_partial_or_excluded_chunks(self):
        from backend.routers import batches
        states = {
            'first': {'batch_id': 'first', 'created_at': '2026-06-01T10:00:00+00:00',
                      'user_id': 1, 'status': 'completed',
                      'chunks': [{'job_id': 'one', 'result': {'match_id': 1}},
                                 {'job_id': 'two', 'result': {'match_id': 2}},
                                 {'job_id': 'unused', 'excluded': True, 'result': {'match_id': 3}}]},
            'pending': {'batch_id': 'pending', 'created_at': '2026-06-01T11:00:00+00:00',
                        'user_id': 2, 'status': 'assembling', 'chunks': [{'job_id': 'pending-job'}]},
        }
        with _fake_database.SessionLocal() as db, patch.object(batches, 'STATES', states):
            for mid, job, user in [(1, 'one', 1), (2, 'two', 1), (3, 'unused', 1),
                                   (4, 'pending-job', 2), (5, 'single', 2)]:
                db.add(models.Match(match_id=mid, user_id=user, job_id=job, match_date=datetime(2026, 6, 1, 12)))
            db.commit()
            history = processing.match_history(None, db)
            self.assertEqual([(h.get('matchId'), h.get('batchId')) for h in history], [(5, None), (None, 'first')])
            self.assertEqual(processing.match_history(1, db), [history[1]])
            self.assertEqual(processing.match_history(2, db), [history[0]])
            self.assertEqual(len(processing.get_matches(None, db)), 5)

    def test_pass_stores_both_players_and_uses_roster_names(self):
        events = [
            {
                "event": "pass",
                "frame": 50,
                "end_frame": 60,
                "team_id": 1,
                "team_name": "Real Madrid",
                "participants": [
                    {"role": "passer", "track_id": 3, "team_id": 1, "team_name": "Real Madrid"},
                    {"role": "receiver", "track_id": 8, "team_id": 1, "team_name": "Real Madrid"},
                ],
                "actors": [
                    {"role": "passer", "track_id": 3, "team_id": 1, "team_name": "Real Madrid", "jersey_number": 7, "jersey_confidence": 0.8},
                    {"role": "receiver", "track_id": 8, "team_id": 1, "team_name": "Real Madrid", "jersey_number": 10, "jersey_confidence": 0.7},
                ],
                "scorer": {"role": "passer", "track_id": 3, "team_id": 1, "team_name": "Real Madrid", "jersey_number": 7},
            },
            {
                "event": "goal",
                "frame": 200,
                "scorer": {"track_id": 3, "team_id": 1, "team_name": "Real Madrid", "jersey_number": 7},
                "clip_url": "/api/processing/clips/11111111-2222-3333-4444-555555555555/goal-01.mp4",
                "clip_start_seconds": 3.0,
                "clip_end_seconds": 20.04,
            },
        ]
        match_id = processing._persist_match(self._job(), events, fps=25.0)

        with _fake_database.SessionLocal() as db:
            stored = db.scalars(
                select(models.Event).where(models.Event.match_id == match_id).order_by(models.Event.time_seconds)
            ).all()
            self.assertEqual([e.event_type for e in stored], ["pass", "goal"])
            self.assertIn("#7 Vinicius", stored[0].description)
            self.assertIn("#10", stored[0].description)
            self.assertEqual(stored[0].time_seconds, 2.0)
            self.assertIn("Vinicius", stored[1].description)
            # Clip bounds are stored for clipped events; passes have none.
            self.assertEqual((stored[1].clip_start_seconds, stored[1].clip_end_seconds), (3.0, 20.04))
            self.assertTrue(stored[1].video_path.endswith("/goal-01.mp4"))
            self.assertIsNone(stored[0].clip_start_seconds)

            occurrences = db.scalars(
                select(models.Occurrence).where(models.Occurrence.event_id == stored[0].event_id)
            ).all()
            self.assertEqual(len(occurrences), 2)
            self.assertEqual(occurrences[0].detected_jersey_no, 7)
            self.assertEqual(occurrences[0].detected_player_name, "Vinicius")
            self.assertEqual(occurrences[0].end_time, 2.4)
            self.assertEqual(occurrences[1].detected_jersey_no, 10)
            self.assertIsNone(occurrences[1].detected_player_name)
            # Each row says which part the player had in the event.
            self.assertEqual([o.role for o in occurrences], ["passer", "receiver"])
            # The receiver got an unnamed roster slot, ready for a real line-up.
            slot = db.scalar(select(models.Player).where(models.Player.jersey_no == 10))
            self.assertIsNotNone(slot)
            self.assertIsNone(slot.name)

            plays = {
                play.team.team_name: play.score
                for play in db.scalars(select(models.Play).where(models.Play.match_id == match_id))
            }
            self.assertEqual(plays, {"Real Madrid": 1, "Atletico": 0})

    def test_card_with_unknown_team_is_stored_with_null_team(self):
        events = [
            {
                "event": "yellow_card",
                "frame": 100,
                "end_frame": 110,
                "team_id": 0,
                "team_name": "unknown_team",
                "participants": [{"role": "referee", "track_id": 40, "team_id": 0, "team_name": "unknown_team"}],
                "actors": [{"role": "referee", "track_id": 40, "team_id": 0, "team_name": "unknown_team", "jersey_number": None}],
                "scorer": {"role": "referee", "track_id": 40, "team_id": 0, "team_name": "unknown_team"},
            }
        ]
        match_id = processing._persist_match(self._job(), events, fps=25.0)
        with _fake_database.SessionLocal() as db:
            event = db.scalar(select(models.Event).where(models.Event.match_id == match_id))
            self.assertEqual(event.event_type, "yellow_card")
            self.assertNotIn("event_name", models.Event.__table__.columns)
            summary = processing.get_match_summary(match_id, db)
            self.assertEqual(summary["events"][0]["eventName"], "Yellow Card")
            occurrence = db.scalar(select(models.Occurrence).where(models.Occurrence.event_id == event.event_id))
            self.assertIsNone(occurrence.detected_team_name)
            self.assertIsNone(occurrence.player_id)

    def test_unconfirmed_scorer_keeps_the_number_but_no_roster_name(self):
        scorer = {
            "role": "scorer", "track_id": 3, "team_id": 1, "team_name": "Real Madrid",
            "jersey_number": 7, "jersey_confidence": 0.5, "unconfirmed": True, "player_name": None,
        }
        events = [
            {
                "event": "goal", "frame": 250, "end_frame": 250, "team_id": 1, "team_name": "Real Madrid",
                "source": "scoreboard", "participants": [dict(scorer)], "actors": [dict(scorer)],
                "scorer": dict(scorer),
            }
        ]
        match_id = processing._persist_match(self._job(), events, fps=25.0)
        with _fake_database.SessionLocal() as db:
            event = db.scalar(select(models.Event).where(models.Event.match_id == match_id))
            self.assertEqual(event.description, "GOAL — Real Madrid — #7 (unconfirmed) scored")
            occurrence = db.scalar(select(models.Occurrence).where(models.Occurrence.event_id == event.event_id))
            # Roster #7 is "Vinicius", but the evidence was too thin to name him.
            self.assertEqual(occurrence.detected_jersey_no, 7)
            self.assertIsNone(occurrence.detected_player_name)
            self.assertIsNone(occurrence.player_id)

    def test_match_summary_reports_the_scorer_not_the_assister(self):
        # Regression: the summary used the LAST occurrence of each event, so a
        # goal with an assist showed the assister as the scorer.
        scorer = {"role": "scorer", "track_id": 3, "team_id": 1, "team_name": "Real Madrid", "jersey_number": 7}
        assister = {"role": "assister", "track_id": 8, "team_id": 1, "team_name": "Real Madrid", "jersey_number": 10}
        events = [
            {
                "event": "goal", "frame": 250, "team_id": 1, "team_name": "Real Madrid",
                "actors": [dict(scorer), dict(assister)], "scorer": dict(scorer),
            }
        ]
        match_id = processing._persist_match(self._job(), events, fps=25.0)
        with _fake_database.SessionLocal() as db:
            summary = processing.get_match_summary(match_id, db)
        goal = summary["events"][0]
        self.assertEqual(goal["jerseyNumber"], 7)
        self.assertEqual(goal["playerName"], "Vinicius")
        self.assertEqual([row["role"] for row in summary["occurBy"]], ["scorer", "assister"])


if __name__ == "__main__":
    unittest.main()
