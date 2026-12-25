import { ScrollView, StyleSheet, View } from 'react-native';
import { useOutletContext } from '../navigation';
import { Label } from '../ui';
import { countPassesByTeam, getPassDetails, getTeamNames, isEventVisible } from '../services/eventVisibility';

// One row shows the passer on the left and the receiver on the right.
export function PassPair({ event, match }) {
  const { passer, receiver } = getPassDetails(event, match);
  return (
    <View style={styles.pair}>
      <Label style={styles.person}>{passer}</Label>
      <Label accessibilityLabel="passed to" style={styles.arrow}>→</Label>
      <Label style={styles.person}>{receiver}</Label>
    </View>
  );
}

// A goal's build-up uses the same rows as this team's pass list.
export function PassList({ passes, match, label }) {
  return (
    <View accessibilityLabel={label}>
      {passes.map((pass, index) => (
        <PassPair key={pass.eventId ?? index} event={pass} match={match} />
      ))}
    </View>
  );
}

export default function PassDetails({ match, teamNames = getTeamNames(match), team = '' }) {
  const flags = useOutletContext() || {};
  if (!flags.show_pass_count) return null;

  // Count both sides first, including a team with zero completed passes.
  const events = (match.events || []).filter(isEventVisible);
  let totals = countPassesByTeam(events, teamNames, flags.show_pass_details);
  if (team) totals = totals.filter(row => row.team === team);

  return (
    <View style={styles.section}>
      <Label style={styles.title}>Passes by team</Label>
      {totals.length === 0 && <Label style={styles.message}>No passes recorded.</Label>}
      <View style={styles.list}>
        {totals.map(row => (
          <View key={row.team} style={[styles.card, !flags.show_pass_details && styles.compact]}>
            <View style={styles.header}>
              <Label style={styles.name}>{row.team}</Label>
              <Label style={styles.count}>{row.count}</Label>
            </View>
            {row.passes && (
              <ScrollView nestedScrollEnabled style={styles.passes}>
                <PassList passes={row.passes} match={match} label={'Passes by ' + row.team} />
              </ScrollView>
            )}
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { marginTop: 16 },
  title: { fontSize: 15, fontWeight: '700', marginBottom: 8 },
  message: { fontSize: 15, lineHeight: 22 },
  list: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'flex-start' },
  card: {
    flexBasis: 330, flexGrow: 1, flexShrink: 1, minWidth: 0, maxWidth: '100%',
    paddingVertical: 12, paddingHorizontal: 16, borderRadius: 12,
    borderColor: '#dce9df', borderWidth: 1, backgroundColor: 'white',
  },
  compact: { flexBasis: 150, maxWidth: 300, paddingVertical: 10, paddingHorizontal: 14 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  name: { flex: 1, fontWeight: '600', fontSize: 15 },
  count: { color: '#087436', fontSize: 18, fontWeight: '700' },
  passes: { marginTop: 8, maxHeight: 260 },
  pair: { paddingVertical: 9, borderTopWidth: 1, borderColor: '#e6eee8', flexDirection: 'row', alignItems: 'center', gap: 10 },
  person: { fontSize: 14, lineHeight: 20, flex: 1 },
  arrow: { fontSize: 18, fontWeight: '700', color: '#087436' },
});
