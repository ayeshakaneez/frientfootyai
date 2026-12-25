import { useEffect, useState } from 'react';
import { Alert, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import Feather from '@expo/vector-icons/Feather';
import { useVideoPlayer, VideoView } from 'expo-video';
import { AppColors } from './theme';

export function Icon({ name, size = 22, color = AppColors.textPrimary, ...props }) {
  return <Feather name={name} size={size} color={color} {...props} />;
}

// Use the same typeface on phones and in the laptop preview.
export function Label({ style, ...props }) {
  const weight = StyleSheet.flatten(style)?.fontWeight;
  let fontFamily = 'Lexend_400Regular';
  if (weight === 'bold' || Number(weight) >= 700) fontFamily = 'Lexend_700Bold';
  else if (Number(weight) >= 500) fontFamily = 'Lexend_600SemiBold';
  return <Text {...props} style={[styles.label, style, { fontFamily, fontWeight: 'normal' }]} />;
}

export function notify(title, message = '') {
  if (Platform.OS === 'web') window.alert([title, message].filter(Boolean).join('\n'));
  else Alert.alert(title, message);
}

export function confirmAction(title, message) {
  if (Platform.OS === 'web') return Promise.resolve(window.confirm(title + '\n' + message));
  return new Promise(resolve => {
    Alert.alert(title, message, [
      { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
      { text: 'Delete', style: 'destructive', onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) });
  });
}

// Long lists should only open a native video player when Play is tapped.
export function Clip({ src, title, style, autoPlay = false, ...events }) {
  const [opened, setOpened] = useState(false);
  if (!src) return <Label>Video unavailable.</Label>;
  if (Platform.OS !== 'web' && !opened && !autoPlay) {
    return (
      <Pressable style={[styles.clip, styles.preview, style]} onPress={() => setOpened(true)}
        accessibilityRole="button" accessibilityLabel={'Play ' + title}>
        <Icon name="play-circle" size={46} color="white" />
        <Label style={styles.videoTitle}>{title}</Label>
      </Pressable>
    );
  }
  return <Player key={src} src={src} title={title} style={style}
    autoPlay={opened || autoPlay} {...events} />;
}

function Player({ src, title, style, autoPlay, onEnded, onError }) {
  const [failed, setFailed] = useState(false);
  const player = useVideoPlayer(src, instance => {
    instance.loop = false;
    if (autoPlay) instance.play();
  });
  useEffect(() => {
    const end = player.addListener('playToEnd', () => onEnded?.());
    const status = player.addListener('statusChange', event => {
      if (event.status === 'error') {
        setFailed(true);
        onError?.(event.error);
      }
    });
    return () => { end.remove(); status.remove(); };
  }, [player, onEnded, onError]);
  if (failed) return <Label>Video unavailable.</Label>;
  return (
    <View style={[styles.clip, style]}>
      <VideoView player={player} style={StyleSheet.absoluteFill}
        nativeControls contentFit="contain" accessibilityLabel={title} />
    </View>
  );
}

const styles = StyleSheet.create({
  label: { fontSize: 14, color: AppColors.textPrimary },
  clip: { width: '100%', aspectRatio: 16 / 9, backgroundColor: '#101b13', overflow: 'hidden' },
  preview: { alignItems: 'center', justifyContent: 'center', gap: 8 },
  videoTitle: { fontSize: 13, color: '#fff' },
});
