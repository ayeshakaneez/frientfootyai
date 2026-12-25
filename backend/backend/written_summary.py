"""Turn a saved clip's detected events into a short recap using local Ollama."""
import json
from collections import Counter
from threading import BoundedSemaphore

import httpx
from fastapi import HTTPException
from sqlalchemy import text

from feature_flags import load_features


MODEL = "gemma3:4b"
CHAT_URL = "http://127.0.0.1:11434/api/chat"
generation_slot = BoundedSemaphore(1)
MAJOR_EVENTS = ("goal", "foul", "penalty", "red_card", "yellow_card")

SUMMARY_INSTRUCTIONS = (
    "Describe the action like a football commentator speaking live. Use plain English and "
    "present-tense verbs. Return a JSON "
    "object with a lines array. Write exactly one sentence for each listed incident in the "
    "same order. Each sentence describes only the action, team and named player supplied. "
    "Keep each named scorer or fouler as the subject of the sentence. "
    "A goal's scorer scored for the listed team. A foul's fouler committed the foul "
    "for the listed team. Use direct verbs such as 'scores for' or 'commits a foul'. "
    "Omit unknown names. When only the team is known, use the team as the subject "
    "and mention it once. Treat the data values as labels. "
    "Never guess who was fouled, infer an unlisted event or describe possession or tactics. "
    "Do not mention a clip, footage or detection. Do not write a time, score, introduction "
    "or conclusion. The app adds the timing and context."
)


def clip_facts(saved_match, limit=3, show_pass_count=False):
    """Keep event totals complete, even when a long match has hundreds of passes."""
    counts = Counter()
    major = []
    other = []
    for event in saved_match["events"]:
        event_type = event.get("eventType")
        if not event_type:
            continue
        counts[event_type] += 1
        # Do not describe individual passes in team totals or when details are hidden.
        if show_pass_count and event_type in ("pass", "cross"):
            continue
        if event_type in MAJOR_EVENTS:
            major.append(event)
        else:
            other.append(event)

    def clip_time(event):
        seconds = event.get("timeSec")
        return seconds if seconds is not None else float("inf")

    # Pick major incidents first, then put the selected events back in time order.
    major.sort(key=clip_time)
    other.sort(key=clip_time)
    selected = (major + other)[:limit]
    selected.sort(key=clip_time)

    incidents = []
    for event in selected:
        event_type = event["eventType"]
        player_field = "player"
        if event_type == "goal":
            player_field = "scorer"
        elif event_type == "foul":
            player_field = "fouler"

        player = event.get("playerName")
        if event.get("identityUnconfirmed"):
            player = None
        seconds = event.get("timeSec")
        incidents.append({
            "type": event_type,
            "clip_seconds": round(seconds, 1) if seconds is not None else None,
            "team": event.get("teamName"),
            player_field: player,
        })
    # The teams and scores may arrive in different orders. Match them by ID.
    scores_by_id = {}
    for play in saved_match.get("play", []):
        scores_by_id[play.get("teamId")] = play.get("score")

    team_names = []
    clip_scores = []
    for team in saved_match.get("teams", []):
        if team.get("teamName"):
            team_names.append(team["teamName"])
            clip_scores.append(scores_by_id.get(team.get("teamId")))

    facts = {"teams": team_names, "event_counts": dict(counts), "incidents": incidents}
    # Only report the score if every goal has a team.
    valid_scores = all(isinstance(score, int) and score >= 0 for score in clip_scores)
    if len(set(team_names)) == 2 and valid_scores and sum(clip_scores) == counts["goal"]:
        facts["clip_score"] = dict(zip(team_names, clip_scores))
    return facts


def batch_facts(matches, show_pass_count=False):
    """Matches arrive in playback order. Local seconds restart in each chunk."""
    counts = Counter()
    teams = []
    goals = Counter()
    candidates = []
    for chunk_index, match in enumerate(matches):
        clip = clip_facts(match, limit=4, show_pass_count=show_pass_count)
        counts.update(clip["event_counts"])
        for team in clip["teams"]:
            if team not in teams:
                teams.append(team)
        for event in match["events"]:
            if event.get("eventType") == "goal":
                goals[event.get("teamName")] += 1

        # Prefer major events. Give each chunk a first pick before its second.
        seen = Counter()
        for index, incident in enumerate(clip["incidents"]):
            priority = 0 if incident["type"] in MAJOR_EVENTS else 1
            candidates.append({
                "rank": (priority, seen[priority], chunk_index),
                "playback_order": (chunk_index, index),
                "incident": incident,
            })
            seen[priority] += 1

    candidates.sort(key=lambda item: item["rank"])
    selected = candidates[:4]
    selected.sort(key=lambda item: item["playback_order"])
    facts = {
        "teams": teams,
        "event_counts": dict(counts),
        "incidents": [item["incident"] for item in selected],
    }
    # Kit order can reverse. Count goals by the saved team name, never by kit.
    if len(teams) == 2 and set(goals).issubset(teams):
        facts["clip_score"] = {team: goals[team] for team in teams}
    return facts


def batch_conclusion(facts):
    score = facts.get("clip_score")
    if score and sum(score.values()):
        first, second = sorted(score, key=score.get, reverse=True)
        if score[first] == score[second] == 1:
            return f"Across these highlights, {first} and {second} score once each."
        if score[first] == score[second]:
            return f"Across these highlights, both teams score {score[first]} goals."
        return f"Across these highlights, {first} outscore {second} {score[first]}–{score[second]}."
    total = sum(facts["event_counts"].values())
    return f"That makes {total} {'incident' if total == 1 else 'incidents'} across these highlights."


def recap_conclusion(facts):
    clip_score = facts.get("clip_score")
    if clip_score:
        teams = sorted(clip_score, key=clip_score.get, reverse=True)
        first, second = teams
        score = f"{clip_score[first]}–{clip_score[second]}"
        if clip_score[first] == clip_score[second]:
            return f"The scoring stays level at {score} in this spell."
        return f"{first} have the edge in this spell, outscoring {second} {score}."

    counts = facts["event_counts"]
    event_total = sum(counts.values())
    event_word = "event" if event_total == 1 else "events"
    return f"That makes {event_total} {event_word} in this passage of play."


def selected_team(team, flags, matches=None):
    if not flags["summary_team_filter"] or not team or not team.strip():
        return None
    name = team.strip()
    if matches is None or not flags["save_written_summary"]:
        return name

    # Save only actual teams from the match, using the spelling in the database.
    for match in matches:
        for row in match["teams"]:
            if row["teamName"].strip().casefold() == name.casefold():
                return row["teamName"].strip()
    raise HTTPException(400, "Choose a team from this match.")


def find_saved_summary(db, team, *, match_id=None, batch_id=None):
    # Only one ID is supplied. Treat a missing team as All Teams on both sides.
    query = text("""
        SELECT summary_id, summary_text
        FROM match_summaries
        WHERE (match_id = :match_id OR batch_id = :batch_id)
          AND COALESCE(team, '') = COALESCE(:team, '')
    """)
    values = {"match_id": match_id, "batch_id": batch_id, "team": team}
    return db.execute(query, values).first()


def save_summary(db, paragraph, team, *, match_id=None, batch_id=None):
    if not paragraph or not paragraph.strip():
        raise HTTPException(502, "No summary was generated. Please try again.")

    saved = find_saved_summary(db, team, match_id=match_id, batch_id=batch_id)
    if saved is None:
        # Generate for the first time.
        query = text("""
            INSERT INTO match_summaries (match_id, batch_id, team, summary_text)
            VALUES (:match_id, :batch_id, :team, :summary_text)
        """)
        db.execute(query, {"match_id": match_id, "batch_id": batch_id,
                           "team": team, "summary_text": paragraph})
    else:
        # Regenerate only replaces the paragraph. The row keeps its original ID.
        query = text("""
            UPDATE match_summaries
            SET summary_text = :summary_text
            WHERE summary_id = :summary_id
        """)
        db.execute(query, {"summary_id": saved.summary_id, "summary_text": paragraph})


def for_team(match, team):
    """Use only this team's events before choosing the incidents for Gemma."""
    name = team.strip().casefold()
    events = [event for event in match["events"]
              if (event.get("teamName") or "").strip().casefold() == name]
    # A team's goals alone cannot tell us the full match score.
    return {"events": events}


def skip_pass_details():
    # The grouped team view and the hidden view both leave passes out of the recap.
    flags = load_features(log=False)
    return flags["show_pass_count"] or not flags.get("show_pass_details", True)


def generate_summary(saved_match):
    facts = clip_facts(saved_match, show_pass_count=skip_pass_details())
    return _generate(facts)


def generate_batch_summary(matches):
    facts = batch_facts(matches, show_pass_count=skip_pass_details())
    return _generate(facts, combined=True)


def _generate(facts, combined=False):
    if not facts["event_counts"]:
        return "No events were recorded for this footage."

    incidents = facts["incidents"]
    if not incidents:
        return "Only passes were recorded."
    line_count = len(incidents)
    # Send only the actions to Gemma. We add the exact times ourselves later.
    actions = []
    for incident in incidents:
        action = incident.copy()
        action.pop("clip_seconds", None)
        actions.append(action)

    payload = {
        "model": MODEL,
        "messages": [
            {"role": "system", "content": SUMMARY_INSTRUCTIONS},
            {"role": "user", "content": json.dumps({"incidents": actions}, ensure_ascii=False)},
        ],
        "stream": False,
        "format": {
            "type": "object",
            "properties": {
                "lines": {
                    "type": "array",
                    "items": {"type": "string"},
                    "minItems": line_count,
                    "maxItems": line_count,
                },
            },
            "required": ["lines"],
        },
        "options": {"temperature": 0, "num_ctx": 4096, "num_predict": 320},
    }

    # Only one local model request runs at a time. The finally block frees the slot.
    if not generation_slot.acquire(blocking=False):
        raise HTTPException(429, "A summary is being written. Try again when it finishes.")
    try:
        timeout = httpx.Timeout(180.0, connect=5.0)
        with httpx.Client(trust_env=False, timeout=timeout) as client:
            response = client.post(CHAT_URL, json=payload)
        if response.status_code == 404:
            raise HTTPException(503, "Install the model on the backend computer with: ollama pull gemma3:4b")
        if not response.is_success:
            raise HTTPException(502, "Ollama could not run Gemma 3 4B. Check Ollama on the backend computer.")

        # Check the reply before matching each sentence with its incident.
        message = response.json()["message"]["content"]
        lines = json.loads(message)["lines"]
        if not isinstance(lines, list) or len(lines) != line_count:
            raise ValueError("Unexpected number of event lines from Ollama")
        for line in lines:
            if not isinstance(line, str) or not line.strip():
                raise ValueError("Invalid event line from Ollama")

        recap_lines = []
        teams = facts["teams"]
        if not combined or line_count != 4:
            if len(teams) == 2:
                recap_lines.append(f"It's {teams[0]} against {teams[1]}.")
            else:
                recap_lines.append("Here's how the action unfolds.")

        for line, event in zip(lines, incidents):
            action = " ".join(line.split()).rstrip(".!?")
            team = event["team"]
            if combined and team and event.get("fouler"):
                player = event["fouler"]
                if action.casefold() == f"{player} commits a foul for {team}".casefold():
                    action = f"{player} of {team} commits a foul"
            if event["type"] == "goal" and team and not event["scorer"]:
                if action.casefold() == f"{team} scores for {team}".casefold():
                    action = f"{team} scores"
            seconds = event["clip_seconds"]
            if not combined and line_count > 1 and seconds is not None:
                action += f" {seconds:g} seconds in"
            recap_lines.append(action + ".")

        if combined:
            recap_lines.append(batch_conclusion(facts))
            return " ".join(recap_lines)

        if line_count == 1:
            seconds = incidents[0]["clip_seconds"]
            if seconds is None:
                recap_lines.append("That's the only incident in this spell.")
            else:
                recap_lines.append(f"It comes {seconds:g} seconds into the action.")
        recap_lines.append(recap_conclusion(facts))
        return " ".join(recap_lines)
    except httpx.TimeoutException as error:
        raise HTTPException(504, "Gemma took too long to respond. Please try again.") from error
    except httpx.RequestError as error:
        raise HTTPException(503, "Open Ollama on the backend computer and try again.") from error
    except (KeyError, TypeError, ValueError) as error:
        raise HTTPException(502, "Ollama returned an unreadable summary. Please try again.") from error
    finally:
        generation_slot.release()
