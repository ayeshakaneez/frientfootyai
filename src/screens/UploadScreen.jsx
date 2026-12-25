import { useEffect, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { Navigate, useLocation, useNavigate, useOutletContext } from '../navigation';
import { storage } from '../storage';
import { AppColors } from '../theme';
import { Icon, Label } from '../ui';
import { appendUpload, cancelTransfer, getUploadState, uploadVideo, watchUpload } from '../services/api';

// 1. Upload rules. The server checks these limits too.
const MAX_VIDEOS = 20;
const MAX_GB_PER_VIDEO = 2;
const BYTES_PER_MB = 1024 * 1024;
const MAX_BYTES_PER_VIDEO = MAX_GB_PER_VIDEO * 1024 * BYTES_PER_MB;

const fileRules = `Choose up to ${MAX_VIDEOS} MP4, MOV, AVI or MKV videos, each no larger than ${MAX_GB_PER_VIDEO} GB.`;

export default function UploadScreen() {
  const navigate = useNavigate();
  const location = useLocation();
  const flags = useOutletContext();
  const [selectedFiles, setSelectedFiles] = useState([]);
  const [validationError, setValidationError] = useState('');
  const [upload, setUpload] = useState(getUploadState);
  const [submittedHere, setSubmittedHere] = useState(null);
  const [picking, setPicking] = useState(false);

  const allowBatch = flags.batch_uploads !== false;
  // The transfer continues even if we leave this page. Stop listening on exit.
  useEffect(() => {
    const stopWatching = watchUpload(setUpload);
    return stopWatching;
  }, []);

  const fileCount = selectedFiles.length;
  const multipleVideos = fileCount > 1;
  let selectionLabel = selectedFiles[0]?.name;
  let successMessage = selectionLabel + ' is ready for AI analysis.';
  if (multipleVideos) {
    selectionLabel = fileCount + ' match chunks';
    successMessage = fileCount + ' chunks are ready for AI analysis.';
  }

  let totalBytes = 0;
  for (const file of selectedFiles) {
    totalBytes += file.size || 0;
  }
  const totalMegabytes = (totalBytes / BYTES_PER_MB).toFixed(1);

  const isUploading = upload?.type === 'uploading';
  const progress = (upload?.progress || 0) * 100;
  const progressPercent = Math.max(0, Math.min(100, Math.round(progress)));
  let errorMessage = validationError;
  if (!errorMessage && upload?.type === 'error') errorMessage = upload.message;

  // Android opens the file picker here. Start Upload sends the form later.
  async function handleFileSelect() {
    setPicking(true);
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: Platform.OS === 'web' ? '.mp4,.mov,.avi,.mkv' : 'video/*',
        multiple: allowBatch,
        copyToCacheDirectory: Platform.OS === 'ios',
        base64: false,
      });
      if (result.canceled || !result.assets?.length) return;
      // The web form uses the file itself, so release the picker's unused preview URL.
      if (Platform.OS === 'web') {
        for (const file of result.assets) {
          if (file.file && file.uri?.startsWith('blob:')) URL.revokeObjectURL(file.uri);
        }
      }
      const files = result.assets;
      setSelectedFiles(files);
      setValidationError('');
      if (upload?.type === 'error') cancelTransfer();
    } catch (err) {
      setValidationError(err.message || 'Could not open the video picker.');
    } finally {
      setPicking(false);
    }
  }

  // The first video supplies the team kit photos for the whole match.
  function moveFile(fromIndex, toIndex) {
    const reordered = [...selectedFiles];
    reordered[fromIndex] = selectedFiles[toIndex];
    reordered[toIndex] = selectedFiles[fromIndex];
    setSelectedFiles(reordered);
  }

  function startUpload() {
    if (fileCount === 0 || isUploading) return;
    if (multipleVideos && !allowBatch) {
      setValidationError('Multiple-video uploads are disabled. Choose one video.');
      return;
    }
    if (fileCount > MAX_VIDEOS) {
      setValidationError(fileRules);
      return;
    }

    // Python expects "video" for one file and "videos" for each file in a batch.
    let field = 'video';
    if (multipleVideos) field = 'videos';
    const form = new FormData();
    for (const file of selectedFiles) {
      const validType = /\.(mp4|mov|avi|mkv)$/i.test(file.name);
      if (file.size === 0) {
        setValidationError('Choose a non-empty video file.');
        return;
      }
      if (!validType || file.size > MAX_BYTES_PER_VIDEO) {
        setValidationError(fileRules);
        return;
      }
      appendUpload(form, field, file);
    }
    setValidationError('');
    // Anonymous uploads leave the optional database user ID empty.
    if (flags.authentication !== false) {
      const user = JSON.parse(storage.getItem('user') || 'null');
      if (user?.userId) form.append('user_id', String(user.userId));
    }
    uploadVideo(form, setSubmittedHere);
  }

  function cancelUpload() {
    cancelTransfer();
    setSelectedFiles([]);
    setValidationError('');
  }

  // The server returns a job ID for one video or a batch ID for several.
  let processingPath;
  let processingState;
  if (upload?.type === 'batch') {
    processingPath = '/batches/' + encodeURIComponent(upload.id);
  } else if (upload?.type === 'job') {
    processingPath = '/processing';
    processingState = { jobId: upload.id, fileName: upload.fileName };
  }

  const uploadComplete = Boolean(processingPath);
  const showPicker = !isUploading && !uploadComplete;
  const showHome = location.pathname !== '/home' && !showPicker;

  // 2. Screen (JSX)
  // A fresh upload shows Generate Summary. Returning from Home resumes it directly.
  if (processingPath) {
    const startedHere = submittedHere?.type === upload.type && submittedHere.id === upload.id;
    if (!startedHere) return <Navigate replace to={processingPath} state={processingState} />;
  }

  // Change these buttons to edit the order of the clips.
  function renderFile(file, index) {
    return (
      <View key={file.name + index} style={styles.row}>
        <Label style={styles.flex}>{index + 1}. {file.name}</Label>
        <Pressable disabled={index === 0} onPress={() => moveFile(index, index - 1)}
          accessibilityRole="button" accessibilityLabel={'Move ' + file.name + ' earlier'} style={styles.arrow}>
          <Icon name="arrow-up" size={19} color={index === 0 ? '#bdbdbd' : AppColors.textPrimary} />
        </Pressable>
        <Pressable disabled={index === fileCount - 1} onPress={() => moveFile(index, index + 1)}
          accessibilityRole="button" accessibilityLabel={'Move ' + file.name + ' later'} style={styles.arrow}>
          <Icon name="arrow-down" size={19} color={index === fileCount - 1 ? '#bdbdbd' : AppColors.textPrimary} />
        </Pressable>
      </View>
    );
  }

  return (
    <View style={styles.page}>
      <View style={styles.header}>
        <Pressable onPress={() => navigate(-1)} accessibilityRole="button" accessibilityLabel="Back" style={styles.back}>
          <Icon name="chevron-left" size={19} color={AppColors.textPrimary} />
        </Pressable>
        <Label style={styles.title}>New Analysis</Label>
        {showHome ? (
          <Pressable onPress={() => navigate('/home')} accessibilityRole="link" hitSlop={8}>
            <Label style={styles.link}>Home</Label>
          </Pressable>
        ) : <View style={styles.spacer} />}
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        <Label style={styles.heading}>Match Upload</Label>
        <Label style={styles.subtitle}>
          {allowBatch ? 'Upload one video or multiple chunks from the same match.' : 'Upload one match video.'}
        </Label>

        {showPicker && (
          <View style={styles.zone}>
            <View style={styles.icon}>
              <Icon name="upload" size={32} color={AppColors.primary} />
            </View>
            <Label style={styles.title}>Upload match video</Label>
            <Label style={styles.description}>
              {allowBatch ? 'Select up to ' + MAX_VIDEOS + ' videos from one match. Each chunk keeps its own events.' : 'Select one video.'}
            </Label>
            <Pressable onPress={handleFileSelect} disabled={picking} style={styles.select} accessibilityRole="button">
              <Label style={styles.selectText}>{allowBatch ? 'Select Video(s)' : 'Select Video'}</Label>
            </Pressable>

            {fileCount > 0 && (
              <View style={styles.selection}>
                <Label style={styles.selected}>✓ {selectionLabel} ({totalMegabytes} MB)</Label>
                {multipleVideos && (
                  <View style={styles.fileList}>
                    <Label>Choose the first clip for team kit confirmation. Highlights follow the match clock when available, then upload order.</Label>
                    {selectedFiles.map(renderFile)}
                  </View>
                )}
                <Pressable accessibilityRole="button" style={styles.start} onPress={startUpload}>
                  <Label style={styles.actionText}>Start Upload</Label>
                </Pressable>
              </View>
            )}
            <Label style={styles.types}>MP4, MOV, AVI, MKV · up to 2 GB per video</Label>
          </View>
        )}

        {isUploading && (
          <View style={styles.progressCard}>
            <Label style={styles.actionText}>Upload Progress</Label>
            <View style={styles.row}>
              <View style={styles.film}>
                <Icon name="film" size={24} color={AppColors.primary} />
              </View>
              <View style={styles.flex}>
                <Label numberOfLines={1} style={styles.fileName}>{upload.label}</Label>
                <Label style={styles.size}>{((upload.bytes || 0) / BYTES_PER_MB).toFixed(2)} MB</Label>
              </View>
              <Pressable onPress={cancelUpload} accessibilityLabel="Cancel upload" accessibilityRole="button" hitSlop={12}>
                <Icon name="x" color="#9e9e9e" size={24} />
              </Pressable>
            </View>
            <View style={styles.row}>
              <Label style={styles.flex}>Uploading to AI Engine...</Label>
              <Label>{progressPercent}%</Label>
            </View>
            <View style={styles.track} accessibilityRole="progressbar" accessibilityLabel="Video upload"
              accessibilityValue={{ min: 0, max: 100, now: progressPercent }}>
              <View style={[styles.fill, { width: progressPercent + '%' }]} />
            </View>
          </View>
        )}

        {uploadComplete && (
          <View style={styles.success}>
            <View style={styles.icon}><Icon name="check-circle" size={40} color={AppColors.primary} /></View>
            <Label style={styles.successTitle}>Upload Complete!</Label>
            <Label style={styles.description}>
              {successMessage}
            </Label>
          </View>
        )}

        {!!errorMessage && <Label accessibilityRole="alert" style={styles.error}>{errorMessage}</Label>}
        <Label style={styles.hint}>After upload, identify the two teams from detected player images.</Label>
        <View style={styles.info}>
          <Icon name="info" color="#2196f3" size={20} />
          <Label style={styles.infoText}>You can return Home during analysis. Open Upload Match or the AI Analyst tab to check progress and confirm teams.</Label>
        </View>
      </ScrollView>

      {uploadComplete && (
        <View style={styles.footer}>
          <Pressable style={styles.generate} onPress={() => navigate(processingPath, { state: processingState })} accessibilityRole="button">
            <Icon name="star" size={20} color={AppColors.textPrimary} />
            <Label style={styles.actionText}>Generate Summary</Label>
          </Pressable>
          <Label style={styles.terms}>By proceeding, you agree to our Terms of Service</Label>
        </View>
      )}
      {isUploading && <Label style={styles.terms}>Uploading... {progressPercent}%</Label>}
    </View>
  );
}

// 3. Styles
const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: AppColors.backgroundLight },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 16 },
  back: { width: 40, height: 40, borderRadius: 20, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center', elevation: 1 },
  spacer: { width: 40 },
  link: { color: '#087f35', fontSize: 14 },
  title: { fontSize: 18, fontWeight: '700', textAlign: 'center' },
  content: { padding: 20, flexGrow: 1 },
  heading: { fontSize: 24, fontWeight: '700', marginBottom: 4 },
  subtitle: { color: '#757575', fontSize: 14, marginBottom: 24 },
  zone: { paddingVertical: 32, paddingHorizontal: 16, borderWidth: 2, borderStyle: 'dashed', borderColor: '#13ec3766', borderRadius: 16, backgroundColor: '#ffffff80', alignItems: 'center' },
  icon: { width: 64, height: 64, borderRadius: 32, backgroundColor: '#13ec371a', alignItems: 'center', justifyContent: 'center', marginBottom: 16 },
  description: { fontSize: 14, marginTop: 8, marginBottom: 20, paddingHorizontal: 16, textAlign: 'center', color: '#757575' },
  select: { minHeight: 48, backgroundColor: AppColors.primary, borderRadius: 24, paddingHorizontal: 24, justifyContent: 'center' },
  selectText: { fontSize: 14, fontWeight: '700' },
  selection: { marginTop: 12, width: '100%' },
  selected: { color: '#078b36', fontWeight: '600', fontSize: 14, textAlign: 'center' },
  fileList: { marginTop: 12, gap: 8 },
  row: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  flex: { flex: 1 },
  arrow: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  start: { minHeight: 48, marginTop: 16, borderRadius: 24, backgroundColor: AppColors.primary, alignItems: 'center', justifyContent: 'center' },
  actionText: { fontSize: 16, fontWeight: '700' },
  types: { fontSize: 10, color: '#888', fontWeight: '600', letterSpacing: 1.5, textAlign: 'center', marginTop: 12 },
  progressCard: { backgroundColor: '#fff', padding: 16, borderRadius: 16, gap: 14 },
  film: { width: 48, height: 48, backgroundColor: '#13ec371a', borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  fileName: { fontSize: 14, fontWeight: '600' },
  size: { fontSize: 12, color: '#078b36' },
  track: { height: 8, backgroundColor: '#e0e0e0', borderRadius: 4, overflow: 'hidden' },
  fill: { height: '100%', backgroundColor: AppColors.primary },
  success: { paddingVertical: 32, paddingHorizontal: 16, borderRadius: 16, backgroundColor: '#fff', alignItems: 'center' },
  successTitle: { fontSize: 20, fontWeight: '700' },
  error: { marginTop: 16, padding: 16, borderWidth: 1, borderRadius: 12, borderColor: '#ffcdd2', color: '#b71c1c', backgroundColor: '#fff3f0' },
  hint: { marginTop: 6 },
  info: { flexDirection: 'row', gap: 12, borderRadius: 12, marginTop: 24, padding: 16, backgroundColor: '#2196f30d' },
  infoText: { color: '#1976bc', flex: 1, fontSize: 12, lineHeight: 18 },
  footer: { padding: 20 },
  generate: { flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center', minHeight: 56, borderRadius: 16, backgroundColor: AppColors.primary },
  terms: { fontSize: 11, color: '#818781', textAlign: 'center', marginVertical: 12 },
});
