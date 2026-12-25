import { useEffect, useState } from 'react';
import {
  AccessibilityInfo, Animated, Image, KeyboardAvoidingView, Platform,
  Pressable, ScrollView, StyleSheet, TextInput, useWindowDimensions, View,
} from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { useLocation, useNavigate, useOutletContext, useParams } from '../navigation';
import { AppColors, FontFamily } from '../theme';
import { Clip, Icon, Label } from '../ui';
import {
  fetchTeams, confirmTeams, getJobResult, getJobStatus,
  getBatchStatus, updateChunk, retryBatchHighlight, resolveVideoUrl,
  forgetAnalysis, getActiveAnalysis, rememberAnalysis,
} from '../services/api';
import { goalOrFoulDetails } from '../services/eventVisibility';

// 1. Logic shared by single videos and batches

// Edit here to change how often the page asks for progress. The times are in milliseconds.
const JOB_CHECK_MS = 1500;
const BATCH_CHECK_MS = 2000;
const BATCH_RETRY_MS = 5000;

const steps = [
  'Detecting team kits',
  'Confirming team names',
  'Analysing match footage',
  'Building summary & highlights',
];

// Show a frame count only while the server is analysing the video.
function frameMessage(job, finalizing) {
  if (job?.status !== 'processing' || finalizing) return '';

  const processed = job.processed_frames;
  const total = job.total_frames;
  if (!Number.isInteger(processed) || processed < 0) return '';
  if (!Number.isInteger(total) || total <= 0) return '';

  return `Detecting frames — ${processed.toLocaleString()} of ${total.toLocaleString()}`;
}

// Both forms show kit 1 first, even if the server sends kit 2 first.
function sortedKitPhotos(candidates) {
  const photos = [...(candidates || [])];
  return photos.sort((first, second) => first.cluster_id - second.cluster_id);
}

// The same rule applies to a single video and a batch.
function validTeamNames(first, second) {
  if (!first || !second) return false;
  return first.toLowerCase() !== second.toLowerCase();
}

// Both single and combined matches share the same kit photo controls.
function useTeamKits() {
  const flags = useOutletContext();
  const [photoIndexes, setPhotoIndexes] = useState({});
  const [teams, setTeams] = useState([]);

  useEffect(() => {
    const controller = new AbortController();

    async function loadTeams() {
      try {
        const names = await fetchTeams(controller.signal);
        if (!controller.signal.aborted) setTeams(names);
      } catch {
        // Manual entry still works when suggestions are unavailable.
      }
    }

    loadTeams();
    return () => controller.abort();
  }, []);

  // Both forms use this photo and Refresh player button. Each kit has its own index.
  function renderKitPhoto(candidate, videoId, batch) {
    const kit = candidate.cluster_id;
    const key = videoId + '-' + kit;
    let photos = candidate.sample_images;
    if (!photos?.length) photos = [candidate.sample_image]; // Older jobs saved one photo.

    const images = [];
    for (const photo of photos) {
      if (photo && !images.includes(photo)) images.push(photo);
    }
    if (images.length === 0) return <Label>No player photo available.</Label>;

    const canRefresh = flags.refresh_player_samples !== false && images.length > 1;
    let index = 0;
    if (canRefresh) index = (photoIndexes[key] || 0) % images.length;
    function nextPhoto() {
      setPhotoIndexes(previous => ({ ...previous, [key]: index + 1 }));
    }

    return (
      <>
        <Image source={{ uri: resolveVideoUrl(images[index]) }} style={styles.photo} resizeMode="contain"
          accessibilityLabel={'Player wearing kit ' + kit + ', image ' + (index + 1) + ' of ' + images.length} />
        {canRefresh && (
          <View style={styles.photoActions}>
            <Pressable accessibilityRole="button" style={[styles.refresh, batch && styles.batchButton]}
              accessibilityLabel={'Show another player wearing kit ' + kit}
              onPress={nextPhoto}>
              <Icon name="refresh-cw" size={14} color={batch ? '#fff' : '#146c2e'} />
              <Label style={[styles.refreshText, batch && styles.white]}>Refresh player</Label>
            </Pressable>
            <Label style={styles.small} accessibilityLiveRegion="polite">{index + 1} / {images.length}</Label>
          </View>
        )}
      </>
    );
  }

  return { teams, renderKitPhoto };
}

// Android uses a text input and a list of matching team names.
function KitInput({ kit, teams, name, onChange }) {
  const [showSuggestions, setShowSuggestions] = useState(false);
  const query = name.trim().toLowerCase();
  const suggestions = teams.filter(team =>
    team.team_name.toLowerCase().includes(query) || team.short_code?.toLowerCase().includes(query)
  );

  function chooseTeam(value) {
    onChange(value);
    setShowSuggestions(false);
  }

  return (
    <>
      <Label style={styles.fieldLabel}>Team wearing kit {kit}</Label>
      <View style={styles.inputRow}>
        <TextInput value={name} style={styles.input} maxLength={100} autoCorrect={false}
          accessibilityLabel={'Team wearing kit ' + kit} placeholder="Enter team name" placeholderTextColor="#77867b"
          onChangeText={value => { onChange(value); setShowSuggestions(true); }}
          onFocus={() => setShowSuggestions(true)} onSubmitEditing={() => setShowSuggestions(false)} />
        {teams.length > 0 && (
          <Pressable onPress={() => setShowSuggestions(!showSuggestions)} style={styles.arrow}
            accessibilityRole="button" accessibilityLabel={'Team suggestions for kit ' + kit}>
            <Icon name={showSuggestions ? 'chevron-up' : 'chevron-down'} color="#146c2e" size={17} />
          </Pressable>
        )}
      </View>
      {showSuggestions && suggestions.length > 0 && (
        <ScrollView style={styles.suggestions} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
          {suggestions.map(team => (
            <Pressable key={team.team_id} accessibilityRole="button" style={styles.option}
              onPress={() => chooseTeam(team.team_name)}>
              <Label style={styles.small}>{team.team_name}</Label>
            </Pressable>
          ))}
        </ScrollView>
      )}
    </>
  );
}

// A new job gets a fresh form. Typing in one kit leaves the other kit unchanged.
function TeamForm({ videoId, candidates, onConfirm, busy, batch = false, instructions }) {
  const { teams, renderKitPhoto } = useTeamKits();
  const [teamNames, setTeamNames] = useState({});
  const { width } = useWindowDimensions();
  const kitPhotos = sortedKitPhotos(candidates);
  const firstTeam = (teamNames[1] || '').trim();
  const secondTeam = (teamNames[2] || '').trim();
  const duplicate = firstTeam && secondTeam && !validTeamNames(firstTeam, secondTeam);
  const canConfirm = !busy && kitPhotos.length === 2 && validTeamNames(firstTeam, secondTeam);
  const stackKits = batch ? width < 560 : width < 380;
  let confirmLabel = batch ? 'Confirm teams and analyse chunk' : 'Confirm teams and continue';
  if (busy) confirmLabel = 'Confirming...';

  function changeTeam(kit, name) {
    setTeamNames(previous => ({ ...previous, [kit]: name }));
  }

  function submit() {
    const names = { team_1_name: firstTeam, team_2_name: secondTeam };
    onConfirm(names);
  }

  function renderKit(candidate) {
    const kit = candidate.cluster_id;
    return (
      <View key={kit} style={[stackKits ? styles.full : styles.half, styles.kit]}>
        {renderKitPhoto(candidate, videoId, batch)}
        <KitInput kit={kit} teams={teams} name={teamNames[kit] || ''}
          onChange={name => changeTeam(kit, name)} />
      </View>
    );
  }

  return (
    <View style={batch ? styles.full : styles.form}>
      <Label style={styles.instructions}>{instructions}</Label>
      <View style={stackKits ? styles.stacked : styles.kitRow}>
        {kitPhotos.map(renderKit)}
      </View>
      {!!duplicate && <Label style={styles.red}>Enter a different name for each detected team.</Label>}
      <Pressable onPress={submit} accessibilityRole="button" disabled={!canConfirm}
        style={[styles.confirm, batch && styles.batchButton, !canConfirm && styles.disabled]}>
        <Label style={[styles.confirmText, batch && styles.white]}>{confirmLabel}</Label>
      </Pressable>
    </View>
  );
}

function ProgressRing({ active, progress, frameStatus }) {
  const [turn] = useState(() => new Animated.Value(0));
  const circumference = 2 * Math.PI * 84;
  const rotation = turn.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });

  useEffect(() => {
    if (!active) return;
    const orbit = Animated.loop(Animated.timing(turn, {
      toValue: 1, duration: 3000, useNativeDriver: Platform.OS !== 'web',
    }));
    let visible = true;
    AccessibilityInfo.isReduceMotionEnabled().then(reduced => {
      if (visible && !reduced) orbit.start();
    });
    return () => {
      visible = false;
      orbit.stop();
    };
  }, [active, turn]);

  return (
    <View style={styles.ring} accessibilityRole="progressbar" accessibilityLabel="Analysis progress"
      accessibilityValue={{ min: 0, max: 100, now: progress, text: frameStatus || undefined }}>
      <Animated.View style={[styles.orbit, { transform: [{ rotate: rotation }] }]}>
        <View style={styles.dot} />
      </Animated.View>
      <Svg width={220} height={220} viewBox="0 0 220 220" style={styles.track}>
        <Circle cx={110} cy={110} r={84} fill="none" stroke="#13ec371a" strokeWidth={3} />
        {progress > 0 && <Circle cx={110} cy={110} r={84} fill="none" stroke={AppColors.primary} strokeWidth={3}
          strokeLinecap="round" strokeDasharray={[circumference, circumference]} strokeDashoffset={circumference * (1 - progress / 100)} />}
      </Svg>
      <View style={styles.center}><Icon name="trending-up" size={52} color={AppColors.primary} /></View>
      {!frameStatus && <Label style={styles.percent}>{progress}%</Label>}
    </View>
  );
}

export default function ProcessingScreen() {
  // 1. Logic for one video
  const navigate = useNavigate();
  const upload = useLocation().state;
  const [saved] = useState(getActiveAnalysis);
  const [job, setJob] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // Opening the page from Upload gives us a job ID. On refresh we can resume the saved job.
  let jobId = upload?.jobId || upload?.uploadResult?.job_id;
  let fileName = upload?.fileName || '';
  if (saved?.type === 'job') {
    if (!jobId) jobId = saved.id;
    if (!fileName && saved.id === jobId) fileName = saved.fileName;
  }

  // Check the job until it finishes, fails or the user leaves this screen.
  useEffect(() => {
    if (!jobId) return;
    const controller = new AbortController();
    const signal = controller.signal;
    let timer;

    async function checkJobStatus() {
      try {
        const jobStatus = await getJobStatus(jobId, signal);
        if (signal.aborted) return;
        setJob(jobStatus);

        if (jobStatus.status === 'failed') {
          forgetAnalysis('job', jobId);
          setError(jobStatus.error || 'Analysis failed.');
          return;
        }
        if (jobStatus.status === 'completed') {
          const result = await getJobResult(jobId, signal);
          if (signal.aborted) return;
          forgetAnalysis('job', jobId);

          // Replace the finished job so Back skips its progress screen.
          navigate('/summary', {
            replace: true,
            state: { matchId: result.match_id, result },
          });
          return;
        }

        // Still analysing or waiting for team confirmation. Check again later.
        if (!getActiveAnalysis()) rememberAnalysis('job', jobId, fileName);
        timer = setTimeout(checkJobStatus, JOB_CHECK_MS);
      } catch (err) {
        if (signal.aborted) return;
        if (err.status === 404) {
          forgetAnalysis('job', jobId);
          setJob({ status: 'missing', stage: 'This processing job is unavailable.' });
        }
        setError(err.message);
      }
    }
    checkJobStatus();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [jobId, fileName, navigate, attempt]);

  // The shared TeamForm sends the same field names as the Python router.
  async function submitTeamNames(names) {
    setSaving(true);
    setError('');
    try {
      await confirmTeams(jobId, names);
      setJob(current => ({ ...current, status: 'queued', stage: 'Team names confirmed' }));
      setAttempt(value => value + 1);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  function retryStatusCheck() {
    setError('');
    setAttempt(value => value + 1);
  }

  // Decide which step to highlight on the screen.
  const status = job?.status;
  const awaitingTeams = status === 'awaiting_team_confirmation';
  const jobEnded = ['completed', 'failed', 'missing'].includes(status);
  const active = Boolean(jobId && !awaitingTeams && !error && status !== 'failed');
  const teamsConfirmed = ['queued', 'processing', 'completed'].includes(status);
  const finalizing = teamsConfirmed && /summary|highlight|saving|complete/i.test(job?.stage || '');
  let currentStep = 0;
  if (finalizing) currentStep = 3;
  else if (teamsConfirmed) currentStep = 2;
  else if (awaitingTeams) currentStep = 1;

  const percent = Math.round(job?.progress_percent || 0);
  const progress = Math.max(0, Math.min(100, percent));
  const frameStatus = frameMessage(job, finalizing);
  let statusText = frameStatus || job?.stage || 'Connecting to analysis server...';
  if (!jobId) statusText = 'Upload a match video to begin.';

  let badge = 'LIVE ANALYSIS';
  if (awaitingTeams) badge = 'YOUR TURN';
  else if (error) badge = 'PAUSED';

  let heading = 'AI is analysing match footage...';
  if (!jobId) heading = 'Start a new analysis';
  else if (error) heading = 'Analysis needs attention';
  else if (awaitingTeams) heading = 'Confirm the detected teams';

  const canResume = Boolean(jobId && !jobEnded);

  function renderStep(step, index) {
    return (
      <View key={step} style={[styles.step, index === currentStep && styles.current]}>
        <View style={[styles.stepNumber, index <= currentStep && styles.done]}>
          {index < currentStep ? <Icon name="check" color="#07811d" size={14} /> :
            <Label style={[styles.number, index === currentStep && styles.green]}>{index + 1}</Label>}
        </View>
        <Label style={[styles.small, index > currentStep && styles.pending]}>{step}</Label>
      </View>
    );
  }

  // 2. Single-video screen
  return (
    <KeyboardAvoidingView style={styles.page} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.single} keyboardShouldPersistTaps="handled">
        <View style={styles.topGlow} />
        <View style={styles.bottomGlow} />
        <View style={[styles.content, awaitingTeams && styles.wide]}>
          <View style={[styles.header, awaitingTeams && styles.compactHeader]}>
            <Label style={styles.brand}>Football AI</Label>
            <View style={styles.badge}>
              <View style={styles.badgeDot} />
              <Label style={styles.badgeText}>{badge}</Label>
            </View>
          </View>
          <ProgressRing active={active} progress={progress} frameStatus={frameStatus} />
          <Label style={styles.heading}>{heading}</Label>
          <Label style={styles.status} accessibilityLiveRegion="polite">{statusText}</Label>
          {!!fileName && <Label style={styles.fileName}>File: {fileName}</Label>}

          {awaitingTeams && (
            <TeamForm key={jobId} videoId={jobId} candidates={job.team_candidates} busy={saving} onConfirm={submitTeamNames}
              instructions="Name the team wearing each pictured kit to continue the analysis." />
          )}

          {!!jobId && !awaitingTeams && (
            <View style={styles.steps}>
              {steps.map(renderStep)}
            </View>
          )}
          {!!error && (
            <View style={styles.alert}>
              <Label accessibilityRole="alert" style={styles.red}>{error}</Label>
              <Pressable onPress={retryStatusCheck} accessibilityRole="button" hitSlop={8}>
                <Label style={styles.retry}>Retry status check</Label>
              </Pressable>
            </View>
          )}
        </View>

        <View style={styles.footer}>
          <View style={styles.powered}>
            <Label style={styles.credit}>POWERED BY</Label>
            <View style={styles.dash} />
            <Label style={[styles.credit, styles.green]}>FOOTBALL INTELLIGENCE</Label>
          </View>
          <Pressable accessibilityRole="button" onPress={() => navigate(canResume ? '/home' : '/upload')}>
            <Label style={styles.footerButton}>{canResume ? 'Home' : 'Back to upload'}</Label>
          </Pressable>
          {canResume && <Label style={styles.footerText}>Return through Upload Match or AI Analyst to continue this analysis.</Label>}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

// One expandable video for each event returned by a completed chunk.
function BatchEvent({ event }) {
  const [open, setOpen] = useState(false);
  const details = goalOrFoulDetails(event);
  const fouled = details?.fouledPlayer;
  const video = event.clip_url || event.clipFileLocation;
  const time = event.timeSec ?? (event.clip_start_seconds + event.clip_offset_seconds);
  let label = event.description || event.eventName || event.event || event.eventType || 'Event';
  if (details) label = details.label + ' · ' + details.player + ' · ' + details.team;
  if (Number.isFinite(time)) label += ' · ' + time.toFixed(1) + 's';

  return (
    <View style={styles.event}>
      <Pressable style={styles.eventHeader} onPress={() => setOpen(!open)} accessibilityRole="button"
        accessibilityState={{ expanded: open }}>
        <Icon name={open ? 'chevron-down' : 'chevron-right'} color="#17342a" size={18} />
        <View style={styles.expand}>
          <Label>{label}</Label>
          {fouled && <Label>Fouled {fouled.label}{fouled.team ? ' · ' + fouled.team : ''}</Label>}
        </View>
      </Pressable>
      {open && !!video && <Clip src={resolveVideoUrl(video)} title={label} />}
      {open && !video && <Label>This event has no video highlight.</Label>}
    </View>
  );
}

// Multiple videos. Each chunk belongs to the same batch.
export function BatchAnalysis() {
  const navigate = useNavigate();
  // 1. Logic for multiple videos
  const { batchId } = useParams();
  const [savedBatch, setBatch] = useState(null);
  const [error, setError] = useState('');
  const [statusError, setStatusError] = useState('');
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);

  // Keep the previous batch off screen while the new batch loads.
  let batch = null;
  if (savedBatch?.batch_id === batchId) batch = savedBatch;

  // Stop checking this batch when the user leaves or refreshes it.
  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    let timer;

    async function checkBatchStatus() {
      try {
        const latestBatch = await getBatchStatus(batchId, signal);
        if (signal.aborted) return;
        setBatch(latestBatch);
        setStatusError('');
        if (latestBatch.status === 'completed') {
          forgetAnalysis('batch', batchId);
          navigate('/summary/batch/' + encodeURIComponent(batchId), { replace: true });
          return;
        }
        if (!getActiveAnalysis()) rememberAnalysis('batch', batchId);
        timer = setTimeout(checkBatchStatus, BATCH_CHECK_MS);
      } catch (err) {
        if (signal.aborted) return;
        setStatusError(err.message);
        if (err.status === 404) {
          forgetAnalysis('batch', batchId);
          setBatch(null);
          return;
        }
        timer = setTimeout(checkBatchStatus, BATCH_RETRY_MS);
      }
    }
    checkBatchStatus();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [batchId, refresh, navigate]);

  // The reel belongs to the whole batch. Teams, retry and exclude belong to one chunk.
  async function sendBatchAction(action, chunkId, names) {
    setBusy(true);
    setError('');
    try {
      if (action === 'retry-reel') {
        await retryBatchHighlight(batchId);
      } else {
        await updateChunk(batchId, chunkId, action, names);
      }
      setRefresh(value => value + 1);
    } catch (error) {
      setError(error.message);
    } finally {
      setBusy(false);
    }
  }

  let reelMessage = 'Your match will open when all included videos finish processing.';
  if (batch?.status === 'assembling') reelMessage = 'Preparing the match highlight reel…';

  let teamInstructions = 'Name the team wearing each kit in this clip.';
  if (batch?.shared_team_reference) {
    teamInstructions = 'Name the team in each photo once. The other clips will use these same kits.';
  }

  function renderEvent(event, index) {
    return <BatchEvent key={event.eventId || index} event={event} />;
  }

  function renderChunk(chunk) {
    const key = chunk.chunk_id + '-' + chunk.job_id;
    const result = chunk.result;
    const events = result?.events || [];
    const needsTeams = chunk.status === 'awaiting_team_confirmation' && !chunk.excluded;
    const canRetry = chunk.status === 'failed' && !chunk.excluded;
    const finished = chunk.status === 'completed';
    const progress = Math.max(0, Math.min(100, chunk.progress_percent || 0));
    let statusText = chunk.stage || chunk.status;
    if (chunk.excluded) statusText = 'Excluded from the match';

    let clockMessage = 'No confirmed match clock — upload-order fallback';
    if (chunk.clock) {
      clockMessage = `Match clock ${chunk.clock.label} (read ${chunk.clock.observed_at_seconds}s into the clip)`;
    }

    function confirmChunkTeams(names) {
      sendBatchAction('teams', chunk.chunk_id, names);
    }

    const scores = [];
    if (finished) {
      for (const team of result?.score_sheet || []) {
        scores.push(`${team.team_name} ${team.score}`);
      }
    }

    return (
      <View key={key} style={styles.batchCard}>
        <Label style={styles.chunkTitle}>Chunk {chunk.index + 1}: {chunk.name}</Label>
        <Label>{statusText}</Label>
        <Label style={styles.muted}>{clockMessage}</Label>
        {!chunk.excluded && (
          <View accessibilityRole="progressbar" accessibilityLabel={'Chunk ' + (chunk.index + 1) + ' progress'}
            accessibilityValue={{ min: 0, max: 100, now: progress }} style={styles.bar}>
            <View style={[styles.fill, { width: progress + '%' }]} />
          </View>
        )}
        {!!chunk.error && !chunk.excluded && <Label accessibilityRole="alert" style={styles.red}>{chunk.error}</Label>}
        {needsTeams && (
          <TeamForm batch videoId={key} candidates={chunk.team_candidates} busy={busy} instructions={teamInstructions}
            onConfirm={confirmChunkTeams} />
        )}
        {canRetry && (
          <View style={styles.actions}>
            <Pressable accessibilityRole="button" disabled={busy} style={[styles.batchButton, busy && styles.disabled]}
              onPress={() => sendBatchAction('retry', chunk.chunk_id)}>
              <Label style={styles.white}>Retry chunk</Label>
            </Pressable>
            <Pressable accessibilityRole="button" disabled={busy} style={[styles.batchButton, busy && styles.disabled]}
              onPress={() => sendBatchAction('exclude', chunk.chunk_id)}>
              <Label style={styles.white}>Exclude this failed chunk</Label>
            </Pressable>
          </View>
        )}
        {finished && (
          <>
            <Label>{scores.join(' — ')} · {events.length} detected events</Label>
            {events.length === 0 && <Label>No enabled events detected in this chunk.</Label>}
            {events.map(renderEvent)}
          </>
        )}
      </View>
    );
  }

  // 2. Multiple-video screen. Skip this page when a batch completes.
  return (
    <KeyboardAvoidingView style={styles.page} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.batchPage} keyboardShouldPersistTaps="handled">
        <View style={styles.actions}>
          <Pressable accessibilityRole="link" onPress={() => navigate('/home')} hitSlop={6}>
            <Label style={styles.link}>Home</Label>
          </Pressable>
          <Label>·</Label>
          <Pressable accessibilityRole="link" onPress={() => navigate('/upload')} hitSlop={6}>
            <Label style={styles.link}>Upload videos</Label>
          </Pressable>
        </View>
        <Label style={styles.batchTitle}>Match chunks</Label>
        {!batch && !statusError && <Label>Loading your batch…</Label>}
        {batch && <Label accessibilityLiveRegion="polite">{batch.completed} of {batch.total} included chunks analysed</Label>}
        {!!statusError && <Label accessibilityRole="alert" style={styles.red}>{statusError}</Label>}
        {!!error && <Label accessibilityRole="alert" style={styles.red}>{error}</Label>}
        {batch?.chunks.map(renderChunk)}
        {batch && (
          <View style={styles.batchCard}>
            <Label style={styles.chunkTitle}>Match highlights</Label>
            <Label>{reelMessage}</Label>
            {batch.status === 'assembly_failed' && (
              <>
                <Label accessibilityRole="alert" style={styles.red}>{batch.error}</Label>
                <Pressable accessibilityRole="button" disabled={busy} style={[styles.batchButton, busy && styles.disabled]}
                  onPress={() => sendBatchAction('retry-reel')}>
                  <Label style={styles.white}>Retry match highlight reel</Label>
                </Pressable>
              </>
            )}
          </View>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

// 3. Styles
const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: AppColors.backgroundLight },
  single: { flexGrow: 1, padding: 18, paddingTop: 28, overflow: 'hidden' },
  topGlow: { position: 'absolute', width: 250, height: 250, borderRadius: 125, top: -90, right: -70, backgroundColor: '#13ec3709' },
  bottomGlow: { position: 'absolute', width: 250, height: 250, borderRadius: 125, bottom: -80, left: -60, backgroundColor: '#13ec3709' },
  content: { width: '100%', maxWidth: 360, alignSelf: 'center', alignItems: 'center', marginVertical: 'auto', paddingTop: 12, paddingBottom: 24 },
  wide: { maxWidth: 600 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, width: '100%', maxWidth: 360, marginBottom: 38 },
  compactHeader: { marginBottom: 20 },
  brand: { fontSize: 18, fontWeight: '700', flexShrink: 1 },
  badge: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderColor: '#13ec371a', backgroundColor: '#ffffff80', borderRadius: 20, paddingVertical: 7, paddingHorizontal: 10 },
  badgeText: { fontSize: 9, fontWeight: '600', letterSpacing: 0.6 },
  badgeDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: AppColors.primary },
  ring: { width: 220, height: 220, backgroundColor: '#13ec3707', borderRadius: 110, marginBottom: 22, alignItems: 'center', justifyContent: 'center' },
  orbit: { position: 'absolute', borderColor: '#13ec3733', borderWidth: 1, borderRadius: 96, width: 192, height: 192, alignItems: 'center' },
  dot: { width: 8, height: 8, borderRadius: 4, marginTop: -4, backgroundColor: AppColors.primary },
  track: { position: 'absolute', transform: [{ rotate: '-90deg' }] },
  center: { width: 130, height: 130, backgroundColor: '#fff', borderRadius: 65, justifyContent: 'center', alignItems: 'center' },
  percent: { position: 'absolute', bottom: 20, right: 24, paddingHorizontal: 12, paddingVertical: 5, borderRadius: 12, backgroundColor: AppColors.primary, fontSize: 15, fontWeight: '700' },
  heading: { fontSize: 22, fontWeight: '600', lineHeight: 31, textAlign: 'center', maxWidth: 340, marginBottom: 10 },
  status: { fontSize: 14, lineHeight: 22, color: '#6f7c71', textAlign: 'center' },
  fileName: { fontSize: 11, marginTop: 8, color: '#6f7c71', textAlign: 'center' },
  steps: { width: '100%', gap: 10, marginTop: 24 },
  step: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 12, borderRadius: 12, backgroundColor: '#ffffff66' },
  current: { backgroundColor: '#fff' },
  stepNumber: { width: 22, height: 22, borderWidth: 1.5, borderColor: '#c6cec7', borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  done: { borderColor: '#0cb52a' },
  number: { fontSize: 11, color: '#9da69e' },
  green: { color: '#07811d' },
  pending: { color: '#9da69e' },
  small: { fontSize: 12, flexShrink: 1 },
  form: { width: '100%', marginTop: 24, padding: 18, backgroundColor: '#fff', borderRadius: 20, borderWidth: 1, borderColor: '#e5ece6' },
  instructions: { fontSize: 13, color: '#6f7c71', lineHeight: 20, marginBottom: 16 },
  full: { width: '100%' },
  half: { flex: 1, minWidth: 0 },
  kitRow: { flexDirection: 'row', gap: 16 },
  stacked: { gap: 16 },
  kit: { gap: 10 },
  photo: { width: '100%', height: 160, backgroundColor: '#f2f5f2', borderRadius: 12 },
  photoActions: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  refresh: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', padding: 8, gap: 6, borderRadius: 8, backgroundColor: '#e7f5eb' },
  refreshText: { fontSize: 12, color: '#146c2e' },
  fieldLabel: { fontSize: 12, fontWeight: '600' },
  inputRow: { flexDirection: 'row', borderWidth: 1, borderColor: '#dbe4dc', borderRadius: 10, backgroundColor: '#fafcfa' },
  input: { flex: 1, minWidth: 0, paddingHorizontal: 10, paddingVertical: 12, color: AppColors.textPrimary, fontFamily: FontFamily, fontSize: 14 },
  arrow: { alignItems: 'center', justifyContent: 'center', width: 32 },
  suggestions: { maxHeight: 144, backgroundColor: '#fafcfa', borderWidth: 1, borderColor: '#dbe4dc', borderRadius: 10 },
  option: { paddingVertical: 10, paddingHorizontal: 8 },
  confirm: { width: '100%', marginTop: 20, padding: 15, borderRadius: 12, backgroundColor: AppColors.primary, alignItems: 'center' },
  confirmText: { fontSize: 13, fontWeight: '700', textAlign: 'center' },
  disabled: { opacity: 0.5 },
  alert: { width: '100%', marginTop: 20, backgroundColor: '#fff3f0', borderColor: '#ffcdc5', borderWidth: 1, borderRadius: 12, padding: 16 },
  red: { color: '#a32620', fontSize: 13, lineHeight: 19 },
  retry: { marginTop: 12, color: '#a32620', textDecorationLine: 'underline' },
  footer: { alignItems: 'center', paddingVertical: 10 },
  powered: { flexDirection: 'row', gap: 8, alignItems: 'center', marginBottom: 18 },
  credit: { color: '#8a998d', fontSize: 8, letterSpacing: 1.2, fontWeight: '600' },
  dash: { width: 24, height: 1, backgroundColor: '#d8e2da' },
  footerButton: { paddingVertical: 8, paddingHorizontal: 16, color: '#5a6f5f', fontSize: 13 },
  footerText: { fontSize: 10, textAlign: 'center', color: '#829085', marginTop: 6 },
  batchPage: { maxWidth: 980, width: '100%', alignSelf: 'center', padding: 20, paddingTop: 28, paddingBottom: 80, gap: 16 },
  batchTitle: { fontSize: 28, fontWeight: '700', color: '#17342a' },
  batchCard: { borderRadius: 20, borderWidth: 1, borderColor: '#dfebe3', backgroundColor: '#fff', padding: 18, gap: 12 },
  chunkTitle: { fontSize: 20, fontWeight: '700', color: '#17342a' },
  muted: { color: '#62776a', fontSize: 14 },
  link: { color: '#087f35' },
  bar: { height: 8, borderRadius: 4, backgroundColor: '#e0e0e0', overflow: 'hidden' },
  fill: { height: '100%', backgroundColor: '#0a983b' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 },
  batchButton: { backgroundColor: '#078b36', borderRadius: 10, paddingVertical: 12, paddingHorizontal: 16 },
  white: { color: '#fff' },
  event: { gap: 10, borderWidth: 1, borderColor: '#dfebe3', padding: 12, borderRadius: 10 },
  eventHeader: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  expand: { flex: 1, gap: 4 },
});
