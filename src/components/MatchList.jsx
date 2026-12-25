import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useNavigate, useOutletContext } from '../navigation';
import { fetchAllMatches } from '../services/api';
import useFavorites from '../services/favorites';
import { AppColors } from '../theme';
import { Icon, Label } from '../ui';
import MatchCard, { PerformanceButton } from './MatchCard';
import MatchTotals from './MatchTotals';

// Home requests five compact cards. Predictions and Favorites use the full page.
export default function MatchList({
  limit,
  home = false,
  favoritesOnly = false,
  showEvents = !home,
  page = false,
}) {
  // 1. Logic
  const navigate = useNavigate();
  const flags = useOutletContext();
  const favorites = useFavorites(flags);
  // History and Favorites use the same match list. Only the visible cards change.
  const [savedMatches, setSavedMatches] = useState([]);
  const [status, setStatus] = useState('loading');

  // Ask api.js for the saved matches on the first visit and on Try Again.
  useEffect(() => {
    if (status !== 'loading') return;
    // Ignore a late reply after leaving this screen.
    let active = true;

    async function loadMatches() {
      try {
        const data = await fetchAllMatches();
        if (!active) return;
        setSavedMatches(data || []);
        setStatus('ready');
      } catch (error) {
        if (!active) return;
        console.error('Error loading matches:', error);
        setStatus('error');
      }
    }

    loadMatches();
    return () => {
      active = false;
    };
  }, [status]);

  function removeCard(deletedMatch) {
    setSavedMatches(current => current.filter(match => match !== deletedMatch));
    favorites.forgetDeleted(deletedMatch);
  }

  if (favoritesOnly) {
    if (favorites.enabled === false || flags.loadFailed) {
      return <FavoritesMessage title="Favorites unavailable" />;
    }
    if (favorites.status === 'signin') {
      return <FavoritesMessage title="Sign in to see your favorites" signIn />;
    }
    if (favorites.status === 'error') {
      return <FavoritesMessage title="Could not load favorites" retry />;
    }
  }

  const loadingFavorites = favoritesOnly && (!favorites.enabled || favorites.status === 'loading');
  if (home && status === 'loading') return <Message home title="Loading matches..." />;
  if (status === 'loading' || loadingFavorites) {
    return (
      <View style={styles.empty}>
        <ActivityIndicator color={AppColors.primary} size="large" />
        <Label>Loading matches...</Label>
      </View>
    );
  }
  if (status === 'error') {
    return <Message title="Failed to load matches" detail="Make sure the Footy AI API is running" action="Try Again" onPress={() => setStatus('loading')} />;
  }
  let title = 'Match History';
  let backPage = '/home';
  let matches = savedMatches;
  if (favoritesOnly) {
    title = 'Favorites';
    backPage = '/predictions';
    matches = savedMatches.filter(favorites.isFavorite);
  }

  if (limit != null) matches = matches.slice(0, limit);

  if (!matches.length) {
    if (home) return <Message home title="No recent matches" detail="Upload a match to get started" />;
    if (favoritesOnly) return <FavoritesMessage title="No favorites yet" empty />;
    return <Message title="No matches analyzed yet" detail="Upload a match video and let AI analyze the key moments, events, and tactical patterns."
      action="Upload Match Video" onPress={() => navigate('/upload')} />;
  }

  // 2. Give each card one match from the list.
  const cards = [];
  for (const match of matches) {
    cards.push(
      <MatchCard
        key={match.batchId || match.matchId || match.M_id}
        match={match}
        home={home}
        favoritesOnly={favoritesOnly}
        favorites={favorites}
        onDeleted={removeCard}
        showEvents={showEvents}
      />
    );
  }

  if (!page) return <View style={styles.cards}>{cards}</View>;

  const showPerformance = flags.player_performance || flags.team_performance;
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <View style={styles.header}>
        <Pressable onPress={() => navigate(backPage)} accessibilityRole="button" accessibilityLabel="Back" style={styles.back}>
          <Icon name="chevron-left" size={22} />
        </Pressable>
        <Label style={styles.title}>{title}</Label>
        {showPerformance ? <PerformanceButton /> : <View style={styles.spacer} />}
      </View>
      {/* To count goals and fouls use <MatchTotals matches={matches} /> */}
      <MatchTotals matches={matches} statsBar />
      <View style={styles.cards}>{cards}</View>
    </ScrollView>
  );
}

function FavoritesMessage({ title, signIn, retry, empty }) {
  const navigate = useNavigate();
  let action = 'View Match History';
  let onPress = () => navigate('/predictions');
  if (signIn) {
    action = 'Sign In';
    onPress = () => navigate('/signin');
  } else if (retry) {
    action = 'Try Again';
    onPress = () => navigate('/favorites', { replace: true, state: { retry: Date.now() } });
  }
  let detail = '';
  if (empty) detail = 'Tap the star on a match in Home or Match History to save it here.';
  return <Message title={title} detail={detail} action={action} onPress={onPress} />;
}

function Message({ title, detail, action, onPress, home }) {
  return (
    <View style={[styles.empty, home && styles.preview]}>
      <Label style={[styles.title, home && styles.homeTitle]}>{title}</Label>
      {!!detail && <Label style={styles.detail}>{detail}</Label>}
      {!!action && <Pressable accessibilityRole="button" onPress={onPress} style={styles.button}>
        <Label style={styles.bold}>{action}</Label>
      </Pressable>}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: 16, paddingBottom: 28 },
  spacer: { width: 38 },
  header: { minHeight: 70, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  back: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center', backgroundColor: 'white' },
  title: { textAlign: 'center', fontWeight: 'bold', fontSize: 20, flexShrink: 1 },
  cards: { gap: 14 },
  empty: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', padding: 24, gap: 14 },
  preview: { borderRadius: 16, backgroundColor: '#fff', paddingVertical: 32, gap: 6 },
  homeTitle: { fontSize: 16 },
  detail: { fontSize: 14, color: '#707870', textAlign: 'center', maxWidth: 360 },
  button: { backgroundColor: AppColors.primary, paddingHorizontal: 24, paddingVertical: 14, borderRadius: 14 },
  bold: { fontWeight: 'bold' },
});
