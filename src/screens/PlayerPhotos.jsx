import { useEffect, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { Picker } from '@react-native-picker/picker';
import * as DocumentPicker from 'expo-document-picker';
import { useNavigate, useOutletContext } from '../navigation';
import { Label } from '../ui';
import {
  fetchRoster, fetchPlayerPhotos, uploadPlayerPhotos, deletePlayerPhoto, appendUpload,
} from '../services/api';

export default function PlayerPhotos() {
  const flags = useOutletContext();
  const navigate = useNavigate();
  const [players, setPlayers] = useState([]);
  const [playerId, setPlayerId] = useState('');
  const [gallery, setGallery] = useState(null);
  const [files, setFiles] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // The dropdown uses the player's database ID, not the shirt number.
  useEffect(() => {
    if (!flags.player_reference_images) return;
    const controller = new AbortController();
    async function loadPlayers() {
      try {
        const roster = await fetchRoster(controller.signal);
        if (!controller.signal.aborted) setPlayers(roster);
      } catch (err) {
        if (!controller.signal.aborted) setError(err.message);
      }
    }
    loadPlayers();
    return () => controller.abort();
  }, [flags.player_reference_images]);

  function choosePlayer(id) {
    setPlayerId(String(id));
    setGallery(null);
    setFiles([]);
    setError('');
  }

  async function chooseImages() {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: 'image/*', multiple: true, copyToCacheDirectory: true,
      });
      if (result.canceled) return;
      setFiles(result.assets);
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }

  // Each button chooses an action. All three update the same gallery.
  function showPhotos() {
    return updateGallery('load');
  }

  function uploadPhotos() {
    return updateGallery('upload', files);
  }

  function removePhoto(imageId) {
    return updateGallery('remove', imageId);
  }

  async function updateGallery(action, value) {
    if (!/^\d+$/.test(playerId) || Number(playerId) < 1) {
      setError('Choose a player or enter a valid player ID.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (action === 'upload') {
        const form = new FormData();
        for (const file of value) appendUpload(form, 'images', file);
        const photos = await uploadPlayerPhotos(playerId, form);
        setGallery(photos);
        setFiles([]);
      } else {
        if (action === 'remove') {
          const imageId = value;
          await deletePlayerPhoto(playerId, imageId);
        }
        const photos = await fetchPlayerPhotos(playerId);
        setGallery(photos);
        if (action === 'load') setFiles([]);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView style={styles.page} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Pressable accessibilityRole="link" onPress={() => navigate('/home')} style={styles.back}>
        <Label style={styles.link}>Back to home</Label>
      </Pressable>
      <Label accessibilityRole="header" style={styles.title}>Player reference images</Label>
      {flags.loadFailed && <Label accessibilityRole="alert" style={styles.error}>Could not load settings. Refresh to try again.</Label>}
      {flags.player_reference_images === false && <Label>Player photos are disabled.</Label>}
      {flags.player_reference_images && (
        <View style={styles.card}>
          <Label style={styles.text}>Choose a player or enter a player ID to manage up to 10 reference images.</Label>
          <Label style={styles.field}>Roster player</Label>
          <View style={styles.inputBorder}>
            <Picker accessibilityLabel="Roster player" enabled={!busy} selectedValue={playerId}
              onValueChange={choosePlayer} style={styles.picker} itemStyle={styles.pickerLabel}
              mode="dropdown" dropdownIconColor="#0d1b10">
              <Picker.Item label="Choose a player" value="" />
              {players.map(player => (
                <Picker.Item key={player.id} value={String(player.id)}
                  label={player.team + ' — #' + player.number + ' ' + player.name} />
              ))}
            </Picker>
          </View>
          <Label style={styles.field}>Player ID</Label>
          <TextInput accessibilityLabel="Player ID" keyboardType="number-pad"
            style={[styles.inputBorder, styles.input]} value={playerId} editable={!busy}
            onChangeText={choosePlayer} onSubmitEditing={showPhotos} />
          <Pressable accessibilityRole="button" disabled={busy} style={[styles.button, busy && styles.disabled]}
            onPress={showPhotos}>
            <Label style={styles.buttonText}>Load reference images</Label>
          </Pressable>
          {!!error && <Label accessibilityRole="alert" style={styles.error}>{error}</Label>}

          {gallery && (
            <View>
              <Label accessibilityRole="header" style={styles.name}>
                {gallery.name} · {gallery.team} · #{gallery.jersey_no}
              </Label>
              <Label style={styles.text}>{gallery.images.length} of {gallery.max_images} images stored</Label>
              <Label style={styles.field}>Player photos</Label>
              <Pressable accessibilityRole="button" disabled={busy} onPress={chooseImages}
                style={[styles.inputBorder, styles.filePicker]}>
                <Label style={styles.link}>Choose files</Label>
                <Label style={styles.fileNames}>{files.length ? files.map(file => file.name).join(', ') : 'No files chosen'}</Label>
              </Pressable>
              <Pressable accessibilityRole="button" disabled={busy || !files.length}
                style={[styles.button, (busy || !files.length) && styles.disabled]} onPress={uploadPhotos}>
                <Label style={styles.buttonText}>Upload reference images</Label>
              </Pressable>
              {gallery.rejected?.length > 0 && (
                <Label style={styles.error}>Could not identify a player in {gallery.rejected.join(', ')}.</Label>
              )}
              {gallery.images.map(imageId => (
                <View key={imageId} style={styles.row}>
                  <Label style={styles.fileNames}>{imageId}</Label>
                  <Pressable accessibilityRole="button" accessibilityLabel={'Remove ' + imageId}
                    disabled={busy} style={[styles.remove, busy && styles.disabled]}
                    onPress={() => removePhoto(imageId)}>
                    <Label style={styles.removeText}>Remove</Label>
                  </Pressable>
                </View>
              ))}
            </View>
          )}
        </View>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: '#f6f8f6' },
  content: { alignSelf: 'center', width: '100%', maxWidth: 850, paddingTop: 24, paddingHorizontal: 20, paddingBottom: 48 },
  back: { alignSelf: 'flex-start', paddingVertical: 6 },
  link: { color: '#17612c', fontWeight: '600', fontSize: 15 },
  title: { fontSize: 26, fontWeight: '700', marginVertical: 18 },
  card: { borderWidth: 1, borderColor: '#e0e0e0', backgroundColor: 'white', borderRadius: 16, padding: 18 },
  text: { fontSize: 15, lineHeight: 23 },
  field: { fontSize: 15, marginTop: 16, marginBottom: 8 },
  inputBorder: { borderWidth: 1, borderColor: '#ddd', backgroundColor: 'white', borderRadius: 8, overflow: 'hidden' },
  picker: {
    color: '#0d1b10', width: '100%', backgroundColor: 'white', borderWidth: 0,
    ...Platform.select({ web: { paddingHorizontal: 12, height: 48 }, android: { height: 52 } }),
  },
  pickerLabel: { fontSize: 14, color: '#0d1b10' },
  input: { fontSize: 16, color: '#0d1b10', padding: 12, minHeight: 48 },
  button: { alignSelf: 'flex-start', backgroundColor: '#13ec37', borderRadius: 8, paddingVertical: 12, paddingHorizontal: 18, marginTop: 16 },
  buttonText: { fontSize: 15, fontWeight: '600', textAlign: 'center' },
  disabled: { opacity: 0.6 },
  error: { color: '#a12222', fontSize: 15, marginTop: 12, lineHeight: 22 },
  name: { fontSize: 19, fontWeight: '700', marginTop: 24, marginBottom: 8 },
  filePicker: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12 },
  fileNames: { flex: 1, fontSize: 14 },
  row: { flexDirection: 'row', alignItems: 'center', marginTop: 14, gap: 12 },
  remove: { paddingVertical: 11, paddingHorizontal: 18, borderRadius: 8, backgroundColor: '#fff0f0' },
  removeText: { fontSize: 15, fontWeight: '600', color: '#a12222' },
});

