import MatchList from '../components/MatchList';

// App.jsx opens this screen for both Match History and Favorites.
export default function MatchHistoryScreen({ favoritesOnly = false }) {
  return <MatchList page favoritesOnly={favoritesOnly} />;
}
