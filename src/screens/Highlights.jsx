import { useEffect, useState } from 'react';
import {
  FlatList, Platform, Pressable, ScrollView, StyleSheet, View, useWindowDimensions,
} from 'react-native';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { useLocation, useNavigate, useOutletContext } from '../navigation';
import { AppColors } from '../theme';
import { Clip, Icon, Label, notify } from '../ui';
import { fetchHighlights, fetchHomeHighlights, resolveVideoUrl } from '../services/api';
import { isEventVisible } from '../services/eventVisibility';
import { FouledPlayer } from '../components/MatchEvents';

function playerLine(highlight, includeTime = false) {
  const parts = [];
  if (highlight.player) parts.push(highlight.player);
  if (highlight.team) parts.push(highlight.team);
  if (includeTime && highlight.time) parts.push(highlight.time);
  return parts.join(' · ');
}

// History passes IDs. Home opens the same URL without an ID.
export function MatchHighlightsList() {
  const navigate = useNavigate();
  const { state, search } = useLocation();
  const flags = useOutletContext();
  const matchId = state?.matchId;
  // Older links pass the batch ID in the URL, for example /highlights?batch=abc123.
  const batchId = state?.batchId || new URLSearchParams(search).get('batch');

  // Changing the key starts a fresh list when the user opens another match.
  if (matchId || batchId) {
    let key = 'match-' + matchId;
    if (batchId) key = 'batch-' + batchId;
    return <SavedHighlights key={key} matchId={matchId} batchId={batchId} />;
  }

  // Edit the Home filters here. Saved matches work with both switches off.
  const chips = [];
  if (flags.all_match_highlights) chips.push('All', 'Goals', 'Fouls');
  if (flags.master_highlights) chips.push('Master Highlights');
  if (chips.length === 0) {
    let message = 'Highlights are turned off.';
    if (flags.loadFailed) message = 'Could not load highlight settings.';
    return (
      <View style={styles.empty}>
        <Label>{message}</Label>
        <Pressable accessibilityRole="button" onPress={() => navigate('/home')}>
          <Label style={styles.link}>Back to Home</Label>
        </Pressable>
      </View>
    );
  }
  return <HomeHighlights key={chips.join('-')} chips={chips} />;
}

function HomeHighlights({ chips }) {
  const navigate = useNavigate();
  const { width } = useWindowDimensions();
  const [selected, setSelected] = useState(chips[0]);
  const [groups, setGroups] = useState(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [failedVideos, setFailedVideos] = useState([]);

  // Download the groups once. Choosing a chip uses the list already in memory.
  useEffect(() => {
    let active = true;
    async function loadVideos() {
      try {
        const videos = await fetchHomeHighlights();
        if (active) setGroups(videos);
      } catch {
        if (active) setError(true);
      }
    }
    loadVideos();
    return () => { active = false; };
  }, [attempt]);

  function tryAgain() {
    setError(false);
    setAttempt(attempt + 1);
  }

  const columns = width >= 740 ? 2 : 1;
  let chipWidth;
  if (width <= 520) chipWidth = chips.length === 4 ? styles.pair : styles.equal;
  const videos = groups?.[selected] || [];
  let videoCount = videos.length + ' videos';
  if (videos.length === 1) videoCount = '1 video';
  if (videos.length === 0) videoCount = 'No videos available for this filter.';

  function chooseFilter(chip) {
    setSelected(chip);
    // Keep an error only while its video stays on screen.
    if (!groups) return;
    const nextVideos = groups[chip];
    setFailedVideos(previous => previous.filter(video => nextVideos.includes(video)));
  }

  // Home shows the two team names above each video.
  function renderVideo(video) {
    const { match, details, videoPath } = video;
    const first = match.teams?.[0]?.teamName || 'Team A';
    const second = match.teams?.[1]?.teamName || 'Team B';
    const title = first + ' vs ' + second;
    let label = 'Master Highlights';
    if (details) label = details.label;
    const failed = failedVideos.includes(video);

    return (
      <View style={[styles.homeCard, columns === 2 && styles.half]}>
        <View style={styles.homeHeading}>
          <Label style={styles.bold}>{title}</Label>
          {!!match.matchDate && <Label style={styles.date}>{new Date(match.matchDate).toLocaleDateString()}</Label>}
        </View>
        <Label style={styles.line}>
          <Label style={styles.bold}>{label}</Label>
          {details ? ' · ' + details.player + ' · ' + details.team : ''}
        </Label>
        <FouledPlayer player={details?.fouledPlayer} />
        {failed ? (
          <Label>Video unavailable.</Label>
        ) : (
          <View style={styles.video}>
            <Clip src={videoPath} title={title + ' ' + label}
              onError={() => setFailedVideos(previous => [...previous, video])} />
          </View>
        )}
      </View>
    );
  }

  return (
    <View style={[styles.page, styles.homePage]}>
      <View style={styles.header}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back to Home"
          style={styles.circle} onPress={() => navigate('/home')}>
          <Icon name="chevron-left" size={20} color={AppColors.textPrimary} />
        </Pressable>
        <Label style={styles.title}>Highlights</Label>
        <View style={styles.spacer} />
      </View>
      <View style={styles.filters} accessibilityLabel="Filter highlights">
        {chips.map(chip => (
          <Pressable key={chip} accessibilityRole="button" accessibilityState={{ selected: chip === selected }}
            onPress={() => chooseFilter(chip)} style={[styles.chip, chipWidth, selected === chip && styles.selected]}>
            <Label style={styles.chipText}>{chip}</Label>
          </Pressable>
        ))}
      </View>
      {error && (
        <View style={styles.empty}>
          <Label accessibilityRole="alert">Could not load highlights.</Label>
          <Pressable accessibilityRole="button" onPress={tryAgain}>
            <Label style={styles.link}>Try again</Label>
          </Pressable>
        </View>
      )}
      {!error && (
        <FlatList key={columns} numColumns={columns} data={videos} renderItem={({ item }) => renderVideo(item)}
          keyExtractor={video => video.videoPath + '-' + (video.event?.eventId ?? 'reel')}
          ListHeaderComponent={<Label style={styles.count} accessibilityLiveRegion="polite">
            {groups ? videoCount : 'Loading highlights…'}
          </Label>}
          columnWrapperStyle={columns === 2 ? styles.twoColumns : undefined}
          contentContainerStyle={styles.homeList} initialNumToRender={4} windowSize={5} />
      )}
    </View>
  );
}

// One saved match or the combined result of several videos.
function SavedHighlights({ matchId, batchId }) {
  const navigate = useNavigate();
  const [highlights, setHighlights] = useState(null);

  useEffect(() => {
    let active = true;
    async function loadHighlights() {
      try {
        const items = await fetchHighlights(matchId, batchId);
        const visibleHighlights = [];
        for (const item of items) {
          if (!isEventVisible(item)) continue;
          const type = item.type.charAt(0).toUpperCase() + item.type.slice(1);
          visibleHighlights.push({ ...item, type });
        }
        // Edit the display order of this match's videos here.
        if (active) setHighlights(visibleHighlights);
      } catch {
        if (active) setHighlights([]);
      }
    }
    loadHighlights();
    return () => { active = false; };
  }, [matchId, batchId]);

  function openDetail(highlight) {
    navigate('/expanded', { state: { highlight, highlights } });
  }

  const loading = highlights === null;

  // Click a match clip to open its detail page.
  function renderHighlight(highlight) {
    const eventName = highlight.type || 'Event';
    let time = '';
    if (highlight.time && highlight.time !== '—') time = '– ' + highlight.time;

    const showPlayer = highlight.player && highlight.player !== highlight.type;

    return (
      <View style={styles.card}>
        <Pressable accessibilityRole="button" onPress={() => openDetail(highlight)} style={styles.row}>
          <View style={styles.cardTitle}>
            <Label style={styles.bold}>{eventName} {time}</Label>
            {!!showPlayer && (
              <Label style={styles.player}>{playerLine(highlight)}</Label>
            )}
            <FouledPlayer player={highlight.fouledPlayer} />
          </View>
          <Icon name="chevron-right" size={20} color="#bdbdbd" />
        </Pressable>
        {!!highlight.videoPath && (
          <View style={styles.video}>
            <Clip src={highlight.videoPath} title={eventName + ' ' + time} />
          </View>
        )}
        {!!highlight.description && (
          <Pressable accessibilityRole="button" style={styles.summary} onPress={() => openDetail(highlight)}>
            <View style={styles.row}>
              <Icon name="star" size={14} color={AppColors.primary} />
              <Label style={styles.summaryTitle}>AI SUMMARY</Label>
            </View>
            <Label style={styles.summaryText}>{highlight.description}</Label>
          </Pressable>
        )}
      </View>
    );
  }

  return (
    <View style={styles.page}>
      <View style={styles.header}>
        <Pressable style={styles.circle} accessibilityRole="button" accessibilityLabel="Upload video"
          onPress={() => navigate('/upload')}>
          <Icon name="plus-circle" size={27} color={AppColors.textPrimary} />
        </Pressable>
        <Label style={styles.title}>Match Highlights</Label>
        <Pressable style={styles.circle} accessibilityRole="button" accessibilityLabel="Home"
          onPress={() => navigate('/home')}>
          <Icon name="home" size={27} color={AppColors.textPrimary} />
        </Pressable>
      </View>
      <FlatList data={highlights || []} renderItem={({ item }) => renderHighlight(item)} keyExtractor={item => String(item.id)}
        style={styles.list} contentContainerStyle={styles.listContent} initialNumToRender={3} windowSize={5}
        ListHeaderComponent={
          <View style={styles.badge}>
            <Icon name="star" size={14} color={AppColors.primary} />
            <Label style={styles.summaryTitle}>AI-POWERED • {highlights?.length || 0} EVENTS DETECTED</Label>
          </View>
        }
        ListEmptyComponent={
          <View style={styles.empty}>
            {loading ? <Label style={styles.hint}>Loading highlights from database...</Label> : (
              <>
                <Label style={styles.bold}>No highlights found</Label>
                <Label style={styles.hint}>Upload and analyze a match to see highlights here</Label>
                <Pressable style={styles.upload} accessibilityRole="button" onPress={() => navigate('/upload')}>
                  <Label style={styles.bold}>Upload Video</Label>
                </Pressable>
              </>
            )}
          </View>
        } />
    </View>
  );
}

// The screen receives the chosen highlight and the other clips in this match.
export function ExpandedHighlightView() {
  const navigate = useNavigate();
  const { state } = useLocation();
  const highlight = state?.highlight;
  const [busy, setBusy] = useState(false);

  if (!highlight || !isEventVisible(highlight)) {
    return (
      <View style={styles.empty}>
        <Label>This event is hidden from highlights.</Label>
        <Pressable accessibilityRole="button" onPress={() => navigate('/highlights')}>
          <Label style={styles.link}>Back to highlights</Label>
        </Pressable>
      </View>
    );
  }

  const rawPath = highlight.videoPath || highlight.VideoPath || highlight.annotated_video || highlight.video_path;
  const videoUrl = resolveVideoUrl(rawPath);
  const hasVideo = Boolean(videoUrl);
  const showNotice = Boolean(highlight.scoreNotice);
  const playerDetails = playerLine(highlight, true);
  const related = (state.highlights || []).filter(item => item.id !== highlight.id && isEventVisible(item));
  const homeName = highlight.teamHome || 'Team 1';
  const awayName = highlight.teamAway || 'Team 2';

  // Save and share only when the user chooses one of these actions.
  async function exportClip(share) {
    if (!hasVideo || busy) return;
    setBusy(true);
    const filename = 'Footy-' + String(highlight.id || Date.now()).replace(/[^a-zA-Z0-9_-]/g, '') + '.mp4';
    try {
      if (Platform.OS === 'web') {
        const response = await fetch(videoUrl);
        if (!response.ok) throw new Error('Video unavailable.');
        const blob = await response.blob();
        const file = new globalThis.File([blob], filename, { type: 'video/mp4' });
        if (share && navigator.canShare?.({ files: [file] })) {
          await navigator.share({ files: [file] });
        } else {
          const link = document.createElement('a');
          link.href = URL.createObjectURL(blob);
          link.download = filename;
          link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 30000);
        }
        return;
      }

      const folder = share ? Paths.cache : Paths.document;
      const file = new File(folder, filename);
      await File.downloadFileAsync(videoUrl, file, { idempotent: true });
      if (!share) {
        notify('Clip saved', filename + ' is saved in the app’s Documents folder.');
      } else if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(file.uri, { mimeType: 'video/mp4', dialogTitle: 'Quick Export' });
      } else {
        notify('Sharing unavailable', 'Use Save Clip to save the video on this device.');
      }
    } catch (error) {
      if (error.name !== 'AbortError') notify('Could not export clip', error.message || 'Please try again.');
    } finally {
      setBusy(false);
    }
  }

  function renderScore(name, score) {
    return (
      <View style={styles.scoreBox}>
        <Label style={styles.team}>{name.substring(0, 3).toUpperCase()}</Label>
        <Label style={styles.score}>{score ?? '—'}</Label>
      </View>
    );
  }

  return (
    <ScrollView style={styles.page} contentContainerStyle={styles.detail}>
      <View style={styles.header}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back"
          style={styles.circle} onPress={() => navigate(-1)}>
          <Icon name="chevron-left" size={24} color={AppColors.textPrimary} />
        </Pressable>
        <View style={styles.topCenter}>
          <Label style={styles.detailTitle}>MATCH HIGHLIGHTS</Label>
          <Label style={styles.subtitle}>{homeName} • {awayName}</Label>
        </View>
        <Pressable style={styles.circle} accessibilityRole="button" accessibilityLabel="Share clip"
          disabled={!hasVideo || busy} onPress={() => exportClip(true)}>
          <Icon name="share" size={24} color={AppColors.textPrimary} />
        </Pressable>
      </View>
      <View style={styles.detailVideo}>
        {hasVideo ? (
          <Clip key={videoUrl} src={videoUrl} title={highlight.title || 'Highlight'} />
        ) : (
          <View style={styles.noClip}>
            <Icon name="play" size={48} color="#bbbbbb" />
            <Label style={styles.noClipText}>No clip available for this event</Label>
          </View>
        )}
      </View>
      <View style={styles.event}>
        <View style={styles.information}>
          <View style={styles.insight}>
            <Icon name="star" size={12} color={AppColors.primary} />
            <Label>AI Insight</Label>
          </View>
          <Label style={styles.eventTitle}>{highlight.title || 'Highlight'}</Label>
          <Label style={styles.detailPlayer}>{playerDetails}</Label>
          <FouledPlayer player={highlight.fouledPlayer} />
        </View>
        {showNotice ? (
          <Label style={styles.notice}>{highlight.scoreNotice}</Label>
        ) : (
          <View style={styles.scores}>
            {renderScore(homeName, highlight.scoreHome)}
            <View style={styles.divider} />
            {renderScore(awayName, highlight.scoreAway)}
          </View>
        )}
      </View>
      {!!highlight.description && <Label style={styles.description}>{highlight.description}</Label>}
      {related.length > 0 && (
        <View style={styles.more}>
          <Label style={styles.bold}>Other Key Moments</Label>
          <ScrollView horizontal contentContainerStyle={styles.related}>
            {related.map(item => (
              <Pressable key={item.id} accessibilityRole="button" style={styles.moment}
                onPress={() => navigate('/expanded', { replace: true, state: { ...state, highlight: item } })}>
                <View style={styles.thumb}>
                  <Icon name="play-circle" size={24} color="white" />
                  <Label style={styles.time}>{item.time}</Label>
                </View>
                <Label style={styles.momentTitle}>{item.title || item.type}</Label>
                <Label style={styles.momentSubtitle}>{playerLine(item)}</Label>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      )}
      <View style={[styles.actions, (!hasVideo || busy) && styles.disabled]}>
        <Pressable style={styles.action} accessibilityRole="button"
          disabled={!hasVideo || busy} onPress={() => exportClip(false)}>
          <Icon name="bookmark" size={20} color="#757575" />
          <Label>Save Clip</Label>
        </Pressable>
        <Pressable style={[styles.action, styles.selected]} accessibilityRole="button"
          disabled={!hasVideo || busy} onPress={() => exportClip(true)}>
          <Icon name="share" size={20} color="white" />
          <Label>Quick Export</Label>
        </Pressable>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  // Shared header and empty states.
  page: { flex: 1, backgroundColor: AppColors.backgroundLight },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 16, gap: 6 },
  title: { fontSize: 18, fontWeight: '700', textAlign: 'center', flexShrink: 1 },
  spacer: { width: 44 },
  circle: {
    backgroundColor: 'white', width: 44, height: 44, borderRadius: 22, alignItems: 'center',
    justifyContent: 'center', elevation: 2,
  },
  empty: { alignItems: 'center', paddingVertical: 48, paddingHorizontal: 24, gap: 10 },
  hint: { fontSize: 13, color: '#757575', textAlign: 'center' },
  link: { fontWeight: '600', color: '#11632b', textDecorationLine: 'underline', padding: 8 },
  bold: { fontSize: 14, fontWeight: '700' },
  line: { fontSize: 14, lineHeight: 21 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  video: { overflow: 'hidden', borderRadius: 12, backgroundColor: '#102213', marginTop: 12 },

  // Highlights reached through Home.
  homePage: { width: '100%', maxWidth: 1120, alignSelf: 'center' },
  filters: {
    flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'center',
    paddingHorizontal: 14, paddingBottom: 12,
  },
  chip: {
    backgroundColor: 'white', borderColor: '#c9dfcf', borderWidth: 1, paddingVertical: 8,
    paddingHorizontal: 14, minHeight: 44, borderRadius: 24, justifyContent: 'center',
  },
  pair: { flexBasis: '46%', flexGrow: 1, paddingHorizontal: 5 },
  equal: { flex: 1, paddingHorizontal: 5 },
  chipText: { fontSize: 13, fontWeight: '600', textAlign: 'center' },
  selected: { backgroundColor: AppColors.primary, borderColor: AppColors.primary },
  count: { textAlign: 'center', color: '#526056', fontSize: 14, marginBottom: 16 },
  homeList: { paddingHorizontal: 14, paddingBottom: 24 },
  twoColumns: { gap: 14, alignItems: 'flex-start' },
  half: { width: '49%' },
  homeCard: {
    padding: 14, borderRadius: 14, borderWidth: 1, borderColor: '#e0e8e1',
    marginBottom: 14, backgroundColor: 'white',
  },
  homeHeading: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 6, marginBottom: 6 },
  date: { fontSize: 12, color: '#526056' },

  // Highlights for one card.
  list: { flex: 1, width: '100%', alignSelf: 'center', maxWidth: 800 },
  listContent: { paddingHorizontal: 16, paddingBottom: 20 },
  badge: {
    alignSelf: 'center', paddingVertical: 8, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center',
    gap: 6, backgroundColor: AppColors.primary + '1A', borderRadius: 20, marginBottom: 16, marginTop: 8,
  },
  summaryTitle: { fontSize: 11, fontWeight: '700', letterSpacing: 1, color: AppColors.primary, flexShrink: 1 },
  upload: {
    paddingVertical: 12, paddingHorizontal: 24, borderRadius: 24,
    backgroundColor: AppColors.primary, marginTop: 8,
  },
  card: {
    padding: 16, marginBottom: 16, borderRadius: 16, backgroundColor: 'white',
    borderColor: '#e0e0e0', borderWidth: 1,
  },
  cardTitle: { flex: 1, gap: 3 },
  player: { fontSize: 12, color: '#757575' },
  summary: {
    padding: 12, borderRadius: 8, backgroundColor: AppColors.backgroundLight, marginTop: 12,
    borderLeftWidth: 4, borderLeftColor: AppColors.primary,
  },
  summaryText: { fontSize: 12, lineHeight: 17, marginTop: 4, color: '#757575' },

  // One expanded clip.
  detail: { paddingBottom: 20 },
  topCenter: { alignItems: 'center', flex: 1, gap: 3 },
  detailTitle: { fontSize: 14, fontWeight: '700', letterSpacing: 2, textAlign: 'center' },
  subtitle: { fontSize: 12, color: AppColors.textSecondary, textAlign: 'center' },
  detailVideo: { width: '92%', alignSelf: 'center', maxWidth: 1000, borderRadius: 16, overflow: 'hidden' },
  noClip: { aspectRatio: 16 / 9, backgroundColor: '#16213e', alignItems: 'center', justifyContent: 'center', gap: 12 },
  noClipText: { color: '#bbbbbb', fontSize: 13 },
  event: {
    margin: 16, padding: 20, backgroundColor: 'white', borderRadius: 16,
    flexDirection: 'row', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap',
  },
  information: { flex: 1, gap: 5 },
  insight: {
    flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 4,
    paddingVertical: 4, paddingHorizontal: 8, borderRadius: 6, backgroundColor: AppColors.primary + '1A',
  },
  eventTitle: { fontSize: 20, fontWeight: '700', marginTop: 4 },
  detailPlayer: { fontSize: 14, color: AppColors.textSecondary },
  scores: { alignItems: 'center', gap: 10 },
  scoreBox: {
    minWidth: 50, alignItems: 'center', padding: 8, borderRadius: 10, backgroundColor: AppColors.backgroundLight,
    borderColor: AppColors.primary + '33', borderWidth: 1,
  },
  team: { fontSize: 10, fontWeight: '700', color: AppColors.primary },
  score: { fontSize: 18, fontWeight: '800' },
  divider: { width: 1, height: 12, backgroundColor: '#e0e0e0' },
  notice: { fontSize: 14, fontWeight: '600', maxWidth: '45%', textAlign: 'center' },
  description: { margin: 16, fontSize: 14, lineHeight: 21 },
  more: { padding: 16 },
  related: { marginTop: 12, gap: 12 },
  moment: { width: 130 },
  thumb: {
    height: 80, backgroundColor: '#94a89b', alignItems: 'center', justifyContent: 'center',
    borderRadius: 12, marginBottom: 8,
  },
  time: {
    position: 'absolute', bottom: 4, right: 4, backgroundColor: '#00000088', color: 'white',
    paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4, fontSize: 10, fontWeight: '700',
  },
  momentTitle: { fontSize: 12, fontWeight: '700', marginBottom: 4 },
  momentSubtitle: { fontSize: 11, color: '#757575' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, padding: 16 },
  action: {
    flexGrow: 1, flexBasis: 128, minHeight: 48, flexDirection: 'row', justifyContent: 'center', alignItems: 'center',
    gap: 6, backgroundColor: 'white', borderRadius: 24, borderColor: '#e0e0e0', borderWidth: 1,
  },
  disabled: { opacity: 0.6 },
});
