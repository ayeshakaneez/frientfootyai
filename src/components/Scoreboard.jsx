import { Pressable, StyleSheet, View } from 'react-native';
import { useOutletContext } from '../navigation';
import { AppColors } from '../theme';
import { Icon, Label } from '../ui';
import { getSavedScore, getTeamNames, unassignedGoalNotice } from '../services/eventVisibility';

export default function Scoreboard({ match, teamNames = getTeamNames(match), team = '', onSelectTeam }) {
  const flags = useOutletContext() || {};
  const showScoreboardButtons = onSelectTeam && flags.summary_team_filter && !flags.summary_team_chips;

  // The scoreboard uses index 0 for the left team and 1 for the right.
  const matchDate = match.match?.matchDate;
  let dateLabel = 'Today';
  if (matchDate) dateLabel = new Date(matchDate).toLocaleDateString();
  const scoreNotice = unassignedGoalNotice(match);

  function getScore(index) {
    // The live result has scores in team order. Saved matches use team IDs.
    if (match.score_sheet) return match.score_sheet[index]?.score ?? 0;

    return getSavedScore(match, index);
  }

  function renderScoreboardTeam(index) {
    const name = teamNames[index];
    let highlighted = index === 0;
    if (showScoreboardButtons && team) highlighted = team === name;

    let colour = '#9e9e9e';
    let opacity = 0.6;
    if (highlighted) {
      colour = AppColors.primary;
      opacity = 1;
    }
    const logoStyle = [styles.logo, { opacity }];
    const badge = (
      <>
        <View style={logoStyle}>
          <Icon name="shield" size={32} color={colour} />
        </View>
        <Label style={styles.teamName}>{name}</Label>
      </>
    );

    if (!showScoreboardButtons) return <View style={styles.column}>{badge}</View>;
    return (
      <Pressable style={[styles.column, styles.team, team === name && styles.selectedTeam]}
        accessibilityRole="button" accessibilityLabel={'Show results for ' + name}
        accessibilityState={{ selected: team === name }} onPress={() => onSelectTeam(name)}>
        {badge}
      </Pressable>
    );
  }

  return (
    <View style={styles.board}>
      <View style={styles.header}>
        <View style={styles.badge}>
          <Label style={styles.badgeText}>Goals in the uploaded footage</Label>
        </View>
        <Label style={styles.date}>{dateLabel}</Label>
      </View>
      <View style={styles.teams}>
        {renderScoreboardTeam(0)}
        <View style={styles.column}>
          {scoreNotice ? (
            <Label style={styles.notice}>{scoreNotice}</Label>
          ) : (
            <Label style={styles.score} numberOfLines={1} adjustsFontSizeToFit>
              {getScore(0)}<Label style={styles.dash}> - </Label>{getScore(1)}
            </Label>
          )}
          {showScoreboardButtons && (
            <Pressable accessibilityRole="button" accessibilityState={{ selected: !team }}
              style={[styles.all, !team && styles.selectedAll]} onPress={() => onSelectTeam('')}>
              <Label style={styles.allText}>All Teams</Label>
            </Pressable>
          )}
        </View>
        {renderScoreboardTeam(1)}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  board: { backgroundColor: 'white', padding: 18, borderRadius: 16, borderWidth: 1, borderColor: '#e0e0e0', margin: 16 },
  header: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'space-between', gap: 8, marginBottom: 16 },
  badge: { borderRadius: 20, backgroundColor: AppColors.primary + '1A', paddingVertical: 6, paddingHorizontal: 12, flexShrink: 1 },
  badgeText: { color: AppColors.primary, fontSize: 12, fontWeight: '600' },
  date: { color: '#757575', fontSize: 12 },
  teams: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around' },
  column: { flex: 1, alignItems: 'center', minWidth: 0 },
  logo: { backgroundColor: '#f5f5f5', width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center' },
  teamName: { textAlign: 'center', fontSize: 14, fontWeight: '700', marginTop: 8 },
  team: { paddingVertical: 8, paddingHorizontal: 2, borderColor: '#c9dfcf', borderWidth: 1, borderRadius: 16 },
  selectedTeam: { borderColor: '#19a646', backgroundColor: '#edfff1' },
  score: { fontWeight: '800', fontSize: 34, maxWidth: '100%', textAlign: 'center' },
  dash: { color: AppColors.primary + '80', fontWeight: '800', fontSize: 30 },
  notice: { fontWeight: '600', textAlign: 'center', fontSize: 14 },
  all: { borderWidth: 1, borderRadius: 24, borderColor: '#c9dfcf', paddingHorizontal: 7, paddingVertical: 9, marginTop: 8 },
  selectedAll: { backgroundColor: AppColors.primary, borderColor: AppColors.primary },
  allText: { fontSize: 12, fontWeight: '600', textAlign: 'center' },
});
