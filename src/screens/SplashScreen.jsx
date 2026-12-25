import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import Svg, { Circle, Line, Path, Rect } from 'react-native-svg';
import { Navigate, useOutletContext } from '../navigation';
import { AppColors } from '../theme';
import { Label } from '../ui';

// 1. Change the welcome timer here. One second is 1000 milliseconds.
const splashDurationMs = 3000;
const progressLimit = 65;

export default function SplashScreen() {
  const flags = useOutletContext();
  const { height } = useWindowDimensions();
  const compact = height < 520;
  const [finished, setFinished] = useState(false);
  const [percent, setPercent] = useState(0);

  useEffect(() => {
    const startTime = Date.now();
    const timer = setTimeout(() => setFinished(true), splashDurationMs);

    // Update the progress bar until the timer finishes.
    function updateProgress() {
      const elapsedMs = Date.now() - startTime;
      const fraction = Math.min(elapsedMs / splashDurationMs, 1);
      setPercent(progressLimit * fraction);
      if (elapsedMs < splashDurationMs) {
        frame = requestAnimationFrame(updateProgress);
      }
    }

    let frame = requestAnimationFrame(updateProgress);

    // Stop the timer and animation when the screen closes.
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
    };
  }, []);

  // Wait for both the timer and the settings. Guests go straight to Home.
  if (finished && flags) {
    if (flags.authentication === false) return <Navigate replace to="/home" />;
    return <Navigate replace to="/signin" />;
  }

  // 2. Welcome screen
  return (
    <ScrollView contentContainerStyle={styles.container}>
      <View style={styles.topCircle} />
      <View style={styles.bottomCircle} />
      <View style={styles.content}>
        <FootyLogo size={compact ? 88 : 140} />
        <View style={[styles.titleRow, compact && styles.compactTitle]}>
          <Label style={styles.title}>Footy</Label>
          <Label style={[styles.title, styles.ai]}>AI</Label>
        </View>
        <Label style={[styles.subtitle, compact && styles.compactSubtitle]}>Smart Football Analytics</Label>

        <View style={styles.progress}>
          <View style={styles.progressHeader}>
            <Label style={styles.progressLabel}>INITIALIZING ENGINE</Label>
            <Label style={styles.percent}>{Math.round(percent)}%</Label>
          </View>
          <View style={styles.track} accessibilityRole="progressbar" accessibilityLabel="Initialising engine"
            accessibilityValue={{ min: 0, max: 100, now: percent }}>
            <View style={[styles.fill, { width: percent + '%' }]} />
          </View>
        </View>
      </View>

      <View style={[styles.footer, compact && styles.compactFooter]}>
        <Label style={styles.footerText}>POWERED BY ADVANCED DATA</Label>
        <View style={styles.line} />
      </View>
    </ScrollView>
  );
}

// Shared by the welcome screen, Sign In and Sign Up.
export function FootyLogo({ size = 140 }) {
  const small = size <= 100;
  return (
    <View style={[styles.logo, { width: size, height: size }]} accessibilityLabel="Footy AI" accessible>
      <Svg width={56} height={56} viewBox="0 0 24 24" fill="none" stroke={AppColors.primary}
        strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
        <Rect x={3} y={3} width={18} height={18} rx={2} ry={2} />
        <Line x1={3} y1={9} x2={21} y2={9} />
        <Line x1={9} y1={21} x2={9} y2={9} />
      </Svg>
      <View style={[styles.badge, small && styles.smallBadge]}>
        <Svg width={22} height={22} viewBox="0 0 24 24" fill="none" stroke="#fff"
          strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
          <Circle cx={12} cy={12} r={10} />
          <Path d="M12 2a10 10 0 0 0 0 20" />
        </Svg>
      </View>
    </View>
  );
}

// 3. Styles
const styles = StyleSheet.create({
  container: { flexGrow: 1, backgroundColor: AppColors.backgroundLight, padding: 20, overflow: 'hidden' },
  topCircle: { position: 'absolute', top: -100, right: -80, width: 200, height: 200, borderRadius: 100, backgroundColor: '#13ec370d' },
  bottomCircle: { position: 'absolute', bottom: -100, left: -100, width: 250, height: 250, borderRadius: 125, backgroundColor: '#13ec370d' },
  content: { alignSelf: 'center', flexGrow: 1, alignItems: 'center', justifyContent: 'center', width: '100%', maxWidth: 340 },
  logo: { borderRadius: 20, backgroundColor: '#13ec3733', alignItems: 'center', justifyContent: 'center', boxShadow: '0px 0px 40px #13ec3733' },
  badge: { position: 'absolute', bottom: 0, right: 0, width: 40, height: 40, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: AppColors.primary, boxShadow: '0px 0px 8px #13ec3733' },
  smallBadge: { width: 32, height: 32, borderRadius: 8 },
  titleRow: { flexDirection: 'row', justifyContent: 'center', marginTop: 32 },
  compactTitle: { marginTop: 14 },
  title: { fontSize: 42, fontWeight: '700', letterSpacing: -0.5, color: AppColors.textPrimary },
  ai: { color: AppColors.primary, fontWeight: '800' },
  subtitle: { fontSize: 16, fontWeight: '300', letterSpacing: 1, marginTop: 4, marginBottom: 64, textAlign: 'center' },
  compactSubtitle: { marginBottom: 26 },
  progress: { width: '100%', maxWidth: 180 },
  progressHeader: { flexDirection: 'row', justifyContent: 'space-between', gap: 8, marginBottom: 8 },
  progressLabel: { fontSize: 10, fontWeight: '500', letterSpacing: 2, flexShrink: 1 },
  percent: { fontSize: 10, fontWeight: '700', color: AppColors.primary },
  track: { height: 6, borderRadius: 10, overflow: 'hidden', backgroundColor: '#13ec371a' },
  fill: { height: '100%', borderRadius: 10, backgroundColor: AppColors.primary },
  footer: { marginTop: 18, marginBottom: 40, alignItems: 'center' },
  compactFooter: { marginBottom: 8 },
  footerText: { fontSize: 11, fontWeight: '500', letterSpacing: 4, textAlign: 'center' },
  line: { width: 30, height: 4, borderRadius: 2, marginTop: 8, backgroundColor: '#13ec3733' },
});
