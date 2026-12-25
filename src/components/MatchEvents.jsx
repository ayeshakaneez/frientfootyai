import { useState } from 'react';
import { Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useOutletContext } from '../navigation';
import { AppColors } from '../theme';
import { Label, Clip } from '../ui';
import { resolveVideoUrl } from '../services/api';
import { getHistoryEvents, goalOrFoulDetails } from '../services/eventVisibility';

// MatchCard passes one complete match. Each card remembers its own open filter.
export default function MatchEvents({ match }) {
  const flags = useOutletContext();
  const { width } = useWindowDimensions();
  const small = width <= 520;
  const [selected, setSelected] = useState('');
  const [failedVideos, setFailedVideos] = useState([]);

  if (!flags.show_history_events) return null;

  if (!selected) {
    return (
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: false }}
        style={[styles.button, styles.green, small && styles.mobileToggle]}
        onPress={() => setSelected('All')}>
        <Label style={[styles.buttonText, small && styles.smallText]}>Show events</Label>
      </Pressable>
    );
  }

  // The three lists share the same event objects. Only the selected list is shown.
  const groups = getHistoryEvents(match);
  const results = groups[selected];
  let eventName = selected.toLowerCase();
  if (selected === 'All') eventName = 'events';

  function changeFilter(filter) {
    setSelected(filter);
    // Retry a missing clip after it has been hidden and reopened.
    const visible = groups[filter] || [];
    setFailedVideos(current => current.filter(event => visible.includes(event)));
  }

  function renderEvent(event) {
    const details = goalOrFoulDetails(event, match.occurBy || []);
    const fouledPlayer = details.fouledPlayer;
    const video = resolveVideoUrl(event.clipFileLocation);
    let videoPlayer = <Label style={styles.line}>Video unavailable for this event.</Label>;
    if (video && !failedVideos.includes(event)) {
      videoPlayer = (
        <View style={styles.player}>
          <Clip title={details.label + ' highlight'} src={video}
            onError={() => setFailedVideos(current => [...current, event])} />
        </View>
      );
    }

    return (
      <View key={event.eventId} style={styles.event}>
        <View style={styles.header}>
          <Label style={styles.title}>{details.label}</Label>
          {event.timeSec != null && <Label style={styles.time}>{event.timeSec}s</Label>}
        </View>
        <Label style={styles.line}>{details.player}</Label>
        <Label style={styles.team}>{details.team}</Label>
        <FouledPlayer player={fouledPlayer} />
        {videoPlayer}
      </View>
    );
  }

  return (
    <>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: true }}
        style={[styles.button, styles.green, small && styles.mobileToggle]}
        onPress={() => changeFilter('')}>
        <Label style={[styles.buttonText, small && styles.smallText]}>
          Hide events
        </Label>
      </Pressable>

      <View style={styles.section} accessibilityLabel="Match events">
        <View style={styles.filters} accessibilityLabel="Filter events">
          {['All', 'Goals', 'Fouls'].map(filter => (
            <Pressable key={filter} accessibilityRole="button" accessibilityState={{ selected: selected === filter }}
              style={[styles.button, small && styles.mobileFilter, selected === filter && styles.green]}
              onPress={() => changeFilter(filter)}>
              <Label style={[styles.buttonText, small && styles.smallText]}>
                {filter} ({groups[filter].length})
              </Label>
            </Pressable>
          ))}
        </View>
        {results.length === 0 && (
          <Label style={styles.empty} accessibilityLiveRegion="polite">No {eventName} recorded for this match.</Label>
        )}
        <View style={styles.list}>{results.map(renderEvent)}</View>
      </View>
    </>
  );
}

// Reuse the same second-player label for History, Summary and Highlights.
export function FouledPlayer({ player }) {
  if (!player) return null;
  return (
    <View style={styles.fouledPlayer}>
      <Label style={styles.fouledText}>
        <Label style={styles.verb}>Fouled </Label>
        <Label style={styles.name}>{player.label}</Label>
        {player.team ? ' · ' + player.team : ''}
      </Label>
    </View>
  );
}

const styles = StyleSheet.create({
  button: {
    alignItems: 'center', justifyContent: 'center', borderRadius: 24,
    paddingVertical: 10, paddingHorizontal: 16, backgroundColor: '#edf5ef',
  },
  green: { backgroundColor: AppColors.primary },
  buttonText: { fontSize: 14, fontWeight: '600', textAlign: 'center' },
  smallText: { fontSize: 13 },
  mobileToggle: { flexBasis: '47%', flexGrow: 1, minHeight: 44, paddingHorizontal: 6, paddingVertical: 6, borderRadius: 12 },
  mobileFilter: { flex: 1, minHeight: 44, paddingHorizontal: 4, paddingVertical: 8 },
  section: { width: '100%', paddingBottom: 8 },
  filters: { flexDirection: 'row', justifyContent: 'center', gap: 6, marginTop: 8, marginBottom: 16 },
  empty: { color: '#526056', fontSize: 14, textAlign: 'center', padding: 12 },
  list: {
    maxWidth: 1080, width: '100%', alignSelf: 'center', flexDirection: 'row',
    flexWrap: 'wrap', alignItems: 'flex-start', gap: 12,
  },
  event: {
    flexBasis: 380, flexGrow: 1, flexShrink: 1, maxWidth: '100%', padding: 12,
    borderWidth: 1, borderColor: '#e0e8e1', borderRadius: 14,
  },
  header: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 },
  title: { color: '#17612c', fontSize: 14, fontWeight: '700' },
  time: { color: '#17612c', fontSize: 14 },
  line: { fontSize: 14, lineHeight: 21 },
  team: { fontSize: 14, lineHeight: 21, color: '#526056' },
  player: { marginTop: 10, borderRadius: 10, overflow: 'hidden', backgroundColor: AppColors.backgroundDark },
  fouledPlayer: {
    alignSelf: 'flex-start', maxWidth: '100%', marginTop: 8, paddingVertical: 5, paddingHorizontal: 10,
    backgroundColor: '#fff7e6', borderColor: '#f2dfad', borderWidth: 1, borderRadius: 8,
  },
  fouledText: { fontSize: 13, lineHeight: 19, color: '#665238' },
  name: { fontSize: 13, fontWeight: '700', color: '#332718' },
  verb: { fontSize: 13, fontWeight: '700', color: '#89510c' },
});
