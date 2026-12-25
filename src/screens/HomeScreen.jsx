import { Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useNavigate, useOutletContext } from '../navigation';
import { AppColors } from '../theme';
import { Icon, Label } from '../ui';
import MatchList from '../components/MatchList';

export default function HomeScreen() {
  const flags = useOutletContext();
  const navigate = useNavigate();
  const { width } = useWindowDimensions();
  const wide = width >= 720;

  // Add Home buttons here. The number of visible buttons controls the layout.
  const actions = [
    { label: 'Upload Match', path: '/upload', icon: 'upload' },
    { label: 'AI Analysis', path: '/predictions', icon: 'analysis' },
  ];
  if (flags.player_performance || flags.team_performance) {
    actions.push({ label: 'Performance', path: '/performance', icon: 'performance' });
  }

  const hasHighlights = flags.all_match_highlights || flags.master_highlights;
  if (flags.home_highlights && hasHighlights) {
    actions.push({ label: 'Highlights', path: '/highlights', icon: 'highlights' });
  }

  const three = actions.length === 3;
  const narrow = three && width <= 1020;
  const padding = Math.max(16, Math.min(36, width * 0.03));

  return (
    <ScrollView contentContainerStyle={[styles.content, { paddingHorizontal: padding }]}>
      <View style={styles.header}>
        <View>
          <Label style={styles.welcome}>Welcome back</Label>
          <Label style={styles.title}>Footy <Label style={[styles.title, styles.green]}>AI</Label></Label>
        </View>
        <View style={styles.icons}>
          <View style={styles.circle}><Icon name="bell" size={24} /></View>
          <View style={styles.circle}><Icon name="user" size={24} /></View>
        </View>
      </View>
      <View style={[styles.sections, wide && styles.wide]}>
        <View style={wide && styles.left}>
          <View style={styles.heading}>
            <Label style={styles.h2}>Quick Actions</Label>
            {flags.player_reference_images && (
              <Pressable accessibilityRole="link" onPress={() => navigate('/player-photos')}>
                <Label style={styles.link}>Player photos</Label>
              </Pressable>
            )}
          </View>
          <View style={styles.actions}>
            {actions.map(action => (
              <Pressable key={action.path} accessibilityRole="button" onPress={() => navigate(action.path)}
                style={({ pressed }) => [styles.action, three && styles.third, pressed && styles.pressed]}>
                <ActionIcon name={action.icon} narrow={narrow} />
                <Label style={[styles.actionText, narrow && styles.smallText]}>{action.label}</Label>
              </Pressable>
            ))}
          </View>
        </View>
        <View style={wide && styles.right}>
          <View style={styles.heading}>
            <Label style={styles.h2}>Recent Matches</Label>
            <Pressable accessibilityRole="link" onPress={() => navigate('/predictions')}>
              <Label style={styles.link}>See All</Label>
            </Pressable>
          </View>
          <MatchList home limit={5} />
        </View>
      </View>
    </ScrollView>
  );
}

// Native icons use the same action names as the web buttons.
function ActionIcon({ name, narrow }) {
  let icon = name, color = '#13ec37', backgroundColor = '#e6fce9';
  if (name === 'analysis') {
    icon = 'star';
    color = '#9c27b0';
    backgroundColor = '#f5e9f7';
  } else if (name === 'performance') {
    icon = 'bar-chart-2';
    color = '#1564bf';
    backgroundColor = '#e8f2ff';
  } else if (name === 'highlights') {
    icon = 'play-circle';
    color = '#bc5905';
    backgroundColor = '#fff0db';
  }
  return (
    <View style={[styles.icon, narrow && styles.small, { backgroundColor }]}>
      <Icon name={icon} color={color} size={24} />
    </View>
  );
}

const shadow = { backgroundColor: 'white', boxShadow: '0px 2px 8px rgba(0,0,0,0.055)' };
const styles = StyleSheet.create({
  content: { width: '100%', maxWidth: 1240, alignSelf: 'center', paddingBottom: 36 },
  header: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', paddingVertical: 20 },
  welcome: { color: '#919691', fontSize: 14, marginBottom: 4 },
  title: { fontSize: 24, fontWeight: 'bold' },
  green: { color: AppColors.primary },
  icons: { flexDirection: 'row', gap: 12 },
  circle: { ...shadow, width: 44, height: 44, borderRadius: 22, justifyContent: 'center', alignItems: 'center' },
  sections: { gap: 24 },
  wide: { flexDirection: 'row', gap: 32, alignItems: 'flex-start' },
  left: { flex: 2, minWidth: 0 },
  right: { flex: 3, minWidth: 0 },
  heading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 },
  h2: { fontWeight: 'bold', fontSize: 18 },
  link: { color: AppColors.primary, fontWeight: '600' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  action: { ...shadow, flexBasis: '45%', flexGrow: 1, borderRadius: 16, gap: 12,
    aspectRatio: 1, justifyContent: 'center', alignItems: 'center', padding: 8 },
  third: { flexBasis: '28%', padding: 3, gap: 6 },
  pressed: { opacity: 0.76 },
  icon: { alignItems: 'center', justifyContent: 'center', width: 48, height: 48, borderRadius: 24 },
  small: { width: 40, height: 40 },
  actionText: { textAlign: 'center', fontSize: 14, fontWeight: '600' },
  smallText: { fontSize: 12 },
});
