import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { useFonts, Lexend_400Regular, Lexend_600SemiBold, Lexend_700Bold } from '@expo-google-fonts/lexend';
import { Navigation, Route, useLocation, useNavigate, usePages } from './navigation';
import { storage, restoreStorage } from './storage';
import { AppColors } from './theme';
import { Label, Icon } from './ui';
import { fetchFeatures, signOut } from './services/api';
import { databaseFavoritesEnabled } from './services/favorites';
import SplashScreen from './screens/SplashScreen';
import AuthScreen from './screens/AuthScreen';
import HomeScreen from './screens/HomeScreen';
import MatchHistoryScreen from './screens/MatchHistoryScreen';
import MatchSummaryScreen from './screens/MatchSummaryScreen';
import { MatchHighlightsList, ExpandedHighlightView } from './screens/Highlights';
import PerformanceScreen from './screens/PerformanceScreen';
import PlayerPhotos from './screens/PlayerPhotos';
import UploadScreen from './screens/UploadScreen';
import ProcessingScreen, { BatchAnalysis } from './screens/ProcessingScreen';
import AboutScreen from './screens/aboutscreen';

// Android restores saved settings before displaying the first page.
export default function App() {
  const { location, navigate } = usePages();
  const [ready, setReady] = useState(false);
  const [fontsLoaded, fontError] = useFonts({ Lexend_400Regular, Lexend_600SemiBold, Lexend_700Bold });

  useEffect(() => {
    restoreStorage().catch(console.warn).finally(() => setReady(true));
  }, []);

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.page}>
        <StatusBar style="dark" />
        {ready && (fontsLoaded || fontError)
          ? <AppLayout location={location} navigate={navigate} />
          : <ActivityIndicator style={styles.fill} color={AppColors.primary} />}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

// Each page checks features.yaml through GET /api/features.
function usePageSettings(page) {
  const [settings, setSettings] = useState({ flags: {} });
  useEffect(() => {
    const controller = new AbortController();
    const fallback = { page, flags: { loadFailed: true } };

    // Keep Sign In available if the server takes longer than five seconds.
    function stopWaiting() {
      controller.abort();
      setSettings(fallback);
    }
    const timeout = setTimeout(stopWaiting, 5000);

    async function loadSwitches() {
      try {
        const data = await fetchFeatures(controller.signal);
        if (controller.signal.aborted) return;
        const flags = data.flags || {};
        // A guest must never upload or save a favorite as the previous user.
        if (flags.authentication === false) storage.removeItem('user');
        setSettings({ page, flags });
      } catch (error) {
        if (controller.signal.aborted) return;
        console.warn('Could not load feature switches', error);
        setSettings(fallback);
      } finally {
        clearTimeout(timeout);
      }
    }

    loadSwitches();
    // Stop this request if the user opens another screen.
    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [page]);
  return settings;
}

function AppLayout({ location, navigate }) {
  const page = location.pathname;
  const settings = usePageSettings(page);
  const flags = settings.flags;
  const authentication = flags.authentication !== false;
  const onSplash = page === '/';
  const onSignIn = page === '/signin';
  const onSignUp = page === '/signup';
  const onHome = page === '/home';
  const inSummary = page.startsWith('/summary');
  const inPerformance = page === '/performance';
  const onPhotos = page === '/player-photos';
  const hideNavigation = onSplash || onSignIn || onSignUp
    || ['/processing', '/expanded', '/highlight-detail'].includes(page)
    || page.startsWith('/batches/');

  // The same login checks as Desktop. Android changes pages with navigate().
  const guestOnAuthPage = !authentication && (onSignIn || onSignUp);
  const needsLogin = settings.page && authentication && onHome && !storage.getItem('user');
  useEffect(() => {
    if (guestOnAuthPage) navigate('/home', { replace: true });
    else if (needsLogin) navigate('/signin', { replace: true });
  }, [guestOnAuthPage, needsLogin, navigate]);

  if ((!settings.page && !onSplash) || guestOnAuthPage || needsLogin) {
    return <ActivityIndicator style={styles.fill} color={AppColors.primary} />;
  }

  // Keep the bottom tab selected when its match summary opens.
  const showFavorites = flags.favorite_matches || databaseFavoritesEnabled(flags);
  const favoriteSummary = inSummary && showFavorites && location.state?.fromFavorites;
  const historySection = inPerformance || (inSummary && !favoriteSummary);
  let pageFlags = settings.page ? flags : null;
  if ((inPerformance || onPhotos) && settings.page !== page) pageFlags = {};

  function handleLogout() {
    const user = JSON.parse(storage.getItem('user') || 'null');
    if (user?.favoriteToken) signOut(user.favoriteToken).catch(console.warn);
    storage.removeItem('user');
    navigate('/signin', { replace: true });
  }

  let screenKey = page;
  if (page === '/favorites' && location.state?.retry) screenKey += location.state.retry;
  if (page === '/summary' || page === '/highlights') {
    screenKey += location.state?.batchId || location.state?.matchId || location.search;
  }

  return (
    <Navigation.Provider value={{ location, navigate, flags: pageFlags }}>
      {onHome && (
        <View style={styles.bar}>
          <Label style={styles.title}>Footy<Label style={styles.ai}>AI</Label></Label>
          {authentication && (
            <Pressable onPress={handleLogout} style={styles.logout} accessibilityRole="button">
              <Label style={styles.bold}>Logout</Label>
            </Pressable>
          )}
        </View>
      )}
      <View key={screenKey} style={styles.fill}>
        {/* Add a screen here, using the same path and element as in the Desktop app. */}
          <Route path="/" element={<SplashScreen />} />
          <Route path="/signin" element={<AuthScreen />} />
          <Route path="/signup" element={<AuthScreen isSignUp />} />
          {/* Screens with the bottom navigation bar. */}
          <Route path="/home" element={<HomeScreen />} />
          <Route path="/predictions" element={<MatchHistoryScreen />} />
          <Route path="/favorites" element={<MatchHistoryScreen favoritesOnly />} />
          <Route path="/performance" element={<PerformanceScreen />} />
          <Route path="/player-photos" element={<PlayerPhotos />} />
          <Route path="/summary" element={<MatchSummaryScreen />} />
          <Route path="/summary/batch/:batchId" element={<MatchSummaryScreen />} />
          <Route path="/upload" element={<UploadScreen />} />
          <Route path="/highlights" element={<MatchHighlightsList />} />
          <Route path="/about" element={<AboutScreen />} />
          {/* Processing and clip details hide the bottom bar. */}
          <Route path="/processing" element={<ProcessingScreen />} />
          <Route path="/batches/:batchId" element={<BatchAnalysis />} />
          <Route path="/highlight-detail" element={<ExpandedHighlightView />} />
          <Route path="/expanded" element={<ExpandedHighlightView />} />
      </View>

      {/* Add a bottom button here. Its to value matches the path above. */}
      {!hideNavigation && (
        <View style={styles.bottomBar}>
          <NavItem icon="home" label="Home" to="/home" />
          <NavItem icon="star" label="Predictions" to="/predictions" currentSection={historySection} />
          <NavItem icon="camera" label="AI Analyst" to="/upload" />
          {showFavorites && (
            <NavItem icon="bookmark" label="Favorites" to="/favorites" currentSection={favoriteSummary} />
          )}
        </View>
      )}
    </Navigation.Provider>
  );
}

function NavItem({ icon, label, to, currentSection }) {
  const navigate = useNavigate();
  const onPage = useLocation().pathname === to;
  const current = Boolean(onPage || currentSection);
  const color = current ? AppColors.primary : '#707870';

  return (
    <Pressable style={styles.tab} onPress={() => navigate(to)}
      accessibilityRole="tab" accessibilityState={{ selected: current }}>
      <Icon name={icon === 'camera' ? 'video' : icon} size={23} color={color} />
      <Label numberOfLines={1} style={[styles.tabText, { color }]}>{label}</Label>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: AppColors.backgroundLight },
  fill: { flex: 1, minHeight: 0 },
  bar: { backgroundColor: '#fff', borderBottomWidth: 1, borderColor: '#e0e0e0',
    paddingHorizontal: 20, minHeight: 60, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  title: { fontSize: 24, fontWeight: 'bold' },
  ai: { color: AppColors.primary, fontSize: 24, fontWeight: 'bold' },
  bold: { fontWeight: 'bold' },
  logout: { backgroundColor: AppColors.primary, paddingHorizontal: 16, paddingVertical: 8, borderRadius: 8 },
  bottomBar: { flexDirection: 'row', backgroundColor: '#fff', borderTopWidth: 1, borderColor: '#e0e0e0' },
  tab: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 4, minHeight: 60 },
  tabText: { fontWeight: '600', fontSize: 10 },
});
