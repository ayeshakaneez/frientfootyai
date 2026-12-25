"""Name-only foul fallback from reviewed former-player affiliations.

No historical shirt number is inferred from today's roster. Multiple possible
teams or names are left unresolved; this does not replace current squad data.
"""
import json
from pathlib import Path

from .mentions import normalise


def historical_fouler(seconds, words, team_names, records=None, current_mentions=()):
    if records is None:
        records = json.loads((Path(__file__).resolve().parents[1] / 'data' / 'historical_players.json').read_text(encoding='utf-8'))
    tokens = [normalise(w.text) for w in words]
    candidates = {}
    for entry in records:
        team_ids = [t for t, name in team_names.items() if normalise(name) == normalise(entry['team'])]
        if len(team_ids) != 1 or not entry.get('source'):
            continue
        for alias in [entry['name'], *entry.get('aliases', [])]:
            key = normalise(alias).split()
            for i, word in enumerate(words):
                if not seconds - 3 <= word.start <= seconds + 15 or tokens[i:i + len(key)] != key:
                    continue
                # Require an explicit offender clause, not a nearby name.
                end = i + len(key)
                before = tokens[max(0, i - 3):i]
                after = tokens[end:end + 5]
                agent = (before[-2:] in [['foul', 'by'], ['challenge', 'by']]
                         or after[:3] in [['makes', 'the', 'challenge'], ['makes', 'a', 'challenge']]
                         or after[:1] in [['fouls'], ['trips'], ['illegally']]
                         or after[:3] == ['brings', 'him', 'down'])
                if not agent:
                    continue
                candidates[(team_ids[0], entry['name'])] = {
                    'team_id': team_ids[0], 'jersey_number': None,
                    'player_name': entry['name'], 'confidence': 0.8,
                    'source': 'historical_commentary', 'said': alias,
                    'said_at_seconds': word.start, 'historical_source': entry['source'],
                }
    # A player who played for both selected clubs cannot be assigned from name alone.
    if len(candidates) != 1:
        return None
    found = next(iter(candidates.values()))
    if any(normalise(c.name) == normalise(found['player_name']) and c.team_id != found['team_id']
           for mention in current_mentions for c in mention.candidates):
        return None
    affiliations = {normalise(e['team']) for e in records if e['name'] == found['player_name']}
    if len(affiliations & {normalise(n) for n in team_names.values()}) != 1:
        return None
    return found
