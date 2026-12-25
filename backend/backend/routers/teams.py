"""Team list for the confirmation screen's searchable team picker."""

from fastapi import APIRouter, Depends
from sqlalchemy import text
from sqlalchemy.orm import Session

from ..database import get_db


router = APIRouter(prefix="/api/teams", tags=["teams"])


@router.get("")
def list_teams(db: Session = Depends(get_db)):
    """List each team once with all the names the user can search for."""
    # EXISTS skips teams created from a typed name with no named players.
    query = text("""
        SELECT t.team_id, t.team_name, t.short_code, a.alias
        FROM teams AS t
        LEFT JOIN team_aliases AS a ON a.team_id = t.team_id
        WHERE EXISTS (
            SELECT 1 FROM players AS p
            WHERE p.team_id = t.team_id AND p.name IS NOT NULL
        )
        ORDER BY t.team_name
    """)
    result = db.execute(query)

    # The JOIN gives us a row per alias. Group those rows by team ID.
    teams_by_id = {}
    for row in result.mappings():
        team_id = row["team_id"]
        if team_id not in teams_by_id:
            teams_by_id[team_id] = {
                "team_id": team_id,
                "team_name": row["team_name"],
                "short_code": row["short_code"],
                "aliases": [],
            }
        team = teams_by_id[team_id]
        alias = row["alias"]
        if alias is not None:
            team["aliases"].append(alias)

    teams = list(teams_by_id.values())
    for team in teams:
        team["aliases"].sort()
    return teams
