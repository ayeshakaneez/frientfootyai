import { useEffect, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, TextInput, View, useWindowDimensions } from 'react-native';
import { Picker } from '@react-native-picker/picker';
import { useLocation, useNavigate, useOutletContext } from '../navigation';
import { Icon, Label } from '../ui';
import { fetchAllMatches, fetchPlayerTeams } from '../services/api';
import { getHistoryRecords, sameNameRecord, searchName, teamsForPlayer } from '../services/performance';
import PerformanceChart from '../components/PerformanceChart';

export default function PerformanceScreen() {
  const flags = useOutletContext();
  const navigate = useNavigate();
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  const { width } = useWindowDimensions();
  const small = width <= 600;
  const stacked = width <= 760;
  const enabled = flags.player_performance || flags.team_performance;
  const includeAssisters = flags.player_performance && flags.performance_include_assisters;
  const splitByTeam = flags.player_performance && flags.player_team_filter;
  const matchByName = splitByTeam && flags.player_full_name_match;
  const [records, setRecords] = useState({ players: [], teams: [] });
  const [roster, setRoster] = useState([]);
  const [rosterError, setRosterError] = useState(false);
  const [status, setStatus] = useState('loading');

  // Load once when the sheet opens. The filters reuse the saved totals.
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    async function loadRecords() {
      setStatus('loading');
      setRosterError(false);
      try {
        const matches = await fetchAllMatches();
        if (!active) return;
        const totals = getHistoryRecords(matches, includeAssisters, splitByTeam, matchByName);
        setRecords(totals);
      } catch {
        if (active) setStatus('error');
        return;
      }
      // The database adds teams with no events in full-name mode.
      if (matchByName) {
        try {
          const teams = await fetchPlayerTeams();
          if (active) setRoster(teams);
        } catch {
          if (active) setRosterError(true);
        }
      }
      if (active) setStatus('ready');
    }
    loadRecords();
    return () => { active = false; };
  }, [enabled, includeAssisters, splitByTeam, matchByName]);

  let message = '';
  if (flags.loadFailed) message = 'Could not load settings. Refresh the page to try again.';
  else if (enabled === false) message = 'Both performance sheets are turned off.';
  else if (status === 'loading') message = 'Loading performance…';
  else if (status === 'error') message = 'Could not load saved matches. Refresh the page to try again.';

  // Match cards can link to a record with /performance?team=&id=42.
  function setParams(values, replace = false) {
    const query = values instanceof URLSearchParams ? values : new URLSearchParams(values);
    navigate('/performance?' + query.toString(), { replace });
  }

  const playersRequested = params.has('player') || !flags.team_performance;
  const showPlayers = Boolean(flags.player_performance && playersRequested);
  const showSearch = flags.performance_search;
  const showAssists = showPlayers && includeAssisters;

  // Each tab has its own chart and initial list switches.
  let heading = 'Team';
  let list = records.teams;
  let showChart = flags.team_performance_chart;
  let showChartInitially = flags.show_team_chart_initially;
  let showList = flags.show_teams_initially;
  if (showPlayers) {
    heading = 'Player';
    list = records.players;
    showChart = flags.player_performance_chart;
    showChartInitially = flags.show_player_chart_initially;
    showList = flags.show_players_initially;
  }
  if (params.has('all')) showList = true;

  const type = heading.toLowerCase();
  const allLabel = 'All ' + type + 's';
  const searchLabel = 'Search by ' + type + ' name';
  let search = '';
  if (showSearch) search = params.get(type) || '';
  const query = searchName(search);
  const results = list.filter(item => searchName(item.name).includes(query));

  // A unique search opens automatically. Otherwise select a row by ID.
  let selected;
  if (query && results.length === 1) {
    selected = results[0];
  } else if (params.has(type)) {
    const selectedId = params.get('id');
    selected = results.find(item => String(item.key) === selectedId);
  }

  const choosingName = !selected && results.length > 0;
  const showTable = choosingName && showList;
  const waitingForName = choosingName && !showList;
  const firstOption = showList ? allLabel : 'Select a ' + type;
  let options = list;
  if (!showList && !selected) options = results;
  let prompt = 'Search for a ' + type + ' or choose one from the dropdown.';
  if (query) prompt = 'Choose a matching ' + type + ' from the dropdown.';

  function openList() {
    setParams({ [type]: '', all: 'yes' });
  }

  function changeSearch(name) {
    // Replace the current entry so Back never walks through individual letters.
    setParams({ [type]: name }, true);
  }

  function chooseRecord(id) {
    const item = list.find(row => String(row.key) === id);
    if (!item) {
      changeSearch('');
      return;
    }
    const name = showSearch ? item.name : '';
    setParams({ [type]: name, id });
  }

  const showTeamFilter = showPlayers && splitByTeam && Boolean(selected);
  let record = selected;
  let playerTeams = [];
  let combined = null;
  if (showTeamFilter && matchByName) {
    playerTeams = teamsForPlayer(selected, roster);
  } else if (showTeamFilter) {
    // In manual mode, combine records only after the checkbox is selected.
    combined = sameNameRecord(selected, records.players);
    if (combined && params.has('samePlayer')) record = combined;
    playerTeams = record.byTeam || [];
  }
  const selectedTeamId = params.get('playerTeam');
  const teamRecord = playerTeams.find(team => String(team.key) === selectedTeamId);
  if (teamRecord) record = teamRecord;
  const noRecord = teamRecord?.matches.length === 0;
  const showDetails = Boolean(record && !noRecord);

  function linkRosters() {
    const next = new URLSearchParams(location.search);
    next.delete('playerTeam');
    if (params.has('samePlayer')) next.delete('samePlayer');
    else next.set('samePlayer', 'yes');
    setParams(next, true);
  }

  function chooseTeam(teamId) {
    const next = new URLSearchParams(location.search);
    if (teamId) next.set('playerTeam', teamId);
    else next.delete('playerTeam');
    setParams(next, true);
  }

  function openMatch(match) {
    let page = '/summary';
    let state = { matchId: match.matchId };
    if (match.batchId) {
      page = '/summary/batch/' + encodeURIComponent(match.batchId);
      state = undefined;
    }
    navigate(page, { state });
  }

  // Both tables use the same columns. Select a name to open its match history.
  let rows = results;
  let chartCompare = heading;
  let countTitle = 'Saved matches';
  if (showDetails) {
    rows = record.matches;
    chartCompare = undefined;
    countTitle = showPlayers ? 'Shirt' : '';
  }
  const cellStyle = [styles.cell, small && styles.smallCell];
  const headingStyle = [styles.columnTitle, small && styles.smallHeading];
  const controlsMargin = { marginHorizontal: small ? 10 : 20 };

  function renderMatchRow(item) {
    let title = item.name;
    let subtitle = item.team;
    let count = '';
    if (showDetails) {
      title = item.title;
      subtitle = new Date(item.date).toLocaleString();
      let shirt = '—';
      if (item.number != null) shirt = '#' + item.number;
      count = shirt;
    } else {
      count = item.matches.length;
    }
    function selectRow() {
      if (showDetails) openMatch(item);
      else chooseRecord(String(item.key));
    }
    return (
      <View key={item.key ?? item.batchId ?? item.matchId} style={[styles.row, small && styles.smallRow]}>
        <Pressable accessibilityRole="link" onPress={selectRow} style={styles.nameCell}>
          <Label style={[cellStyle, styles.name]}>{title}</Label>
          {!!subtitle && <Label style={[styles.subtitle, small && styles.smallHeading]}>{subtitle}</Label>}
        </Pressable>
        {!!countTitle && <Label style={cellStyle}>{count}</Label>}
        <Label style={[cellStyle, styles.goal]}>{item.goals}</Label>
        <Label style={[cellStyle, styles.foul]}>{item.fouls}</Label>
        {showAssists && <Label style={cellStyle}>{item.assists}</Label>}
      </View>
    );
  }

  function total(label, value) {
    return (
      <View style={styles.total}>
        <Label style={styles.totalLabel}>{label}</Label>
        <Label style={styles.totalNumber}>{value}</Label>
      </View>
    );
  }

  return (
    <ScrollView style={styles.page} keyboardShouldPersistTaps="handled"
      contentContainerStyle={[styles.content, small && styles.smallContent]}>
      <Pressable accessibilityRole="link" onPress={() => navigate('/predictions')} style={styles.back}>
        <Label style={styles.link}>‹ Match History</Label>
      </Pressable>
      <Label accessibilityRole="header" style={[styles.title, small && styles.smallTitle]}>Performance</Label>
      {!!message && <Label accessibilityLiveRegion="polite" style={[styles.sheet, styles.message]}>{message}</Label>}
      {!message && (
        <View style={styles.sheet}>
          <View style={[styles.tabs, small && styles.smallTabs]} accessibilityLabel="Performance sheets">
            {flags.team_performance && (
              <Pressable accessibilityRole="tab" accessibilityState={{ selected: !showPlayers }}
                onPress={() => setParams({ team: '' })} style={[styles.tab, !showPlayers && styles.active]}>
                <Label style={[styles.tabName, small && styles.smallCell, !showPlayers && styles.activeName]}>
                  Team Performance
                </Label>
              </Pressable>
            )}
            {flags.player_performance && (
              <Pressable accessibilityRole="tab" accessibilityState={{ selected: showPlayers }}
                onPress={() => setParams({ player: '' })} style={[styles.tab, showPlayers && styles.active]}>
                <Label style={[styles.tabName, small && styles.smallCell, showPlayers && styles.activeName]}>
                  Player Performance
                </Label>
              </Pressable>
            )}
          </View>

          {showSearch && (
            <View style={[styles.controls, controlsMargin, stacked && styles.stack]}>
              <View style={[styles.search, !stacked && styles.wideSearch]}>
                <Icon name="search" size={20} color="#48604f" />
                <TextInput accessibilityLabel={searchLabel} placeholder={searchLabel} style={styles.input}
                  placeholderTextColor="#68776b" autoCorrect={false} returnKeyType="search"
                  value={search} onChangeText={changeSearch} />
                {!!search && (
                  <Pressable accessibilityRole="button" onPress={() => changeSearch('')} style={styles.clear}>
                    <Label style={styles.link}>Clear</Label>
                  </Pressable>
                )}
              </View>
              <View style={[styles.select, !stacked && styles.wideSelect]}>
                <Picker accessibilityLabel={'Select a ' + type} mode="dropdown" dropdownIconColor="#0d1b10"
                  selectedValue={String(selected?.key ?? '')} onValueChange={chooseRecord}
                  style={styles.picker} itemStyle={styles.pickerText}>
                  <Picker.Item label={firstOption} value="" />
                  {options.map(item => (
                    <Picker.Item key={item.key} value={String(item.key)}
                      label={item.team ? item.name + ' · ' + item.team : item.name} />
                  ))}
                </Picker>
              </View>
            </View>
          )}
          {!showSearch && selected && (
            <Pressable accessibilityRole="button" onPress={openList} style={styles.all}>
              <Label style={styles.link}>‹ {allLabel}</Label>
            </Pressable>
          )}
          {results.length === 0 && <Label style={styles.message}>No matching {type} in saved history.</Label>}
          {waitingForName && showSearch && <Label style={styles.message}>{prompt}</Label>}
          {waitingForName && !showSearch && (
            <Pressable accessibilityRole="button" onPress={openList} style={styles.showList}>
              <Label style={styles.link}>Show all {type}s</Label>
            </Pressable>
          )}

          {combined && (
            <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: params.has('samePlayer') }}
              onPress={linkRosters} style={[styles.filter, controlsMargin]}>
              <Icon name={params.has('samePlayer') ? 'check-square' : 'square'} size={20} color="#17612c" />
              <Label style={[styles.filterText, styles.confirmText]}>
                Include {combined.otherTeams.join(', ')} records with the same name for this player
              </Label>
            </Pressable>
          )}
          {showTeamFilter && (
            <View style={[styles.filter, controlsMargin, width < 400 && styles.stack]}>
              <Label style={styles.filterText}>Filter by team</Label>
              <View style={[styles.select, width >= 400 && styles.teamSelect]}>
                <Picker accessibilityLabel="Filter by team" mode="dropdown" dropdownIconColor="#0d1b10"
                  selectedValue={String(teamRecord?.key ?? '')} onValueChange={chooseTeam}
                  style={styles.picker} itemStyle={styles.pickerText}>
                  <Picker.Item label="All teams" value="" />
                  {playerTeams.map(team => (
                    <Picker.Item key={team.key} label={team.team} value={String(team.key)} />
                  ))}
                </Picker>
              </View>
            </View>
          )}
          {showTeamFilter && matchByName && rosterError && (
            <Label accessibilityRole="alert" style={styles.note}>Could not load the roster. Only teams with saved events are available.</Label>
          )}
          {noRecord && <Label style={styles.message}>No record found</Label>}

          {showDetails && (
            <View style={[styles.banner, stacked && styles.smallBanner]}>
              <View style={!stacked && styles.identity}>
                <Label accessibilityRole="header" style={[styles.recordName, stacked && styles.center]}>{record.name}</Label>
                {!!record.team && <Label style={[styles.team, stacked && styles.center]}>{record.team}</Label>}
              </View>
              <View style={[styles.totals, stacked && styles.smallTotals]}>
                {total('Saved matches', record.matches.length)}
                {total('Goals', record.goals)}
                {total('Fouls committed', record.fouls)}
                {showAssists && total('Assists', record.assists)}
              </View>
            </View>
          )}

          {(showDetails || showTable) && (
            <View style={controlsMargin}>
              {showChart && (showDetails || showChartInitially) && (
                <PerformanceChart key={showDetails ? record.key : type} data={rows} compare={chartCompare} />
              )}
              <View style={[styles.row, small && styles.smallRow]}>
                <Label style={[headingStyle, styles.nameCell, styles.left]}>{showDetails ? 'Match' : heading}</Label>
                {!!countTitle && <Label style={headingStyle}>{countTitle}</Label>}
                <Label style={headingStyle}>Goals</Label>
                <Label style={[headingStyle, styles.foul]}>Fouls committed</Label>
                {showAssists && <Label style={headingStyle}>Assists</Label>}
              </View>
              {rows.map(renderMatchRow)}
              <Label style={styles.note}>Totals use saved footage. Each History entry counts once, including repeat uploads.</Label>
            </View>
          )}
        </View>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: '#f6f8f6' },
  content: { width: '100%', maxWidth: 1000, alignSelf: 'center', paddingHorizontal: 16, paddingTop: 36, paddingBottom: 48 },
  smallContent: { paddingHorizontal: 10, paddingTop: 18 },
  back: { alignSelf: 'flex-start', paddingVertical: 6 },
  link: { color: '#17612c', fontSize: 14, fontWeight: '600' },
  title: { fontSize: 32, fontWeight: '700', marginTop: 18, marginBottom: 22 },
  smallTitle: { fontSize: 24 },
  sheet: {
    backgroundColor: 'white', borderWidth: 1, borderColor: '#e1eae3', borderRadius: 20,
    shadowColor: '#000', shadowOpacity: 0.04, shadowRadius: 12, shadowOffset: { width: 0, height: 4 },
    elevation: 1,
  },
  message: { fontSize: 16, paddingHorizontal: 16, paddingVertical: 32, textAlign: 'center' },
  tabs: { flexDirection: 'row', gap: 6, margin: 20, padding: 5, backgroundColor: '#f6f8f6', borderRadius: 14 },
  smallTabs: { margin: 10 },
  tab: { flex: 1, paddingVertical: 12, paddingHorizontal: 6, minHeight: 44, justifyContent: 'center', borderRadius: 10 },
  tabName: { fontSize: 15, fontWeight: '600', color: '#526056', textAlign: 'center' },
  active: { backgroundColor: '#13ec37' },
  activeName: { color: '#0d1b10' },
  controls: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 16 },
  stack: { flexDirection: 'column', alignItems: 'stretch' },
  search: {
    flexDirection: 'row', alignItems: 'center', minHeight: 50, gap: 12, paddingHorizontal: 14,
    borderRadius: 12, borderWidth: 1, borderColor: '#cedbd1',
  },
  wideSearch: { flex: 3 },
  input: { flex: 1, minWidth: 0, fontSize: 16, color: '#0d1b10', paddingVertical: 12 },
  clear: { paddingVertical: 10 },
  select: { minWidth: 0, borderRadius: 12, borderWidth: 1, borderColor: '#cedbd1', overflow: 'hidden' },
  wideSelect: { flex: 2 },
  picker: {
    width: '100%', borderWidth: 0, backgroundColor: 'white', color: '#0d1b10',
    ...Platform.select({ web: { height: 48, paddingHorizontal: 12, fontSize: 16 }, android: { height: 52 } }),
  },
  pickerText: { fontSize: 15, color: '#0d1b10' },
  all: { alignSelf: 'flex-start', marginHorizontal: 20, paddingVertical: 12, marginBottom: 4 },
  showList: { alignSelf: 'center', paddingVertical: 26, paddingHorizontal: 16 },
  filter: { flexDirection: 'row', gap: 12, alignItems: 'center', marginBottom: 16 },
  filterText: { fontSize: 14, fontWeight: '600', color: '#415146' },
  confirmText: { flex: 1 },
  teamSelect: { flex: 1, maxWidth: 340 },
  banner: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 22, marginHorizontal: 20,
    paddingVertical: 22, paddingHorizontal: 24, borderRadius: 14, backgroundColor: '#102b1c', marginBottom: 8,
  },
  smallBanner: { flexDirection: 'column', marginHorizontal: 10, paddingHorizontal: 12, paddingVertical: 18, gap: 14 },
  identity: { flex: 2 },
  recordName: { fontSize: 23, fontWeight: '700', color: 'white' },
  team: { fontSize: 15, color: '#c8ded0', marginTop: 5 },
  center: { textAlign: 'center' },
  totals: { flex: 3, flexDirection: 'row', gap: 10, justifyContent: 'space-evenly' },
  smallTotals: { flex: 0, width: '100%', gap: 6 },
  total: { flex: 1, justifyContent: 'flex-end' },
  totalLabel: { fontSize: 12, textAlign: 'center', color: '#dbe9df' },
  totalNumber: { fontSize: 28, fontWeight: '700', color: '#65f884', textAlign: 'center' },
  note: { paddingTop: 16, paddingBottom: 20, color: '#526056', fontSize: 13, lineHeight: 20 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 18, borderBottomWidth: 1, borderBottomColor: '#e7eee8' },
  smallRow: { paddingVertical: 13, gap: 4 },
  nameCell: { flex: 2.25, minWidth: 0 },
  name: { flex: 0, color: '#17612c', textAlign: 'left' },
  subtitle: { color: '#526056', fontSize: 13, marginTop: 4 },
  columnTitle: { flex: 1, fontSize: 13, fontWeight: '500', textAlign: 'center', color: '#56665a' },
  left: { textAlign: 'left' },
  smallHeading: { fontSize: 11 },
  cell: { flex: 1, fontSize: 15, fontWeight: '600', textAlign: 'center', fontVariant: ['tabular-nums'] },
  smallCell: { fontSize: 13 },
  goal: { color: '#147031' },
  foul: { flex: 1.35 },
});

