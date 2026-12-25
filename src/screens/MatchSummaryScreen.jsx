import { useState, useEffect, useRef } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useNavigate, useLocation, useParams, useOutletContext } from '../navigation';
import { Label, Icon } from '../ui';
import { AppColors } from '../theme';
import { fetchMatchSummary, fetchBatchMatchSummary, fetchLatestMatch, resolveVideoUrl } from '../services/api';
import { countGoalsAndFouls, eventsForTeam, getTeamNames, isEventVisible } from '../services/eventVisibility';
import Scoreboard from '../components/Scoreboard';
import PassDetails from '../components/PassDetails';
import WrittenSummary from '../components/WrittenSummary';
import MatchHighlights from '../components/MatchHighlights';

export default function MatchSummaryScreen() {
  // 1. Read the selected match. History sends a batch ID in the URL or a single ID in state.
  const routeBatchId = useParams().batchId;
  const location = useLocation();
  const liveResult = location.state?.result;
  const stateMatchId = location.state?.matchId;
  const matchId = stateMatchId || liveResult?.match_id;
  const navigate = useNavigate();
  const flags = useOutletContext();
  const page = useRef(null);
  // On Android the scroll view needs the position of the highlights section.
  const highlightsSection = useRef(0);
  const watch = new URLSearchParams(location.search).get('watch');
  const watchFirst = useRef(watch === '1');
  const [result, setResult] = useState(null);
  const [selectedTeam, setSelectedTeam] = useState(''); // Empty means All Teams.
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Load a saved match, a combined match or an upload that just finished.
  useEffect(() => {
    let active = true;

    async function loadSummary() {
      try {
        // Prefer saved results. During a new upload we may only have the live result.
        let data = liveResult;
        if (routeBatchId) {
          data = await fetchBatchMatchSummary(routeBatchId);
        } else if (matchId) {
          const savedMatch = await fetchMatchSummary(matchId);
          data = savedMatch || liveResult;
        } else if (!liveResult) {
          data = await fetchLatestMatch();
        }

        if (!active) return;
        setResult(data);
        setError(null);
      } catch (error) {
        if (!active) return;
        setError(error.message);
      }
      setLoading(false);
    }

    loadSummary();
    return () => {
      active = false;
    };
  }, [routeBatchId, matchId, liveResult]);

  function scrollToHighlights() {
    page.current?.scrollTo({ y: highlightsSection.current, animated: true });
  }

  // The measurements can change when a written summary finishes loading.
  function rememberHighlights(event) {
    highlightsSection.current = event.nativeEvent.layout.y;
    if (watchFirst.current) {
      watchFirst.current = false;
      requestAnimationFrame(scrollToHighlights);
    }
  }

  if (loading) {
    return (
      <View style={styles.messagePage}>
        <ActivityIndicator size="large" color={AppColors.primary} />
        <Label style={styles.muted}>Loading match data...</Label>
      </View>
    );
  }

  if (error || !result) {
    return (
      <View style={styles.messagePage}>
        <Icon name="alert-circle" color="#bdbdbd" size={56} />
        <Label style={styles.title}>No Match Data Found</Label>
        <Label style={styles.muted}>
          {error || 'No match data available. Please upload and process a match first.'}
        </Label>
        <Pressable accessibilityRole="button" style={styles.upload} onPress={() => navigate('/upload')}>
          <Label style={styles.bold}>Upload a Match</Label>
        </Pressable>
        <Pressable accessibilityRole="button" style={styles.home} onPress={() => navigate('/home')}>
          <Label style={styles.homeText}>Go Home</Label>
        </Pressable>
      </View>
    );
  }

  // 2. Prepare the selected team's results.
  const matchData = result;
  const savedMatchId = matchData.match?.matchId || matchData.match_id || matchData.matchId;
  const batchId = routeBatchId || matchData.batchId;
  // Use the same filter in one place at a time.
  const showChips = flags.summary_team_filter && flags.summary_team_chips;
  let team = '';
  if (flags.summary_team_filter) team = selectedTeam;

  let backLabel = 'Home';
  if (batchId) backLabel = 'Match history';

  let backPage = '/home';
  if (location.state?.fromFavorites) {
    backPage = '/favorites';
    backLabel = 'Favorites';
  }
  else if (batchId) backPage = '/predictions';

  function openHighlights() {
    if (batchId || team) {
      scrollToHighlights();
    } else {
      navigate('/highlights', { state: { matchId: savedMatchId || stateMatchId } });
    }
  }

  let players = matchData.players || [];
  if (team && matchData.score_sheet) {
    const selectedName = team.trim().toLowerCase();
    players = players.filter(player => player.team_name?.trim().toLowerCase() === selectedName);
  }

  const teamNames = getTeamNames(matchData, liveResult, location.state);
  const filterNames = ['', ...teamNames]; // An empty name means All Teams.

  // Count only this team's goals and fouls. The scoreboard always shows both teams.
  const allEvents = (matchData.events || []).filter(isEventVisible);
  const events = eventsForTeam(allEvents, team);
  const { goalCount, foulCount } = countGoalsAndFouls(events);
  let goals = goalCount + ' goals';
  let fouls = foulCount + ' fouls';
  if (goalCount === 1) goals = '1 goal';
  if (foulCount === 1) fouls = '1 foul';

  // Edit the sentence above the passes here.
  let summaryText = 'This match includes ' + goals + ' and ' + fouls + '.';
  if (team) summaryText = <><Label style={styles.bold}>{team}</Label> · {goals} · {fouls}</>;

  // A paragraph needs a batch ID or a saved match ID that agrees with History.
  const sameMatch = !stateMatchId || String(savedMatchId) === String(stateMatchId);
  let showWrittenSummary = false;
  if (batchId || (savedMatchId && sameMatch)) showWrittenSummary = true;

  function renderScorer(player, index) {
    const teamName = player.team_name || 'Team unavailable';
    let shirt = 'Shirt number unavailable';
    if (player.jersey_number != null) shirt = '#' + player.jersey_number;
    let name = player.player_name || player.candidate_player_name || 'Name not in roster';
    if (player.unconfirmed) name += ' (unconfirmed)';

    return (
      <View key={index} style={styles.scorer}>
        {!!player.player_image && (
          <Image source={{ uri: resolveVideoUrl(player.player_image) }} accessibilityLabel="Detected scorer"
            style={styles.photo} resizeMode="contain" />
        )}
        <Label>{teamName} — {shirt} — {name}</Label>
      </View>
    );
  }

  return (
    <View style={styles.page}>
      <View style={styles.header}>
        <Pressable accessibilityRole="button" accessibilityLabel={backLabel}
          style={styles.circle} onPress={() => navigate(backPage)}>
          <Icon name="chevron-left" size={20} color={AppColors.textPrimary} />
        </Pressable>
        <Label style={styles.title}>AI Match Summary</Label>
        <Pressable accessibilityRole="button" accessibilityLabel="Open match highlights"
          style={styles.circle} onPress={openHighlights}>
          <Icon name="play" size={20} color={AppColors.primary} />
        </Pressable>
      </View>

      <ScrollView ref={page} contentContainerStyle={styles.content}>
        <Scoreboard match={matchData} teamNames={teamNames} team={team} onSelectTeam={setSelectedTeam} />
        <View style={styles.insight}>
          <View style={styles.insightHeader}>
            <View style={styles.row}>
              <Icon name="star" size={22} color={AppColors.primary} />
              <Label style={styles.heading}>MATCH SUMMARY</Label>
            </View>
            {showChips && (
              <View style={styles.chips} accessibilityLabel="Filter match results by team">
                {filterNames.map((name, index) => (
                  <Pressable key={index} accessibilityRole="button" accessibilityState={{ selected: team === name }}
                    style={[styles.chip, team === name && styles.selected]} onPress={() => setSelectedTeam(name)}>
                    <Label style={styles.chipText}>{name || 'All Teams'}</Label>
                  </Pressable>
                ))}
              </View>
            )}
          </View>
          <Label style={styles.text} accessibilityLiveRegion="polite">{summaryText}</Label>
          <PassDetails match={matchData} teamNames={teamNames} team={team} />
          {showWrittenSummary && <WrittenSummary match={matchData} batchId={batchId} team={team} />}
        </View>
        {!!matchData.score_sheet && (
          <View style={styles.scorers}>
            <Label style={styles.title}>Detected scorers</Label>
            {players.length === 0 && <Label>No scorer identities were confirmed.</Label>}
            {players.map(renderScorer)}
          </View>
        )}
        <View onLayout={rememberHighlights}>
          <MatchHighlights match={matchData} team={team} />
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: AppColors.backgroundLight },
  content: { paddingBottom: 20 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 16 },
  circle: {
    width: 42, height: 42, borderRadius: 21, backgroundColor: 'white',
    alignItems: 'center', justifyContent: 'center', elevation: 2,
  },
  title: { fontWeight: '700', fontSize: 18, textAlign: 'center', flexShrink: 1 },
  bold: { fontWeight: '700' },
  messagePage: {
    flex: 1, alignItems: 'center', justifyContent: 'center', gap: 14, padding: 24,
    backgroundColor: AppColors.backgroundLight,
  },
  muted: { color: '#757575', fontSize: 14, maxWidth: 280, textAlign: 'center' },
  upload: { paddingVertical: 12, paddingHorizontal: 32, borderRadius: 24, backgroundColor: AppColors.primary },
  home: { paddingVertical: 11, paddingHorizontal: 32, borderRadius: 24, borderWidth: 1, borderColor: AppColors.primary },
  homeText: { color: '#11632b', fontSize: 14 },
  insight: {
    marginHorizontal: 16, padding: 18, backgroundColor: AppColors.primary + '0D',
    borderRadius: 16, borderWidth: 1, borderColor: AppColors.primary + '33',
  },
  insightHeader: {
    flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center',
    justifyContent: 'space-between', gap: 10, marginBottom: 12,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  heading: { fontSize: 14, fontWeight: '700', letterSpacing: 1, color: AppColors.primary },
  chips: { flexDirection: 'row', flexWrap: 'wrap', maxWidth: '100%', gap: 6 },
  chip: {
    borderWidth: 1, borderColor: '#c9dfcf', borderRadius: 24, paddingVertical: 9,
    paddingHorizontal: 10, maxWidth: '100%', backgroundColor: 'white',
  },
  chipText: { fontSize: 13, textAlign: 'center', fontWeight: '600' },
  selected: { backgroundColor: AppColors.primary, borderColor: AppColors.primary },
  text: { fontSize: 15, lineHeight: 23 },
  scorers: { alignItems: 'flex-start', padding: 16, gap: 12 },
  scorer: { gap: 8, marginBottom: 12 },
  photo: { width: 100, height: 140 },
});
