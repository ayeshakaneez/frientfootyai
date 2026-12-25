import { useState, useEffect, useRef } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useOutletContext } from '../navigation';
import { Label } from '../ui';
import { AppColors } from '../theme';
import { fetchSavedWrittenSummary, fetchWrittenSummary } from '../services/api';

export default function WrittenSummary({ match, batchId = match.batchId, team = '' }) {
  const flags = useOutletContext() || {};
  const saveEnabled = flags.save_written_summary === true;
  const savedMatchId = match.match?.matchId || match.match_id || match.matchId;
  if (!batchId && !savedMatchId) return null;

  // A different match, team or save setting starts a fresh paragraph.
  let id = 'match-' + savedMatchId;
  if (batchId) id = 'batch-' + batchId;
  const key = id + '-' + team + '-' + saveEnabled;
  return (
    <Paragraph key={key} savedMatchId={savedMatchId} batchId={batchId} team={team} saveEnabled={saveEnabled} />
  );
}

function Paragraph({ savedMatchId, batchId, team, saveEnabled }) {
  // null means we still need to check the database. An empty string means no paragraph yet.
  let initialText = '';
  if (saveEnabled) initialText = null;
  const [summary, setSummary] = useState(initialText);
  const [summaryError, setSummaryError] = useState('');
  const [generating, setGenerating] = useState(false);
  const activeRequest = useRef(null);

  // Opening a match or choosing a team reads its paragraph without running Gemma.
  const loadSaved = saveEnabled && summary === null && !summaryError;
  useEffect(() => {
    if (!loadSaved) return;
    const request = new AbortController();

    async function loadParagraph() {
      try {
        const result = await fetchSavedWrittenSummary(savedMatchId, batchId, request.signal, team);
        if (!request.signal.aborted) setSummary(result.summary || '');
      } catch (err) {
        if (!request.signal.aborted) setSummaryError(err.message || 'Could not load the saved summary.');
      }
    }

    loadParagraph();
    return () => request.abort();
  }, [loadSaved, savedMatchId, batchId, team]);

  useEffect(() => {
    // Stop the previous team's generation when the selection changes.
    return () => {
      activeRequest.current?.abort();
      activeRequest.current = null;
    };
  }, []);

  // Keep the last paragraph visible until the new one is ready.
  async function generateSummary() {
    if (activeRequest.current) return;

    const request = new AbortController();
    activeRequest.current = request;
    setGenerating(true);
    setSummaryError('');

    try {
      const result = await fetchWrittenSummary(savedMatchId, batchId, request.signal, team);
      if (request.signal.aborted) return;
      let text = '';
      if (typeof result.summary === 'string') text = result.summary.trim();
      if (!text) throw new Error('The backend returned an empty summary. Please try again.');
      setSummary(text);
    } catch (err) {
      if (!request.signal.aborted) setSummaryError(err.message || 'Could not generate the summary.');
    } finally {
      if (!request.signal.aborted) setGenerating(false);
      if (activeRequest.current === request) activeRequest.current = null;
    }
  }

  // The database setting allows a saved paragraph to be replaced.
  const canGenerate = summary !== null;
  const retryLoading = summary === null && summaryError;
  let showButton = canGenerate;
  let buttonText = 'Generate written summary';
  if (summary) {
    showButton = saveEnabled;
    buttonText = 'Regenerate Summary';
  } else if (summaryError) {
    buttonText = 'Retry written summary';
  }


  return (
    <View accessibilityLiveRegion="polite">
      {loadSaved && <Label style={styles.text}>Loading saved summary…</Label>}
      {!!summary && <Label style={styles.text} selectable>{summary}</Label>}
      {generating && <Label style={styles.text}>Writing your match summary…</Label>}
      {!!summaryError && (
        <Label accessibilityRole="alert" style={[styles.text, styles.error]}>{summaryError}</Label>
      )}
      {!!retryLoading && (
        <Pressable accessibilityRole="button" style={styles.button} onPress={() => setSummaryError('')}>
          <Label style={styles.action}>Retry loading summary</Label>
        </Pressable>
      )}
      {showButton && (
        <Pressable accessibilityRole="button" disabled={generating}
          style={[styles.button, generating && styles.disabled]} onPress={generateSummary}>
          <Label style={styles.action}>{buttonText}</Label>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  text: { marginTop: 12, fontSize: 15, lineHeight: 24 },
  error: { color: '#96281d' },
  button: {
    alignSelf: 'flex-start', paddingVertical: 11, paddingHorizontal: 16,
    marginTop: 14, borderRadius: 10, backgroundColor: AppColors.primary,
  },
  action: { fontSize: 14, fontWeight: '600' },
  disabled: { opacity: 0.6 },
});
