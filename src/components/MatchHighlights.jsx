import { FouledPlayer } from './MatchEvents';
import { useState } from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';
import { useOutletContext } from '../navigation';
import { Clip, Label } from '../ui';
import { getEventVideos, resolveVideoUrl } from '../services/api';
import {
  eventClipPath, eventsForTeam, getGoalAssister, getGoalBuildUp, getEventCaption,
  isEventVisible, isPass, visibleClips,
} from '../services/eventVisibility';
import { PassList, PassPair } from './PassDetails';

// Each reel plays its own clips. After the last clip it waits for Play.
function VideoReel({ videos, title, wide = false, style }) {
  const [index, setIndex] = useState(0);

  function playNext() {
    if (index + 1 < videos.length) setIndex(index + 1);
    else setIndex(0);
  }

  return (
    <View style={[style || styles.card, wide && styles.reel]}>
      <Clip key={videos[index]} src={videos[index]} title={title}
        autoPlay={index > 0} onEnded={playNext} />
      <View style={styles.caption}>
        <Label style={styles.bold}>{title}</Label>
      </View>
    </View>
  );
}

export default function MatchHighlights({ match, team = '', sectionRef }) {
  const flags = useOutletContext() || {};
  const { width } = useWindowDimensions();
  let cardStyle = styles.card;
  if (width >= 1024) cardStyle = [styles.card, styles.half];
  const allEvents = (match.events || []).filter(isEventVisible);
  let events = eventsForTeam(allEvents, team);

  // Grouped passes already appear above the highlights. Never list them twice.
  if (flags.show_pass_count || flags.show_pass_details === false) {
    events = events.filter(event => !isPass(event));
  }

  // One clip can have several captions. Events without a video go at the bottom.
  const eventsWithoutClip = events.filter(event => !eventClipPath(event));
  let clips = visibleClips({ clips: match.clips, events }, resolveVideoUrl);
  let reelUrl = match.reel?.url || match.reelUrl;
  let teamVideos = [];
  if (team) {
    reelUrl = null;
    clips = clips.filter(clip => clip.events.length > 0);
    teamVideos = clips.map(clip => resolveVideoUrl(clip.url));
  }

  // All Teams can use a saved reel. One team uses only its own clips.
  function videosForType(type) {
    if (!team) return getEventVideos(events, type);

    const videos = [];
    for (const clip of clips) {
      for (const event of clip.events) {
        const eventType = event.eventType || event.event;
        if (eventType === type) {
          videos.push(resolveVideoUrl(clip.url));
          break; // Include a shared video once.
        }
      }
    }
    if (videos.length < 2) return []; // One clip already has a player below.
    return videos;
  }

  const showEventReels = match.separateGoalFoulReels ?? match.features?.separate_goal_foul_reels;
  let goalVideos = [];
  let foulVideos = [];
  if (showEventReels) {
    goalVideos = videosForType('goal');
    foulVideos = videosForType('foul');
  }

  // Both the video captions and the events without a video use this layout.
  function renderEvent(event, index) {
    const id = event.eventId ?? event.E_id ?? index;
    if (isPass(event) && flags.show_pass_details) {
      return (
        <View style={styles.event} key={id}>
          <Label style={styles.bold}>Pass · {event.teamName || event.team_name || 'Team unconfirmed'}</Label>
          <PassPair event={event} match={match} />
        </View>
      );
    }

    const details = getEventCaption(event, match);
    const { label, player, team, description, fouledPlayer } = details;
    let assister = null;
    let passes = [];
    if (flags.show_assister_on_goal) assister = getGoalAssister(event, match);
    if (flags.show_goal_build_up) passes = getGoalBuildUp(event, match);

    // Edit the text below each numbered video here.
    return (
      <View key={id} style={styles.event}>
        <Label style={styles.line}>
          <Label style={[styles.type, label.toLowerCase() === 'goal' && styles.goal]}>{label}</Label>
          {player ? ' · ' + player : ''}{team ? ' · ' + team : ''}
        </Label>
        {!!assister && (
          <Label style={styles.description}>Assisted by <Label style={styles.bold}>{assister}</Label></Label>
        )}
        {passes.length > 0 && (
          <View style={styles.buildUp}>
            <Label style={styles.buildUpTitle}>Goal build-up</Label>
            <PassList match={match} passes={passes} label="Passes leading to this goal" />
          </View>
        )}
        {!!description && <Label style={styles.description}>{description}</Label>}
        <FouledPlayer player={fouledPlayer} />
      </View>
    );
  }

  // Keep the complete reel above the selected team's clips.
  return (
    <View style={styles.section} ref={sectionRef}>
      <Label style={styles.heading}>{team || 'Match'} highlights</Label>
      {!reelUrl && clips.length === 0 && (
        <Label>No highlights are available for {team || 'this match'}.</Label>
      )}
      <View key={team}>
        {!!reelUrl && (
          <View style={[styles.card, styles.reel]}>
            <Clip src={resolveVideoUrl(reelUrl)} title="Match highlight reel" />
            <View style={styles.caption}>
              <Label style={styles.bold}>Match highlight reel</Label>
            </View>
          </View>
        )}
        {!!team && teamVideos.length > 1 && (
          <VideoReel videos={teamVideos} title={team + ' highlight reel'} wide />
        )}
        <View style={styles.grid}>
          {goalVideos.length > 0 && <VideoReel style={cardStyle} videos={goalVideos} title="Goal highlights" />}
          {foulVideos.length > 0 && <VideoReel style={cardStyle} videos={foulVideos} title="Foul highlights" />}
          {clips.map((clip, index) => (
            <View key={clip.url} style={cardStyle}>
              <Clip src={resolveVideoUrl(clip.url)} title={'Highlight ' + (index + 1)} />
              <View style={styles.caption}>
                <Label style={styles.bold}>Highlight {index + 1}</Label>
                {clip.events.map(renderEvent)}
                {clip.events.length === 0 && <Label style={styles.line}>{clip.event_types.join(' · ')}</Label>}
              </View>
            </View>
          ))}
        </View>
      </View>
      {eventsWithoutClip.length > 0 && (
        <View style={styles.noClip}>
          <Label style={styles.bold}>Events without a highlight</Label>
          {eventsWithoutClip.map(renderEvent)}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { width: '100%', maxWidth: 1328, paddingVertical: 24, paddingHorizontal: 16, alignSelf: 'center' },
  heading: { fontSize: 18, fontWeight: '700', marginBottom: 18 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 20 },
  card: {
    width: '100%', maxWidth: 640, backgroundColor: 'white',
    borderColor: '#e0e8e1', borderWidth: 1, borderRadius: 14, overflow: 'hidden',
  },
  half: { width: '48%' },
  reel: { alignSelf: 'center', maxWidth: 840, marginBottom: 24 },
  caption: { paddingHorizontal: 18, paddingVertical: 14 },
  bold: { fontSize: 14, fontWeight: '700' },
  event: { marginTop: 6 },
  line: { fontSize: 14, lineHeight: 21 },
  type: { color: '#44564b', fontWeight: '700', textTransform: 'capitalize' },
  goal: { color: '#167532' },
  description: { color: '#526056', fontSize: 14, lineHeight: 21 },
  buildUp: {
    marginTop: 12, paddingHorizontal: 14, paddingTop: 10, paddingBottom: 2,
    backgroundColor: '#f6faf7', borderColor: '#dce9df', borderWidth: 1, borderRadius: 10,
  },
  buildUpTitle: { fontSize: 14, marginBottom: 6, fontWeight: '700', color: '#145f32' },
  noClip: { marginTop: 24 },
});
