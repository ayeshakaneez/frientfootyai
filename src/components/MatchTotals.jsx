import { StyleSheet, View } from 'react-native';
import { Label } from '../ui';
import { AppColors } from '../theme';
import { getHistoryEvents } from '../services/eventVisibility';

// Use the same list as MatchList, so Favorites totals only the saved favourites.
export default function MatchTotals({ matches = [], statsBar = false }) {
  if (statsBar) {
    let totalEvents = 0;
    for (const match of matches) {
      totalEvents += match.eventCount || 0;
    }

    let matchLabel = 'Matches';
    if (matches.length === 1) matchLabel = 'Match';

    return (
      <View style={styles.statsBar}>
        <View style={styles.item}>
          <Label style={styles.number}>{matches.length}</Label>
          <Label style={styles.label}>{matchLabel}</Label>
        </View>
        <View style={styles.divider} />
        <View style={styles.item}>
          <Label style={styles.number}>{totalEvents}</Label>
          <Label style={styles.label}>Events</Label>
        </View>
        <View style={styles.divider} />
        <View style={styles.item}>
          <Label style={styles.number}>AI</Label>
          <Label style={styles.label}>Powered</Label>
        </View>
      </View>
    );
  }

  // Leave out the statsBar prop to count just goals and fouls.
  let totalGoals = 0;
  let totalFouls = 0;
  for (const match of matches) {
    const groups = getHistoryEvents(match);
    totalGoals += groups.Goals.length;
    totalFouls += groups.Fouls.length;
  }

  return (
    <View style={styles.totalContainer}>
      <Label style={styles.goalText}>Total Goals: {totalGoals}</Label>
      <Label style={styles.foulText}>Total Fouls: {totalFouls}</Label>
    </View>
  );
}

const styles = StyleSheet.create({
  statsBar: {
    flexDirection: 'row', justifyContent: 'center', alignItems: 'center',
    marginHorizontal: 16, marginBottom: 16, paddingVertical: 16, paddingHorizontal: 12,
    backgroundColor: AppColors.white, borderRadius: 16, elevation: 2,
  },
  item: { flex: 1, maxWidth: 104, alignItems: 'center' },
  number: { fontSize: 20, fontWeight: '800', color: AppColors.primary },
  label: { fontSize: 11, marginTop: 2, color: '#9e9e9e' },
  divider: { height: 32, width: 1, backgroundColor: '#e0e0e0' },
  totalContainer: {
    flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-around', gap: 10,
    padding: 20, margin: 16, borderRadius: 15, backgroundColor: AppColors.white, elevation: 2,
  },
  goalText: { fontSize: 20, fontWeight: '700', color: 'green' },
  foulText: { fontSize: 20, fontWeight: '700', color: 'red' },
});
