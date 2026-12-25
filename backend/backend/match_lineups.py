"""Verified match-day squads for archived footage."""
import hashlib
import json
from functools import lru_cache
from pathlib import Path

from fastapi import Form, HTTPException
from sqlalchemy import text
from commentary.mentions import normalise


@lru_cache
def _fixtures():
    folder = Path(__file__).resolve().parents[1] / "data" / "match_lineups"
    fixtures = {}
    for path in sorted(folder.glob("*.json")):
        fixture = json.loads(path.read_text(encoding="utf-8"))
        fixtures[fixture["id"]] = fixture
    return fixtures


def options():
    return [{"id": key, "label": f["label"]} for key, f in _fixtures().items()]


def validate_selection(value):
    if not value:
        return None
    if value not in _fixtures():
        raise ValueError("Choose a lineup from the list.")
    return value


def upload_selection(fixture_id: str | None = Form(None)):
    try:
        return validate_selection(fixture_id)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


def validate_teams(fixture_id, first, second):
    fixture = _fixtures()[validate_selection(fixture_id)]
    if {normalise(first), normalise(second)} != {normalise(name) for name in fixture["teams"]}:
        raise ValueError(f'Choose the two teams from {fixture["label"]}.')
    return fixture


def for_video(video_path, requested_id, team_a_name, team_b_name):
    if requested_id:
        return validate_teams(requested_id, team_a_name, team_b_name)
    path = Path(video_path)
    size = path.stat().st_size
    teams = {normalise(team_a_name), normalise(team_b_name)}
    candidates = {clip["sha256"]: fixture for fixture in _fixtures().values()
                  if {normalise(t) for t in fixture["teams"]} == teams
                  for clip in fixture["clips"] if clip["bytes"] == size}
    if candidates:
        with path.open("rb") as video:
            return candidates.get(hashlib.file_digest(video, "sha256").hexdigest())
    return None


def squad(fixture, team_name):
    for team, members in fixture["teams"].items():
        if normalise(team) == normalise(team_name):
            return members
    return []


def roster_players(db, team_id):
    return db.execute(text("""
        SELECT player_id, name FROM players WHERE team_id = :team_id AND name IS NOT NULL
    """), {"team_id": team_id}).all()


def saved_player(actor, team, fixture, players=None):
    """Resolve the match shirt first, then link to today's SQL player by name."""
    if team is None or actor.get("unconfirmed"):
        return None
    name = normalise(actor.get("player_name") or "")
    number = actor.get("jersey_number")
    if number is None and not name:
        return None
    for member in squad(fixture, team.team_name):
        if number is not None and str(member["jersey_no"]) != str(number):
            continue
        if name and name != normalise(member["name"]):
            continue
        actor.update(player_name=member["name"], jersey_number=member["jersey_no"])
        if players is None:
            players = team.players
        links = [p for p in players if p.name and normalise(p.name) == normalise(member["name"])]
        return links[0] if len(links) == 1 else None
    actor.update(player_name=None, jersey_number=None, unconfirmed=True)
    return None
