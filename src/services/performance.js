// Start with getPerformance for one match or getHistoryRecords for all saved matches.
// Typing "dembele" also finds "Dembélé".
export function searchName(name) {
  const lowercase = (name || '').trim().toLowerCase();
  const withoutAccents = lowercase.normalize('NFD').replace(/\p{M}/gu, '');
  return withoutAccents.replace(/\s+/g, ' ');
}

// An occurrence links one person to an event. Older matches saved some fields on the event.
function readPlayer(match, person, event = {}) {
  const playerId = person?.playerId ?? event.playerId;
  let player;
  if (playerId != null) {
    player = match.players?.find(row => row.playerId === playerId);
  }

  // The play tells us which team this player represented during this match.
  let play;
  if (person?.playId != null) {
    play = match.play?.find(row => row.playId === person.playId);
  }
  // Prefer the match-day name and shirt. Fall back to the event, then the roster.
  let name = person?.detectedPlayerName || event.playerName;
  if (!name) name = player?.name || 'Unidentified';

  let number = person?.detectedJerseyNo;
  if (number == null) number = event.jerseyNumber;
  if (number == null) number = player?.jerseyNo;

  const teamId = play?.teamId ?? player?.teamId;
  const teamName = person?.teamName || event.teamName || 'Unassigned';
  return { playerId, name, number, teamId, teamName };
}

// Find a player's row, or start their counts at zero.
function playerRow(players, team, player) {
  // Shirt numbers can change between uploads. The saved player ID stays the same.
  let key = player.playerId;
  if (key == null) key = searchName(team.name + '/' + player.name);
  const existing = players.find(item => item.key === key && item.team === team.name);
  if (existing) return existing;

  const row = {
    key, playerId: player.playerId, name: player.name, number: player.number,
    team: team.name, teamId: team.teamId,
    goals: 0, fouls: 0, assists: 0,
  };
  players.push(row);
  return row;
}

// Prefer the team's ID. Older recordings may have only the name.
function findTeam(teams, player) {
  if (player.teamId != null) {
    const byId = teams.find(team => team.teamId === player.teamId);
    if (byId) return byId;
  }
  const name = searchName(player.teamName);
  const byName = teams.find(team => searchName(team.name) === name);
  if (byName) return byName;
  return { name: player.teamName, teamId: player.teamId, goals: 0, fouls: 0 };
}

// Count the goals and fouls in one saved match first.
export function getPerformance(match, includeAssisters = false, splitByTeam = false) {
  const players = [];
  const teams = [];
  const occurrences = match.occurBy || [];
  for (const team of match.teams || []) {
    teams.push({ name: team.teamName, teamId: team.teamId, goals: 0, fouls: 0 });
  }

  for (const event of match.events || []) {
    // 1. Choose which player gets credit for this event.
    let role;
    if (event.eventType === 'goal') {
      role = 'scorer';
    } else if (event.eventType === 'foul') {
      role = 'fouler';
    } else {
      continue; // Other events, such as passes, do not affect these totals.
    }

    const people = occurrences.filter(row => row.eventId === event.eventId);
    let person = people.find(row => row.role === role);
    if (people.length === 1 && !people[0].role) person = people[0];

    // 2. Older uploads can store the name directly on the event.
    // If only the victim or assister is known, leave the scorer or fouler unknown.
    let savedEvent = event;
    if (people.length > 0 && !person) savedEvent = {};
    const player = readPlayer(match, person, savedEvent);
    const team = findTeam(teams, player);
    if (!teams.includes(team)) teams.push(team);

    // 3. Edit here to change what counts toward the player and team totals.
    const playerTotals = playerRow(players, team, player);
    if (event.eventType === 'foul') {
      playerTotals.fouls++;
      team.fouls++;
      continue;
    }

    playerTotals.goals++;
    team.goals++;

    // 4. Only a goal can have an assister. The team already got its goal above.
    if (!includeAssisters) continue;
    const assist = people.find(person => person.role === 'assister');
    if (!assist) continue;
    const helper = readPlayer(match, assist);
    let assistTeam = team;
    if (splitByTeam && team.name === 'Unassigned') {
      assistTeam = findTeam(teams, helper);
    }
    const assister = playerRow(players, assistTeam, helper);
    assister.assists++;
  }
  return { players, teams };
}

// An older upload may contain only the team name, so check both ID and name.
function hasTeam(teams, teamId, teamName) {
  for (const team of teams) {
    if (team.key === teamId) return true;
    if (searchName(team.team) === searchName(teamName)) return true;
  }
  return false;
}

// Keep saved team records and add roster teams that have no match history.
export function teamsForPlayer(player, roster) {
  const teams = [...(player.byTeam || [])];
  const fullName = searchName(player.name);
  for (const row of roster) {
    if (searchName(row.name) !== fullName) continue;
    if (hasTeam(teams, row.teamId, row.team)) continue;
    teams.push({ key: row.teamId, team: row.team, matches: [] });
  }
  return teams;
}

// Club and national rosters can give the same person different IDs.
// Offer a combined view only for distinct teams and matches. The user decides.
export function sameNameRecord(selected, players) {
  const name = searchName(selected.name);
  if (!name.includes(' ')) return null;
  const records = players.filter(player => searchName(player.name) === name);
  if (records.length < 2) return null;

  const combined = {
    key: selected.key, name: selected.name, team: 'All teams', byTeam: [],
    goals: 0, fouls: 0, assists: 0, matches: [], otherTeams: [],
  };
  const seenMatches = new Set();
  for (const record of records) {
    if (!record.byTeam?.length) return null;
    for (const team of record.byTeam) {
      if (hasTeam(combined.byTeam, team.key, team.team)) return null;
      combined.byTeam.push(team);
      if (record !== selected) combined.otherTeams.push(team.team);
    }
    for (const match of record.matches) {
      const id = match.batchId || match.matchId;
      if (seenMatches.has(id)) return null;
      seenMatches.add(id);
      combined.matches.push(match);
    }
    addTotals(combined, record);
  }
  combined.matches.sort((a, b) => new Date(b.date) - new Date(a.date));
  return combined;
}

function addTotals(total, row) {
  total.goals += row.goals;
  total.fouls += row.fouls;
  total.assists += row.assists || 0;
}

// Add one match to the selected player's or team's running total.
function addMatch(records, key, row, match) {
  let record = records.find(item => item.key === key);
  if (!record) {
    record = { key, name: row.name, team: row.team, goals: 0, fouls: 0, assists: 0, matches: [] };
    records.push(record);
  }

  addTotals(record, row);

  // Two events in this match may have saved the same player with and without an ID.
  const previous = record.matches[record.matches.length - 1];
  const previousId = previous?.batchId || previous?.matchId;
  const matchKey = match.batchId || match.matchId;
  if (matchKey != null && previousId === matchKey) {
    addTotals(previous, row);
    if (previous.number == null) previous.number = row.number;
    return record;
  }
  const teamNames = (match.teams || []).map(team => team.teamName);
  record.matches.push({
    matchId: match.matchId,
    batchId: match.batchId,
    date: match.matchDate,
    title: teamNames.join(' vs ') || 'Saved match',
    number: row.number,
    goals: row.goals,
    fouls: row.fouls,
    assists: row.assists || 0,
  });
  return record;
}

// PerformanceScreen calls this once after loading the saved matches.
export function getHistoryRecords(matches, includeAssisters = false, splitByTeam = false, matchByName = false) {
  // 1. Count each match and remember which player ID belongs to each team and name.
  const results = [];
  const idsByTeamAndName = new Map();
  for (const match of matches) {
    const counts = getPerformance(match, includeAssisters, splitByTeam);
    results.push({ match, players: counts.players, teams: counts.teams });

    for (const player of counts.players) {
      if (player.playerId == null || player.team === 'Unassigned') continue;
      const label = searchName(player.team + '/' + player.name);
      if (!idsByTeamAndName.has(label)) {
        idsByTeamAndName.set(label, player.playerId);
      } else if (idsByTeamAndName.get(label) !== player.playerId) {
        // Two IDs share this name and team. Leave older name-only events separate.
        idsByTeamAndName.set(label, null);
      }
    }
  }

  // 2. Combine matches into one row per team and one row per player.
  const players = [];
  const teams = [];
  for (const result of results) {
    const match = result.match;
    for (const team of result.teams) {
      if (team.name === 'Unassigned') continue;
      const teamKey = team.teamId ?? searchName(team.name);
      addMatch(teams, teamKey, team, match);
    }
    for (const player of result.players) {
      if (player.name === 'Unidentified') continue;

      // Use the player's ID unless full-name matching links club and national records.
      let key = player.key;
      const knownId = idsByTeamAndName.get(key);
      if (splitByTeam && matchByName) {
        key = searchName(player.name);
      } else if (knownId != null) {
        key = knownId;
      }
      const record = addMatch(players, key, player, match);

      // The team filter needs a separate total for each team this player represented.
      if (!splitByTeam || player.team === 'Unassigned') continue;
      if (!record.byTeam) record.byTeam = [];
      const teamName = searchName(player.team);
      const existing = record.byTeam.find(row => searchName(row.team) === teamName);

      // A later match can tell us the ID of a team first saved by name.
      if (existing?.key === teamName && player.teamId != null) {
        existing.key = player.teamId;
      }
      let teamKey = teamName;
      if (existing?.key != null) teamKey = existing.key;
      if (player.teamId != null) teamKey = player.teamId;
      addMatch(record.byTeam, teamKey, player, match);
      if (record.byTeam.length > 1) record.team = 'All teams';
    }
  }

  // 3. Both dropdowns show names alphabetically.
  players.sort((a, b) => a.name.localeCompare(b.name));
  teams.sort((a, b) => a.name.localeCompare(b.name));
  return { players, teams };
}
