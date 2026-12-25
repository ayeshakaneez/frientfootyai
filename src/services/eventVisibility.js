// Shared display rules for History, Home and Summary. A saved event uses eventType.
// A live upload or an older saved event can have a different field name.
function eventType(event) {
  return event.eventType || event.Event_type || event.event || event.type || '';
}

// A clip can provide just the type ("goal") or an entire event object.
export function isEventVisible(event) {
  if (typeof event === 'string') return event.trim() !== '';
  return eventType(event).trim() !== '';
}

// Edit here to change how a shirt number appears beside a name.
function playerLabel(name, number) {
  if (number == null || number === '') return name;
  return `#${number} ${name}`;
}

// The display switch controls this line independently of goal build-up.
export function getGoalAssister(event, match) {
  if (eventType(event).toLowerCase() !== 'goal') return null;
  const assister = eventPlayer(event, match, 'assister');
  if (!assister?.name) return null;
  return assister.label;
}

export function goalOrFoulDetails(event, occurrences = []) {
  const type = eventType(event).toLowerCase();
  if (type !== 'goal' && type !== 'foul') return null;

  // Choose the right label and player role before looking for a name.
  let label = 'Goal';
  let role = 'scorer';
  let unknownPlayer = 'Scorer unknown';
  if (type === 'foul') {
    label = 'Foul';
    role = 'fouler';
    unknownPlayer = 'Fouler unknown';
  }
  let actor = event.actors?.find(player => player.role === role);
  if (!actor) {
    // Older uploads can store a scorer or a fouler under "scorer".
    if (type === 'goal' || event.scorer?.role === role) actor = event.scorer;
  }

  let name = event.playerName || actor?.player_name;
  if (event.identityUnconfirmed || actor?.unconfirmed) name = null;
  const number = event.jerseyNumber ?? actor?.jersey_number;

  // Show the second name only when we know who committed the foul.
  let fouledPlayer;
  if (type === 'foul' && name) fouledPlayer = findFouledPlayer(event, occurrences);

  return {
    label,
    player: playerLabel(name || unknownPlayer, number),
    team: event.teamName || event.team_name || actor?.team_name || 'Team unknown',
    fouledPlayer,
  };
}

// A highlight can also show a shot, card or another event from the API.
export function getEventCaption(event, match) {
  const details = goalOrFoulDetails(event, match.occurBy);
  if (details) return details;

  const type = eventType(event) || 'Event';
  return {
    label: type.replace(/_/g, ' '),
    player: event.playerName || event.detected_player_name || event.detectedPlayerName || event.player,
    team: event.teamName || event.team_name || event.detected_team_name,
    description: event.description || event.Description || event.eventName || event.Event_name,
  };
}

function findFouledPlayer(event, occurrences) {
  // History has one row per player involved. Only use a row for this foul.
  if (event.eventId != null) {
    for (const row of occurrences) {
      if (row.eventId !== event.eventId) continue;
      if (row.role !== 'fouled' || !row.detectedPlayerName) continue;
      return {
        label: playerLabel(row.detectedPlayerName, row.detectedJerseyNo),
        team: row.teamName,
      };
    }
  }

  // A new upload can supply the same information inside the event.
  for (const player of event.actors || []) {
    if (player.role !== 'fouled' || !player.player_name || player.unconfirmed) continue;
    return {
      label: playerLabel(player.player_name, player.jersey_number),
      team: player.team_name,
    };
  }
}

// The detector counts a cross as one pass, too.
export function isPass(event) {
  const type = eventType(event).toLowerCase();
  return type === 'pass' || type === 'cross';
}

// Labels for passes, assists and the passes leading to a goal.
function eventPlayer(event, match, role) {
  // Saved matches list the people in occurBy. A live upload lists actors on the event.
  let person;
  if (event.eventId != null) {
    const occurrences = match.occurBy || [];
    person = occurrences.find(row => row.eventId === event.eventId && row.role === role);
  }
  if (!person) person = event.actors?.find(row => row.role === role);
  if (!person && role === 'scorer') person = event.scorer || event;
  if (!person) return null;

  // Prefer the name and shirt seen in this match. Use the roster to fill gaps.
  let rosterPlayer;
  if (person.playerId != null) {
    rosterPlayer = match.players?.find(player => player.playerId === person.playerId);
  }
  const recordedName = person.detectedPlayerName || person.player_name || person.playerName;
  let name = (recordedName || rosterPlayer?.name || '').trim();
  const lowerName = name.toLowerCase();
  const unknown = lowerName === 'unknown' || lowerName === 'unknown player';
  if (person.unconfirmed || person.identityUnconfirmed || unknown) name = '';

  const recordedNumber = person.detectedJerseyNo ?? person.jersey_number ?? person.jerseyNumber;
  const number = recordedNumber ?? rosterPlayer?.jerseyNo;
  if (!name && (number == null || number === '')) return null;

  // Keep a shirt-only label when identification did not supply a name.
  let label = '#' + number;
  if (name) label = playerLabel(name, number);

  const team = person.teamName || person.team_name || event.teamName || event.team_name || '';
  return {
    id: person.playerId,
    team: team.trim().toLowerCase(),
    name,
    number,
    label,
    endTime: person.endTime ?? event.end_frame,
  };
}

export function getPassDetails(event, match) {
  const passer = eventPlayer(event, match, 'passer');
  const receiver = eventPlayer(event, match, 'receiver');
  return {
    passer: passer?.label || 'Unknown',
    receiver: receiver?.label || 'Unknown',
  };
}

// Prefer the database ID. Compare shirts or names only within the same team.
function samePlayer(first, second) {
  if (!first || !second || first.team !== second.team) return false;
  if (first.id != null && second.id != null) return first.id === second.id;
  if (first.number != null && second.number != null) {
    return String(first.number) === String(second.number);
  }
  if (first.name && second.name) return first.name.toLowerCase() === second.name.toLowerCase();
  return null; // A name alone cannot be compared with a shirt number alone.
}

function eventTime(event) {
  // Saved events use seconds. A live video uses frame numbers.
  return event.timeSec ?? event.frame;
}

export function getGoalBuildUp(goal, match) {
  if (eventType(goal).toLowerCase() !== 'goal') return [];

  const maxPasses = 3; // Edit here to change the number of passes.

  // 1. Start at the scorer. The last pass must have reached this player.
  let expectedReceiver = eventPlayer(goal, match, 'scorer');
  if (!expectedReceiver?.team || expectedReceiver.team === 'unknown_team') return [];
  const assister = eventPlayer(goal, match, 'assister');
  let before = eventTime(goal);
  if (!Number.isFinite(before)) return [];

  // 2. Each clip has its own clock. Read earlier events in this clip, newest first.
  const earlier = [];
  for (const event of match.events || []) {
    if (event.sourceMatchId !== goal.sourceMatchId) continue;
    const time = eventTime(event);
    if (Number.isFinite(time) && time < before) earlier.push(event);
  }
  earlier.sort((first, second) => eventTime(second) - eventTime(first));

  // 3. Walk backwards until a pass no longer connects or we have three.
  const passes = [];
  for (const event of earlier) {
    // The scoring shot can be recorded separately just before the goal.
    if (event === earlier[0] && eventType(event) === 'shot') {
      const shooter = eventPlayer(event, match, 'shooter');
      if (!samePlayer(shooter, expectedReceiver)) break;
      before = eventTime(event);
      continue;
    }
    if (!isPass(event)) break;

    const passer = eventPlayer(event, match, 'passer');
    const receiver = eventPlayer(event, match, 'receiver');
    if (!passer || !samePlayer(receiver, expectedReceiver)) break;
    if (passer.team !== receiver.team || samePlayer(passer, receiver)) break;
    if (receiver.endTime > before || passer.endTime > before) break;

    // Reject a final passer who contradicts a known assist.
    if (passes.length === 0 && assister && samePlayer(passer, assister) === false) break;

    passes.unshift(event); // Put older passes first for the screen.
    if (passes.length === maxPasses) break;
    expectedReceiver = passer;
    before = eventTime(event);
  }
  return passes;
}

// Use the team of the player who committed the foul.
function eventTeam(event) {
  const savedTeam = event.teamName || event.team_name || event.detected_team_name;
  if (savedTeam) return savedTeam.trim();

  // Some live results have the team only on the player.
  const roles = { goal: 'scorer', foul: 'fouler', pass: 'passer', cross: 'passer', shot: 'shooter' };
  const role = roles[eventType(event).toLowerCase()];
  if (!role) return '';
  const player = event.actors?.find(actor => actor.role === role);
  if (player?.team_name) return player.team_name.trim();
  if (role === 'scorer' || event.scorer?.role === role) {
    return event.scorer?.team_name?.trim() || '';
  }
  return '';
}

// A saved match and a new upload store their team names in different places.
export function getTeamNames(match, liveResult = match, navigationState) {
  function getTeamName(index) {
    const savedTeam = match.teams?.[index];
    const storedName = savedTeam?.teamName || savedTeam?.T_name;
    if (storedName) return storedName;

    const detectedName = liveResult?.score_sheet?.[index]?.team_name;
    if (detectedName) return detectedName;

    if (index === 0) return liveResult?.team_a_name || navigationState?.team1Name || 'Home';
    return liveResult?.team_b_name || navigationState?.team2Name || 'Away';
  }

  return [getTeamName(0), getTeamName(1)];
}

export function eventsForTeam(events, team) {
  if (!team) return events; // All Teams also includes unassigned events.
  const name = team.trim().toLowerCase();
  return events.filter(event => eventTeam(event).toLowerCase() === name);
}

// Count one event per pass. The passer and receiver belong to the same event.
export function countPassesByTeam(events, teamNames, showDetails = false) {
  const passes = events.filter(isPass);
  if (passes.length === 0) return [];

  // Keep both team totals even if only one team completed a pass.
  const totals = [];
  for (const team of teamNames) {
    totals.push({ team, count: 0 });
  }
  for (const event of passes) {
    let team = eventTeam(event);
    if (!team || team === 'unknown_team') team = 'Team unconfirmed';

    const teamName = team.toLowerCase();
    let row = totals.find(item => item.team.toLowerCase() === teamName);
    if (!row) {
      row = { team, count: 0 };
      totals.push(row);
    }
    row.count++;
    if (showDetails) {
      if (!row.passes) row.passes = [];
      row.passes.push(event);
    }
  }
  return totals;
}

// History shows exact goals and fouls. Preserve their original video order.
export function getHistoryEvents(match) {
  const groups = { All: [], Goals: [], Fouls: [] };
  for (const event of match.events || []) {
    if (event.eventType === 'goal') {
      groups.Goals.push(event);
    } else if (event.eventType === 'foul') {
      groups.Fouls.push(event);
    } else {
      continue;
    }
    groups.All.push(event);
  }
  // groups.All = groups.Goals.concat(groups.Fouls);

  return groups;
}

// Home and the summary also count older event names containing "goal" or "foul".
export function countGoalsAndFouls(events) {
  let goalCount = 0;
  let foulCount = 0;
  for (const event of events) {
    const type = (event.eventType || event.Event_type || event.event || '').toLowerCase();
    if (type.includes('goal')) goalCount++;
    if (type.includes('foul')) foulCount++;
  }
  return { goalCount, foulCount };
}

// Match older and newer video fields in the same order everywhere in Summary.
export function eventClipPath(event) {
  return event.clip_url || event.clipFileLocation || event.video_path || event.VideoPath;
}

export function visibleClips(data, resolveUrl = url => url) {
  // Start with the server's video order. Each URL gets one list of events.
  const clipsByUrl = new Map();
  for (const clip of data.clips || []) {
    if (!clip.url) continue;
    const url = resolveUrl(clip.url);
    clipsByUrl.set(url, { ...clip, events: [] });
  }

  // Older results sometimes store a video only on its event.
  for (const event of data.events || []) {
    const path = eventClipPath(event);
    if (!path || !isEventVisible(event)) continue;

    // Two chunks can both have a goal-01.mp4. Match on the full URL.
    const url = resolveUrl(path);
    const clip = clipsByUrl.get(url);
    if (clip) {
      clip.events.push(event);
    } else {
      clipsByUrl.set(url, { url: path, events: [event] });
    }
  }

  const clips = [];
  for (const clip of clipsByUrl.values()) {
    if (clip.events.length > 0 || clip.event_types?.some(isEventVisible)) {
      clips.push(clip);
    }
  }
  return clips;
}

// Live jobs use score_sheet. Saved matches store the two team scores in play.
export function unassignedGoalNotice(match) {
  let goals = 0;
  for (const event of match?.events || []) {
    if (eventType(event).toLowerCase() === 'goal') goals++;
  }

  const scores = match?.score_sheet ?? match?.play ?? [];
  let assigned = 0;
  for (const row of scores) assigned += Number(row.score || 0);
  if (goals <= assigned) return '';
  let total = goals + ' goals';
  if (goals === 1) total = '1 goal';
  if (!assigned) return `${total} · team unconfirmed`;
  return `${total} · ${goals - assigned} unassigned`;
}

// A saved score belongs to a team ID. The order of the score rows can change.
export function getSavedScore(match, index) {
  const teamId = match.teams?.[index]?.teamId;
  const result = match.play?.find(row => row.teamId === teamId);
  return result?.score ?? 0;
}

// Highlight captions
function highlightPlayerLabel(event) {
  if (event.candidatePlayerName && event.identityUnconfirmed) {
    return `#${event.jerseyNumber} ${event.candidatePlayerName} (unconfirmed)`;
  }
  if (event.playerName) {
    if (event.jerseyNumber == null) return event.playerName;
    return `#${event.jerseyNumber} ${event.playerName}`;
  }
  const detectedName = event.detectedPlayerName || event.detected_player_name || event.Event_name;
  if (detectedName) return detectedName;
  if (event.jerseyNumber) return '#' + event.jerseyNumber;
  return 'Player';
}

export function highlightForScreen(summary, event, videoPath, clipNumber) {
  const home = summary.teams?.[0];
  const away = summary.teams?.[1];
  const details = goalOrFoulDetails(event, summary.occurBy);
  const eventType = event.eventType || 'Event';
  const team = event.teamName || 'Match';
  let title = details?.label || event.eventName;
  if (!title) title = eventType.toUpperCase() + ' - ' + team;
  let description = event.description || eventType + ' detected by AI';
  if (details) description = '';

  let time = '0:00';
  if (event.timeSec) {
    const minutes = Math.floor(event.timeSec / 60);
    const seconds = Math.floor(event.timeSec % 60);
    time = minutes + ':' + String(seconds).padStart(2, '0');
  }
  return {
    id: event.eventId || event.E_id || clipNumber,
    matchId: summary.match?.matchId || summary.matchId,
    batchId: summary.batchId,
    time,
    type: (event.eventType || event.type || 'Event').replace(/_/g, ' '),
    player: details?.player || highlightPlayerLabel(event),
    title,
    team: details?.team || event.teamName || '',
    fouledPlayer: details?.fouledPlayer,
    description,
    videoPath,
    teamHome: home?.teamName || 'Team 1',
    teamAway: away?.teamName || 'Team 2',
    scoreNotice: unassignedGoalNotice(summary),
    scoreHome: getSavedScore(summary, 0),
    scoreAway: getSavedScore(summary, 1),
  };
}
