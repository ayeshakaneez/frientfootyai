import { useState } from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useNavigate, useOutletContext } from '../navigation';
import { Icon, Label, confirmAction, notify } from '../ui';
import { AppColors } from '../theme';
import { deleteMatch } from '../services/api';
import {
  countGoalsAndFouls, getHistoryEvents, goalOrFoulDetails, isEventVisible, unassignedGoalNotice,
} from '../services/eventVisibility';
import { searchName } from '../services/performance';
import MatchEvents, { FouledPlayer } from './MatchEvents';

// MatchList gives this component one saved match or one combined upload.
export default function MatchCard({ match, home, favoritesOnly, favorites, onDeleted, showEvents }) {
  const navigate = useNavigate();
  const flags = useOutletContext();
  const [deleting, setDeleting] = useState(false);
  const { width } = useWindowDimensions();
  const small = width <= 480;
  const compactLinks = width <= 520;
  const linkStyle = [styles.link, compactLinks && styles.compactLink];
  const textStyle = [styles.linkText, compactLinks && styles.compactText];

  // One video sends its ID in state. A combined match uses its batch URL.
  let summaryPage = '/summary';
  let summaryData = { matchId: match.matchId || match.M_id, fromFavorites: favoritesOnly };
  if (match.batchId) {
    summaryPage = '/summary/batch/' + encodeURIComponent(match.batchId);
    summaryData = { fromFavorites: favoritesOnly };
  }
  let cardState = summaryData;
  if (home) {
    cardState = { matchId: match.matchId || match.M_id };
    if (match.batchId) cardState = null;
  }

  function openSummary() {
    navigate(summaryPage, { state: cardState });
  }

  function openHighlights() {
    // The receiving screen reads these IDs from location.state.
    const ids = { matchId: match.matchId, batchId: match.batchId };
    navigate('/highlights', { state: ids });
  }

  // Home uses the date from the card. History formats it for this computer.
  let date = 'Unknown date';
  if (home) date = match.matchDate || match.M_date || 'Recent';
  else if (match.matchDate) date = new Date(match.matchDate).toLocaleDateString();

  const firstTeam = match.teams?.[0]?.teamName || 'Team A';
  const secondTeam = match.teams?.[1]?.teamName || 'Team B';
  const title = firstTeam + ' vs ' + secondTeam;
  let deleteLabel = title;
  if (match.matchDate) deleteLabel += ' · ' + new Date(match.matchDate).toLocaleString();

  const saved = favorites.isFavorite(match);
  const saving = favorites.saving || favorites.status === 'loading';
  let favoriteLabel = 'Favorite';
  let favoriteHint = 'Add to Favorites';
  if (saved) {
    favoriteLabel = 'Favorited';
    favoriteHint = 'Remove from Favorites';
  }
  let pressed = saved;
  if (favoritesOnly) {
    favoriteLabel = 'Remove';
    pressed = undefined;
  }

  function toggleFavorite() {
    if (favorites.status === 'signin') return navigate('/signin');
    if (favorites.status === 'error') return navigate('/favorites');

    // The Favorites page can only remove a star. Home and History can add one too.
    const addToFavorites = !favoritesOnly && !saved;
    favorites.setFavorite(match, addToFavorites);
  }

  async function handleDelete() {
    if (deleting) return;
    let details = 'This permanently deletes the saved score and events for this match.';
    if (match.batchId) {
      details = 'This permanently deletes the saved results for all included clips in this match.';
    }
    const confirmed = await confirmAction('Delete ' + deleteLabel + '?', details + ' Video files are kept.');
    if (!confirmed) return;

    setDeleting(true);
    try {
      await deleteMatch(match);
      onDeleted(match);
    } catch (error) {
      notify('Could not delete this match', error.message);
    } finally {
      setDeleting(false);
    }
  }

  let deleteText = 'Delete';
  if (deleting) deleteText = 'Deleting…';

  return (
    <View style={styles.card}>
      <View style={[styles.header, home && styles.homeHeader]}>
        <Pressable onPress={openSummary} style={styles.badge} accessibilityRole="link" hitSlop={4}>
          <Icon name="star" size={12} color={AppColors.primary} />
          <Label style={[styles.badgeText, home && styles.homeBadge]}>AI Analyzed</Label>
        </Pressable>
        <View style={[styles.actions, small && styles.smallActions]}>
          <Pressable onPress={openSummary} style={small ? styles.dateLine : styles.wideDate} accessibilityRole="link">
            <Label style={[styles.date, home && styles.homeDate]}>{date}</Label>
          </Pressable>
          {favorites.enabled && (
            <Pressable accessibilityRole="button" accessibilityLabel={favoriteLabel + ' ' + title}
              accessibilityHint={favoriteHint}
              accessibilityState={{ selected: pressed, disabled: !!saving }}
              onPress={toggleFavorite} disabled={saving}
              style={[styles.action, styles.favorite, saved && !favoritesOnly && styles.saved,
                small && !favoritesOnly && styles.iconOnly, saving && styles.disabled]}>
              {saved ? <Text style={styles.filledStar}>★</Text> : <Icon name="star" size={16} color="#a96700" />}
              {(!small || favoritesOnly) && <Label style={styles.favoriteText}>{favoriteLabel}</Label>}
            </Pressable>
          )}
          {flags.delete_match && !favoritesOnly && (
            <Pressable accessibilityRole="button" accessibilityLabel={'Delete ' + deleteLabel}
              disabled={deleting} onPress={handleDelete} style={[styles.action, styles.delete, deleting && styles.disabled]}>
              <Icon name="trash-2" size={16} color="#a32323" />
              <Label style={styles.deleteText}>{deleteText}</Label>
            </Pressable>
          )}
        </View>
      </View>

      {/* The video controls and action buttons sit outside the tappable score. */}
      <Pressable accessibilityRole="link" accessibilityHint={'Open summary for ' + title} onPress={openSummary}>
        <CardScore match={match} home={home} />
        {home ? <HomePreview match={match} /> : <HistoryPreview match={match} />}
      </Pressable>

      {/* Add a button beside Show events here. */}
      <View style={[styles.links, compactLinks && styles.compactLinks]}>
        <Pressable accessibilityRole="link" onPress={openSummary} style={linkStyle}>
          <Label style={textStyle}>View full summary</Label>
        </Pressable>
        {!home && (
          <>
            <Pressable accessibilityRole="link" onPress={() => navigate('/home')} style={linkStyle}>
              <Label style={textStyle}>Home</Label>
            </Pressable>
            <Pressable accessibilityRole="button" onPress={openHighlights} style={linkStyle}>
              <Label style={textStyle}>Show Highlights</Label>
            </Pressable>
            {/* Uncomment to open each team's record. */}
            {/* <PerformanceButton match={match} /> */}
          </>
        )}
        {showEvents && <MatchEvents match={match} />}
      </View>
    </View>
  );
}

// Without a match the header opens Performance. Each card can also link to its two team records.
export function PerformanceButton({ match }) {
  const flags = useOutletContext();
  const navigate = useNavigate();
  const { width } = useWindowDimensions();
  if (!match) {
    if (!flags.player_performance && !flags.team_performance) return null;
    return (
      <Pressable accessibilityRole="link" onPress={() => navigate('/performance')}
        style={[styles.performance, width <= 400 && styles.smallPerformance]}>
        <Label style={[styles.linkText, width <= 400 && styles.smallPerformanceText]}>Performance</Label>
      </Pressable>
    );
  }

  if (!flags.team_performance) return null;
  const links = [];
  for (const team of match.teams || []) {
    const name = team.teamName || team.T_name;
    if (!name) continue;
    const id = team.teamId ?? searchName(name);
    const page = '/performance?team=&id=' + encodeURIComponent(id);
    links.push(
      <Pressable key={id} accessibilityRole="link" onPress={() => navigate(page)}
        style={[styles.link, width <= 520 && styles.compactLink]}>
        <Label style={[styles.linkText, width <= 520 && styles.compactText]}>{name} performance</Label>
      </Pressable>
    );
  }
  return links;
}

// Home uses smaller badges and omits the location.
export function CardScore({ match, home = false }) {
  const notice = unassignedGoalNotice(match);
  let location = match.location || '';
  if (location === 'Uploaded videos') location = 'Uploaded video';

  function teamBadge(index) {
    const team = match.teams?.[index];
    let name = team?.teamName;
    if (!name && home) name = team?.T_name;
    if (!name) name = index === 0 ? 'Team A' : 'Team B';

    return (
      <View style={[styles.team, home && styles.homeTeam]}>
        <View style={[styles.logo, home && styles.homeLogo, index === 1 && styles.away]}>
          <Icon name="shield" size={home ? 20 : 28} color={index === 0 ? AppColors.primary : '#9e9e9e'} />
        </View>
        <Label style={[styles.teamName, home && styles.homeName]}>{name}</Label>
      </View>
    );
  }

  return (
    <View style={[styles.teams, home && styles.homeTeams]}>
      {teamBadge(0)}
      <View style={styles.scoreSection}>
        {!!notice && <Label style={styles.notice}>{notice}</Label>}
        {!notice && (
          <Label numberOfLines={1} adjustsFontSizeToFit style={[styles.score, home && styles.homeScore]}>
            {match.play?.[0]?.score ?? 0}
            <Label style={[styles.dash, home && styles.homeDash]}> – </Label>
            {match.play?.[1]?.score ?? 0}
          </Label>
        )}
        {!home && <Label style={styles.location}>{location}</Label>}
      </View>
      {teamBadge(1)}
    </View>
  );
}

function eventCountText(count, label) {
  if (count === 1) return '1 ' + label;
  return count + ' ' + label + 's';
}

function HistoryPreview({ match }) {
  const groups = getHistoryEvents(match);
  const goalText = eventCountText(groups.Goals.length, 'goal');
  const foulText = eventCountText(groups.Fouls.length, 'foul');
  return (
    <View style={styles.eventsRow}>
      <View style={styles.eventChip}>
        <Icon name="play-circle" size={14} color={AppColors.primary} />
        <Label style={styles.eventCount}>{match.eventCount || 0} events detected</Label>
      </View>
      <Label style={styles.eventCount}>{goalText} · {foulText}</Label>
    </View>
  );
}

function HomePreview({ match }) {
  const eventsPerCard = 4;
  const events = (match.events || []).filter(isEventVisible);
  if (events.length === 0) return null;
  const previewEvents = events.slice(0, eventsPerCard);
  const remainingEvents = events.length - previewEvents.length;
  const { goalCount, foulCount } = countGoalsAndFouls(events);

  function renderEvent(event, index) {
    const eventType = event.eventType || event.Event_type || event.event || event.type || '';
    const details = goalOrFoulDetails(event, match.occurBy);
    const fouledPlayer = details?.fouledPlayer;
    let eventName = event.eventName || event.Event_name || eventType.replace(/_/g, ' ');
    let description = event.description || event.Description;
    if (details) {
      eventName = details.label;
      description = details.player + ' · ' + details.team;
    }
    return (
      <View key={event.eventId || event.E_id || index} style={styles.event}>
        <Label style={styles.eventName}>{eventName}</Label>
        {!!description && <Label style={styles.description}>{description}</Label>}
        <FouledPlayer player={fouledPlayer} />
      </View>
    );
  }

  return (
    <View style={styles.preview}>
      <View style={styles.chips}>
        {goalCount > 0 && <Label style={[styles.chip, styles.goals]}>{eventCountText(goalCount, 'Goal')}</Label>}
        {foulCount > 0 && <Label style={[styles.chip, styles.fouls]}>{eventCountText(foulCount, 'Foul')}</Label>}
        <Label style={[styles.chip, styles.total]}>{events.length} Total</Label>
      </View>
      <Label style={styles.eventsTitle}>EVENTS</Label>
      {previewEvents.map(renderEvent)}
      {remainingEvents > 0 && <Label style={styles.more}>+{remainingEvents} more events</Label>}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: 'white', borderRadius: 20, marginBottom: 16, overflow: 'hidden',
    shadowColor: '#000', shadowOpacity: 0.06, shadowRadius: 12, shadowOffset: { width: 0, height: 4 },
    elevation: 2,
  },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8,
    paddingTop: 16, paddingBottom: 8, paddingHorizontal: 16,
  },
  homeHeader: { paddingTop: 14, paddingHorizontal: 12 },
  badge: {
    flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 4,
    paddingHorizontal: 10, backgroundColor: '#13ec371a', borderRadius: 12,
  },
  badgeText: { color: AppColors.primary, fontWeight: '700', fontSize: 11 },
  homeBadge: { fontSize: 10 },
  actions: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', columnGap: 12, rowGap: 4 },
  smallActions: { columnGap: 6 },
  dateLine: { width: '100%' },
  wideDate: { flexShrink: 1 },
  date: { color: '#9e9e9e', fontSize: 12, textAlign: 'right' },
  homeDate: { fontSize: 11 },
  action: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5,
    minHeight: 40, paddingVertical: 8, paddingHorizontal: 11, borderRadius: 10,
  },
  favorite: { backgroundColor: '#fff8e5' },
  saved: { backgroundColor: '#ffedb0' },
  iconOnly: { minWidth: 40, paddingHorizontal: 8 },
  favoriteText: { fontSize: 12, fontWeight: '600', color: '#875000' },
  filledStar: { color: '#a96700', fontSize: 18, lineHeight: 21 },
  delete: { backgroundColor: '#fff1f1' },
  deleteText: { fontSize: 12, fontWeight: '600', color: '#a32323' },
  disabled: { opacity: 0.65 },

  // Score and team names.
  teams: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingVertical: 16 },
  homeTeams: { paddingTop: 8, paddingBottom: 12 },
  team: { alignItems: 'center', width: 80, maxWidth: '31%' },
  homeTeam: { width: 70 },
  logo: {
    alignItems: 'center', justifyContent: 'center', width: 56, height: 56, borderRadius: 28,
    marginBottom: 8, backgroundColor: '#f5f5f5',
  },
  homeLogo: { width: 44, height: 44, marginBottom: 6 },
  away: { opacity: 0.6 },
  teamName: { textAlign: 'center', fontWeight: '600', fontSize: 13 },
  homeName: { fontSize: 12 },
  scoreSection: { flex: 1, minWidth: 0, alignItems: 'center' },
  notice: { fontSize: 14, fontWeight: '600', textAlign: 'center' },
  score: { fontSize: 32, fontWeight: '800', textAlign: 'center', maxWidth: '100%' },
  homeScore: { fontSize: 28 },
  dash: { color: '#bdbdbd', fontWeight: '400', fontSize: 24 },
  homeDash: { fontSize: 20 },
  location: { textAlign: 'center', fontSize: 10, color: '#bdbdbd', marginTop: 4 },

  // Match History and the Home preview.
  eventsRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6,
    paddingTop: 12, paddingBottom: 16, paddingHorizontal: 16, borderTopWidth: 1, borderTopColor: '#f5f5f5',
  },
  eventChip: {
    flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#13ec370d',
    paddingVertical: 6, paddingHorizontal: 12, borderRadius: 20,
  },
  eventCount: { fontSize: 12, fontWeight: '500', color: AppColors.primary },
  preview: { paddingHorizontal: 16, paddingBottom: 12 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingBottom: 12 },
  chip: { fontSize: 11, fontWeight: '600', borderWidth: 1, borderRadius: 20, paddingVertical: 4, paddingHorizontal: 10 },
  goals: { backgroundColor: '#13ec370d', borderColor: '#13ec371a', color: AppColors.primary },
  fouls: { backgroundColor: '#fff8e1', borderColor: '#ffc10733', color: '#f57f17' },
  total: { backgroundColor: '#f5f5f5', borderColor: '#e0e0e0', color: '#757575' },
  eventsTitle: { color: '#bdbdbd', fontSize: 10, fontWeight: '700', letterSpacing: 1.5, marginBottom: 8 },
  event: { borderBottomWidth: 1, borderBottomColor: '#f5f5f5', paddingVertical: 6 },
  eventName: { fontSize: 13, fontWeight: '600' },
  description: { fontSize: 11, color: '#9e9e9e', marginTop: 2 },
  more: { textAlign: 'center', color: AppColors.primary, fontSize: 11, fontWeight: '600', marginTop: 6 },

  // On phones, two actions fit on each row. A final action can fill the row.
  links: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', flexWrap: 'wrap',
    rowGap: 8, columnGap: 16, padding: 12, paddingHorizontal: 16, borderTopWidth: 1, borderTopColor: '#edf1ed',
  },
  compactLinks: { columnGap: 8, paddingHorizontal: 12 },
  link: { alignItems: 'center', justifyContent: 'center', minHeight: 38 },
  compactLink: { flexBasis: '47%', flexGrow: 1, minHeight: 44, padding: 6, borderRadius: 12, backgroundColor: '#edf5ef' },
  linkText: { color: '#17612c', fontSize: 14, fontWeight: '600', textAlign: 'center' },
  compactText: { fontSize: 13 },
  performance: { borderColor: '#b4dec1', borderWidth: 1, borderRadius: 24, paddingVertical: 9, paddingHorizontal: 15, backgroundColor: '#f0faf2' },
  smallPerformance: { paddingHorizontal: 9 },
  smallPerformanceText: { fontSize: 12 },
});

