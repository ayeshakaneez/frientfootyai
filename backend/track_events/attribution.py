"""Consistent primary actors and conservative two-team event attribution."""


def roster_name_agrees(detected_name, roster_name):
    from commentary.mentions import normalise
    return not detected_name or normalise(detected_name) == normalise(roster_name)


def reconcile_foul(event, team_names):
    if event.get('event') != 'foul':
        return
    actors = event.setdefault('actors', [])
    fouler = next((a for a in actors if a.get('role') == 'fouler'), None)
    victim = next((a for a in actors if a.get('role') == 'fouled'), None)
    if fouler and fouler.get('team_id') in team_names:
        primary = fouler
    elif (victim and victim.get('team_id') in team_names and len(team_names) == 2
          and float(victim.get('name_confidence') or victim.get('team_confidence') or 0) >= 0.8):
        tid = next(t for t in team_names if t != victim['team_id'])
        primary = {'role': 'fouler', 'team_id': tid, 'team_name': team_names[tid],
                   'player_name': None, 'jersey_number': None,
                   'identity_source': 'opponent_of_fouled_player'}
        if fouler:
            actors.remove(fouler)
        actors.insert(0, primary)
        event.setdefault('details', {})['team_from'] = 'opponent_of_fouled_player'
    else:
        return
    event['team_id'] = primary['team_id']
    event['team_name'] = team_names[primary['team_id']]
    event['scorer'] = dict(primary)
    actors.sort(key=lambda a: a.get('role') != 'fouler')


def _passive_foul_victim(event, team_names, words, possession, fps):
    from collections import Counter
    from commentary.mentions import normalise
    if event.get('event') != 'foul' or any(a.get('role') in ('fouler', 'fouled') for a in event.get('actors', [])):
        return
    frame = int(event.get('frame', 0))
    seconds = frame / max(fps, 1)
    phrase = ' '.join(normalise(w.text) for w in words if seconds - 2 <= w.start <= seconds + 6)
    passive = ('was he pushed', 'he was pushed', 'been brought down', 'he is brought down',
               'he brought down', 'he was tripped', 'he is fouled', 'he been fouled')
    if not any(p in phrase for p in passive) or any(p in phrase for p in ('not', 'no foul', 'no penalty', 'dived', 'dive')):
        return
    samples = [(track, team) for f, track, team in possession if frame - 3 * fps <= f <= frame and team in team_names]
    if len(samples) < 5 or len(team_names) != 2:
        return
    (track, team), count = Counter(samples).most_common(1)[0]
    share = count / len(samples)
    if share < .85:
        return
    event.setdefault('actors', []).append({'role': 'fouled', 'track_id': track,
        'team_id': team, 'team_name': team_names[team], 'team_confidence': share,
        'player_name': None, 'jersey_number': None, 'identity_source': 'possession_and_passive_foul_commentary'})
    event.setdefault('details', {})['victim_team_evidence'] = {'source': 'possession_and_passive_foul_commentary',
        'samples': len(samples), 'holder_share': share}


def reconcile_events(events, team_names, words=(), possession=(), fps=25):
    for event in events:
        _passive_foul_victim(event, team_names, words, possession, fps)
        reconcile_foul(event, team_names)
