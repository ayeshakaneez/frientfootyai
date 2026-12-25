import { useState, useEffect } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { fetchAllMatches } from '../services/api';
import MatchHighlights from '../components/MatchHighlights';
import { Label } from '../ui';

function AboutScreen() {
  const [matches, setMatches] = useState([]);
  const [selectedMatch, setSelectedMatch] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    loadMatches();
  }, []);

  async function loadMatches() {
    try {
      const data = await fetchAllMatches();
      setMatches(data);
    } catch (error) {
      setError(error.message);
    }
  }

  function showHighlights(match) {
    setSelectedMatch(match);
  }

  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Label style={styles.title}>Select a Match</Label>
      {!!error && <Label accessibilityRole="alert">{error}</Label>}
      <View style={styles.container}>
        {matches.slice(0, 10).map(match => (
          <Pressable
            key={match.batchId || match.matchId}
            style={styles.block}
            accessibilityRole="button"
            accessibilityState={{ selected: match === selectedMatch }}
            onPress={() => showHighlights(match)}
          >
            <Label style={styles.match}>Match {match.batchId || match.matchId}</Label>
          </Pressable>
        ))}
      </View>
      {selectedMatch && (
        <MatchHighlights key={selectedMatch.batchId || selectedMatch.matchId} match={selectedMatch} />
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { paddingVertical: 16 },
  title: { textAlign: 'center', fontSize: 24, fontWeight: 'bold' },
  container: { flexDirection: 'row', flexWrap: 'wrap', gap: 15, padding: 20 },
  block: {
    width: 130, maxWidth: '100%', minHeight: 100, padding: 6, backgroundColor: 'lightgreen',
    borderRadius: 12, justifyContent: 'center', alignItems: 'center',
  },
  match: { fontSize: 14, fontWeight: 'bold', textAlign: 'center' },
});

export default AboutScreen;
