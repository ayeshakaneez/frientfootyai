"""Test sign-in and favorites using SQLite and temporary batch files only."""

import sys
import tempfile
import types
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

import bcrypt
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.orm import DeclarativeBase, sessionmaker
from sqlalchemy.pool import StaticPool


# Replace backend.database before importing any router that connects to SQL Server.
class Base(DeclarativeBase):
    pass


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
from backend.routers import batches, favorites, history, processing, users


class FavoriteTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.flags = {
            "authentication": True,
            "guest_favorites_backend": False,
            "favorite_matches_backend": True,
            "favorite_matches": True,
            "delete_match": True,
        }
        for change in (
            patch.object(batches, "ROOT", Path(folder.name)),
            patch.object(batches, "STATES", {}),
            patch.object(processing, "_jobs", {}),
            patch.object(processing, "SessionLocal", Session),
            patch.object(users, "load_features", return_value=self.flags),
            patch.object(favorites, "load_features", return_value=self.flags),
            patch.object(history, "load_features", return_value=self.flags),
        ):
            change.start()
            self.addCleanup(change.stop)

        models.Base.metadata.drop_all(engine)
        models.Base.metadata.create_all(engine)
        with Session.begin() as db:
            db.execute(text("PRAGMA foreign_keys = ON"))
            for number, name in enumerate(["alex", "sam"], start=1):
                password = bcrypt.hashpw(b"test-only", bcrypt.gensalt(rounds=4)).decode()
                db.add(models.User(user_id=number, username=name, email=name + "@example.org",
                                   password_hash=password))
            for mid in (25, 26, 27):
                db.add(models.Match(match_id=mid, job_id=f"job-{mid}", status="completed"))

        # One single match (25) and two clips forming one combined History card.
        self.batch = str(uuid4())
        self.card = "batch:" + self.batch
        batches._save({
            "batch_id": self.batch, "status": "completed", "created_at": "2026-12-01T12:00:00",
            "chunks": [{"job_id": f"job-{mid}", "status": "completed", "result": {"match_id": mid}}
                       for mid in (26, 27)],
        })
        app = FastAPI()
        for module in (users, favorites, history, processing):
            app.include_router(module.router)
        app.dependency_overrides[users.get_db] = get_db
        self.client = TestClient(app, raise_server_exceptions=False)
        self.addCleanup(self.client.close)
        self.alex = self.login("alex")

    def login(self, name):
        form = {"Email": name + "@example.org", "Password": "test-only"}
        response = self.client.post("/api/users/login", json=form)
        self.assertEqual(response.status_code, 200, response.text)
        return {"Authorization": "Bearer " + response.json()["favoriteToken"]}

    def test_list_belongs_to_signed_in_user_and_survives_logout(self):
        url = "/api/favorites/match:25"
        sam = self.login("sam")
        for _ in range(2):
            self.assertEqual(self.client.put(url, headers=self.alex).json(), ["match:25"])
        self.assertEqual(self.client.get("/api/favorites?user_id=1", headers=sam).json(), [])
        self.assertEqual(self.client.delete(url + "?user_id=1", headers=sam).json(), [])
        self.assertEqual(self.client.post("/api/users/logout", headers=self.alex).status_code, 204)
        self.assertEqual(self.client.get("/api/favorites", headers=self.alex).status_code, 401)
        self.assertEqual(self.client.get("/api/favorites", headers=self.login("alex")).json(), ["match:25"])

    def test_two_guests_share_one_database_list_for_single_and_combined_matches(self):
        self.flags.update(authentication=False, guest_favorites_backend=True, favorite_matches_backend=False)
        url = "/api/favorites"
        self.assertEqual(self.client.put(url + "/match:25").json(), ["match:25"])
        with TestClient(self.client.app) as other_guest:
            self.assertEqual(other_guest.get(url).json(), ["match:25"])
            self.assertCountEqual(other_guest.put(url + "/" + self.card).json(), ["match:25", self.card])

        with Session() as db:
            owners = db.execute(text("SELECT DISTINCT user_id FROM favorites")).scalars().all()
            self.assertEqual(len(owners), 1)
            self.assertNotIn(owners[0], [1, 2])
            self.assertEqual(db.scalar(text("SELECT COUNT(*) FROM matches WHERE user_id IS NULL")), 3)

        self.assertEqual(self.client.delete(url + "/" + self.card).json(), ["match:25"])
        self.assertEqual(len(self.client.get("/api/history").json()), 2)

    def test_guest_cannot_read_or_remove_a_signed_in_users_favorite(self):
        url = "/api/favorites"
        card = url + "/match:25"
        self.assertEqual(self.client.put(card, headers=self.alex).json(), ["match:25"])
        self.flags.update(authentication=False, guest_favorites_backend=True)
        self.assertEqual(self.client.get(url + "?user_id=1").json(), [])
        self.assertEqual(self.client.put(card + "?user_id=1").json(), ["match:25"])
        self.assertEqual(self.client.delete(card + "?user_id=1").json(), [])
        self.flags["authentication"] = True
        self.assertEqual(self.client.get(url).status_code, 401)
        self.assertEqual(self.client.get(url, headers=self.alex).json(), ["match:25"])

    def test_browser_only_guests_cannot_change_the_saved_guest_list(self):
        self.flags.update(authentication=False, guest_favorites_backend=True)
        url = "/api/favorites"
        self.assertEqual(self.client.put(url + "/match:25").json(), ["match:25"])
        self.flags["guest_favorites_backend"] = False
        self.assertEqual(self.client.get(url).status_code, 403)
        self.assertEqual(self.client.put(url + "/" + self.card).status_code, 403)
        self.assertEqual(self.client.delete(url + "/match:25").status_code, 403)
        self.flags["guest_favorites_backend"] = True
        self.assertEqual(self.client.get(url).json(), ["match:25"])

    def test_guest_does_not_take_over_an_existing_name(self):
        form = {"username": "FOOTY GUEST", "email": "other@example.org", "password": "test-only"}
        self.assertEqual(self.client.post("/api/users/register", json=form).status_code, 409)
        # Simulate a personal account that already had the name before this switch existed.
        with Session.begin() as db:
            db.execute(text("UPDATE users SET username = 'Footy Guest' WHERE user_id = 1"))
        self.flags.update(authentication=False, guest_favorites_backend=True)
        self.assertEqual(self.client.get("/api/favorites").status_code, 409)

    def test_remove_only_unstars_the_selected_card(self):
        self.flags["favorite_matches"] = False
        self.flags["delete_match"] = False
        url = "/api/favorites/" + self.card
        self.assertEqual(self.client.put(url, headers=self.alex).json(), [self.card])
        self.client.put("/api/favorites/match:25", headers=self.alex)
        self.assertEqual(self.client.delete(url, headers=self.alex).json(), ["match:25"])
        self.assertEqual(self.client.delete("/api/favorites/match:25", headers=self.alex).json(), [])
        self.assertEqual(len(self.client.get("/api/history").json()), 2)
        self.assertTrue((batches.ROOT / self.batch / "state.json").exists())
        with Session() as db:
            self.assertEqual(db.query(models.Match).count(), 3)

    def test_expired_login_cannot_read_or_remove_favorites(self):
        url = "/api/favorites/match%3A25"
        self.assertEqual(self.client.put(url, headers=self.alex).json(), ["match:25"])
        with Session.begin() as db:
            db.execute(text("UPDATE favorite_sessions SET expires_at = :past"), {"past": datetime(2020, 1, 1)})
        self.assertEqual(self.client.get("/api/favorites", headers=self.alex).status_code, 401)
        self.assertEqual(self.client.delete(url, headers=self.alex).status_code, 401)
        self.assertEqual(self.client.get("/api/favorites", headers=self.login("alex")).json(), ["match:25"])

    def test_second_login_has_the_same_list_and_its_own_session(self):
        second = self.login("alex")
        url = "/api/favorites/" + self.card
        self.assertEqual(self.client.put(url, headers=self.alex).json(), [self.card])
        self.assertEqual(self.client.get("/api/favorites", headers=second).json(), [self.card])
        self.assertEqual(self.client.post("/api/users/logout", headers=self.alex).status_code, 204)
        self.assertEqual(self.client.delete(url, headers=second).json(), [])
        self.assertEqual(self.client.get("/api/favorites", headers=self.login("alex")).json(), [])

    def test_browser_mode_does_not_create_a_database_session(self):
        self.flags["favorite_matches_backend"] = False
        with Session() as db:
            count = db.scalar(text("SELECT COUNT(*) FROM favorite_sessions"))
        form = {"Email": "sam@example.org", "Password": "test-only"}
        response = self.client.post("/api/users/login", json=form)
        self.assertEqual(response.status_code, 200)
        self.assertNotIn("favoriteToken", response.json())
        with Session() as db:
            self.assertEqual(db.scalar(text("SELECT COUNT(*) FROM favorite_sessions")), count)

    def test_hidden_clips_and_missing_cards_cannot_be_saved(self):
        for card in ("match:26", "match:999", "batch:" + str(uuid4())):
            response = self.client.put("/api/favorites/" + card, headers=self.alex)
            self.assertEqual(response.status_code, 404)
        self.assertEqual(self.client.get("/api/favorites", headers=self.alex).json(), [])

    def test_all_routes_require_login_and_the_backend_switch(self):
        url = "/api/favorites/match:25"
        for method, path in (("GET", "/api/favorites"), ("PUT", url), ("DELETE", url)):
            self.flags["favorite_matches_backend"] = True
            self.assertEqual(self.client.request(method, path).status_code, 401)
            self.flags["favorite_matches_backend"] = False
            self.assertEqual(self.client.request(method, path, headers=self.alex).status_code, 403)

    def test_history_deletion_clears_favorites_for_all_accounts_only_on_commit(self):
        sam = self.login("sam")
        for headers in (self.alex, sam):
            self.assertEqual(self.client.put("/api/favorites/" + self.card, headers=headers).status_code, 200)
            self.assertEqual(self.client.put("/api/favorites/match:25", headers=headers).status_code, 200)
        batch_url = "/api/batches/" + self.batch
        with patch.object(engine.dialect, "do_commit", side_effect=RuntimeError("test rollback")):
            self.assertEqual(self.client.delete(batch_url).status_code, 500)
        self.assertCountEqual(self.client.get("/api/favorites", headers=self.alex).json(), [self.card, "match:25"])
        self.assertEqual(self.client.delete(batch_url).status_code, 204)
        for headers in (self.alex, sam):
            self.assertEqual(self.client.get("/api/favorites", headers=headers).json(), ["match:25"])
        self.flags["favorite_matches_backend"] = False
        self.assertEqual(self.client.delete("/api/matches/25").status_code, 204)
        with Session() as db:
            self.assertEqual(db.execute(text("SELECT COUNT(*) FROM favorites")).scalar(), 0)
