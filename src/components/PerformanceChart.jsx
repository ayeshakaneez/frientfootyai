import { useState } from 'react';
import { Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { Label } from '../ui';

// Pass compare="Player" or compare="Team" to rank names. Omit it to keep match order.
export default function PerformanceChart({ data = [], compare }) {
  const [showAll, setShowAll] = useState(false);
  const small = useWindowDimensions().width <= 600;
  const rowLimit = 5;
  if (data.length === 0) return null;

  // Sort a copy so the table below the chart keeps its original order.
  const items = data.slice();
  let chartTitle = 'Match breakdown';
  if (compare) {
    chartTitle = compare + ' comparison';
    items.sort((first, second) => {
      const firstTotal = first.goals + first.fouls;
      const secondTotal = second.goals + second.fouls;
      return secondTotal - firstTotal;
    });
  }
  // The Show all button changes the rows without changing the scale.
  let visible = items;
  let buttonLabel = 'Show fewer';
  if (!showAll) {
    visible = items.slice(0, rowLimit);
    buttonLabel = 'Show all (' + items.length + ')';
  }

  // Use one scale for both colours. Start at 1 so zero counts are safe.
  let maximum = 1;
  for (const item of items) {
    maximum = Math.max(maximum, item.goals, item.fouls);
  }

  // Both bars use the same formula. For example, 3 out of 5 fills 60%.
  function renderBar(label, count, colour) {
    const width = (count / maximum) * 100 + '%';
    return (
      <View accessible accessibilityLabel={label + ' ' + count} style={styles.bar}>
        <View style={styles.track}>
          <View style={[styles.fill, colour, { width }]} />
        </View>
        <Label style={[styles.number, small && styles.small]}>{count}</Label>
      </View>
    );
  }

  return (
    <View style={[styles.chart, small && styles.compact]} accessibilityLabel="Goals and fouls chart">
      <View style={styles.header}>
        <Label accessibilityRole="header" style={[styles.title, small && styles.smallTitle]}>{chartTitle}</Label>
        <View style={styles.legend}>
          <View style={[styles.dot, styles.green]} />
          <Label style={[styles.key, small && styles.small]}>Goals</Label>
          <View style={[styles.dot, styles.orange]} />
          <Label style={[styles.key, small && styles.small]}>Fouls</Label>
        </View>
      </View>
      {visible.map(item => (
        <View key={item.key ?? item.batchId ?? item.matchId} style={styles.row}>
          <View style={{ width: small ? '38%' : '30%' }}>
            <Label style={[styles.name, small && styles.small]}>{item.name || item.title}</Label>
            {!!item.team && <Label style={[styles.detail, small && styles.smallDetail]}>{item.team}</Label>}
            {!!item.date && (
              <Label style={[styles.detail, small && styles.smallDetail]}>{new Date(item.date).toLocaleString()}</Label>
            )}
          </View>
          <View style={styles.values}>
            {renderBar('Goals', item.goals, styles.green)}
            {renderBar('Fouls', item.fouls, styles.orange)}
          </View>
        </View>
      ))}
      {items.length > rowLimit && (
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: showAll }}
          onPress={() => setShowAll(!showAll)} style={styles.button}>
          <Label style={styles.link}>{buttonLabel}</Label>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  chart: {
    marginTop: 16, marginBottom: 8, paddingHorizontal: 20, paddingTop: 16, paddingBottom: 10,
    backgroundColor: '#f6f9f6', borderWidth: 1, borderColor: '#e2ebe3', borderRadius: 14,
  },
  compact: { paddingTop: 14, paddingHorizontal: 12, paddingBottom: 6 },
  header: {
    flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between',
    marginBottom: 10, gap: 6,
  },
  title: { fontSize: 17, fontWeight: '700' },
  smallTitle: { fontSize: 15 },
  legend: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  key: { color: '#415146', fontSize: 13, marginRight: 4 },
  dot: { height: 10, width: 10, borderRadius: 3 },
  green: { backgroundColor: '#13964c' },
  orange: { backgroundColor: '#df821d' },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10,
    borderTopColor: '#e2ebe3', borderTopWidth: 1,
  },
  name: { fontWeight: '600', fontSize: 14 },
  detail: { color: '#526056', fontSize: 13, marginTop: 2 },
  smallDetail: { fontSize: 11 },
  values: { flex: 1, gap: 3 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  track: { flex: 1, borderRadius: 5, backgroundColor: '#e4ece6' },
  fill: { height: 9, borderRadius: 5 },
  number: { fontSize: 13, minWidth: 20, fontWeight: '700', textAlign: 'right', fontVariant: ['tabular-nums'] },
  small: { fontSize: 12 },
  button: { alignSelf: 'center', paddingHorizontal: 14, paddingVertical: 10 },
  link: { color: '#17612c', fontSize: 13, fontWeight: '600' },
});

