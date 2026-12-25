import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { storage } from '../storage';
import { goalOrFoulDetails, isEventVisible, highlightForScreen } from './eventVisibility.js';

// The app follows the address of this project's Metro server.
// A separate copy of FastAPI always listens on port 8002.
function apiAddress() {
  const custom = process.env.EXPO_PUBLIC_API_URL;
  if (custom) return custom.replace(/\/$/, '');
  if (Platform.OS === 'web') return 'http://' + window.location.hostname + ':8002';
  const host = Constants.expoConfig?.hostUri?.split(':')[0];
  return 'http://' + (host || '127.0.0.1') + ':8002';
}
export const API_BASE = apiAddress();

// The web picker gives a File. Android and iOS give a local file URI.
export function appendUpload(form, field, asset) {
  if (Platform.OS === 'web') {
    form.append(field, asset.file || asset, asset.name);
  } else {
    const type = asset.mimeType || (field === 'images' ? 'image/jpeg' : 'video/mp4');
    form.append(field, { uri: asset.uri, name: asset.name, type, size: asset.size });
  }
}

// #region Common requests
// Each function below supplies the path and the HTTP method.
async function request(path, method, options = {}) {
  const response = await fetch(API_BASE + path, { method, ...options });
  return readResponse(response);
}

// Use this for form fields sent as JSON. Videos and photos use FormData.
function postJson(path, fields) {
  return request(path, 'POST', {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(fields),
  });
}

// fetch() sends the request. This reads its JSON and reports any HTTP error to the screen.
async function readResponse(response) {
  let data = {};
  try {
    data = await response.json();
  } catch {
    // A successful delete may have no response body.
  }
  if (response.ok) return data;

  // FastAPI reports a message or a list of invalid fields.
  let message = data.detail || data.message || 'Backend request failed (' + response.status + ').';
  if (Array.isArray(data.detail)) {
    const messages = [];
    for (const field of data.detail) messages.push(field.msg);
    message = messages.join('; ');
  }
  const error = new Error(message);
  error.status = response.status;
  throw error;
}
// #endregion

// #region Match History and Home — processing.py
function fetchHistory() {
  return request('/api/history', 'GET');
}

export async function fetchAllMatches() {
  const matches = await fetchHistory();
  // Start one request per match. A match might be deleted while History loads.
  const cardRequests = [];
  for (const match of matches) {
    const requestForCard = loadMatchCard(match, { skipDeleted: true });
    cardRequests.push(requestForCard);
  }

  // Wait for every reply, then keep the cards in the original order.
  const cards = await Promise.all(cardRequests);
  return cards.filter(card => card !== null);
}

export async function fetchLatestMatch() {
  const matches = await fetchHistory();
  if (matches.length === 0) return null;
  return loadMatchCard(matches[0]);
}

// A batch has a single summary shared by all its clips.
function matchPath(matchId, batchId) {
  if (batchId) return '/api/batches/' + encodeURIComponent(batchId) + '/match';
  return '/api/matches/' + encodeURIComponent(matchId);
}

async function loadMatchCard(match, options = {}) {
  const path = matchPath(match.matchId, match.batchId);
  const response = await fetch(API_BASE + path, { method: 'GET' });
  // A match can be deleted in another tab while the list is loading.
  if (options.skipDeleted && response.status === 404) return null;
  const summary = await readResponse(response);

  // Put the scores in the same order as the teams on the card.
  const scores = [];
  const plays = summary.play || [];
  for (const team of summary.teams || []) {
    const score = plays.find(row => row.teamId === team.teamId);
    if (score) scores.push(score);
  }

  const events = summary.events || [];
  const eventCount = events.filter(isEventVisible).length;
  return { ...match, ...summary, play: scores, eventCount };
}

export function deleteMatch(match) {
  if (match.batchId) {
    return request('/api/batches/' + encodeURIComponent(match.batchId), 'DELETE');
  }

  const id = match.matchId || match.M_id;
  if (!id) throw new Error('This card has no match ID.');
  return request('/api/matches/' + encodeURIComponent(id), 'DELETE');
}
// #endregion

// #region Sign In, Sign Up and Favorites — users.py and favorites.py
export function signIn(credentials) {
  return postJson('/api/users/login', credentials);
}

export function signUp(user) {
  return postJson('/api/users/register', user);
}

// Signed-in requests send a token. Guest favorites use no login header.
function loginHeaders(token) {
  if (token) return { Authorization: 'Bearer ' + token };
}
export function signOut(token) {
  return request('/api/users/logout', 'POST', { headers: loginHeaders(token) });
}

export function fetchFavorites(token, signal) {
  return request('/api/favorites', 'GET', { headers: loginHeaders(token), signal });
}

export function addFavorite(cardId, token) {
  const path = '/api/favorites/' + encodeURIComponent(cardId);
  return request(path, 'PUT', { headers: loginHeaders(token) });
}

export function removeFavorite(cardId, token) {
  const path = '/api/favorites/' + encodeURIComponent(cardId);
  return request(path, 'DELETE', { headers: loginHeaders(token) });
}
// #endregion

// #region Teams, feature flags and player photos — teams.py, features.py and players.py
export function fetchTeams(signal) {
  return request('/api/teams', 'GET', { signal });
}

export function fetchPlayerTeams() {
  return request('/api/players/roster-teams', 'GET');
}

export function fetchFeatures(signal) {
  return request('/api/features', 'GET', { signal });
}

export function fetchRoster(signal) {
  return request('/api/players/roster', 'GET', { signal });
}

function playerPhotosPath(playerId) {
  return '/api/players/' + encodeURIComponent(playerId) + '/reference-images';
}

export function fetchPlayerPhotos(playerId) {
  return request(playerPhotosPath(playerId), 'GET');
}

export function uploadPlayerPhotos(playerId, form) {
  return request(playerPhotosPath(playerId), 'POST', { body: form });
}

export function deletePlayerPhoto(playerId, photoId) {
  const path = playerPhotosPath(playerId) + '/' + encodeURIComponent(photoId);
  return request(path, 'DELETE');
}
// #endregion

// #region Processing and team confirmation — processing.py
export function getJobStatus(jobId, signal) {
  return request('/api/processing/status/' + encodeURIComponent(jobId), 'GET', { signal });
}

export function confirmTeams(jobId, names) {
  return postJson('/api/processing/confirm-teams/' + encodeURIComponent(jobId), names);
}

export async function getJobResult(jobId, signal) {
  const path = '/api/processing/result/' + encodeURIComponent(jobId);
  const data = await request(path, 'GET', { signal });
  if (!data.result) throw new Error('The backend returned no analysis result.');
  return data.result;
}

// Multiple videos — batches.py
export function getBatchStatus(batchId, signal) {
  return request('/api/batches/' + encodeURIComponent(batchId), 'GET', { signal });
}

export function updateChunk(batchId, chunkId, action, data) {
  const batch = '/api/batches/' + encodeURIComponent(batchId);
  const path = batch + '/chunks/' + encodeURIComponent(chunkId) + '/' + action;
  // Retry and exclude send no fields. Team confirmation sends names.
  if (data === undefined) return request(path, 'POST');
  return postJson(path, data);
}

export function retryBatchHighlight(batchId) {
  const path = '/api/batches/' + encodeURIComponent(batchId) + '/retry-highlight';
  return request(path, 'POST');
}
// #endregion

// #region Match Summary — processing.py and batches.py
export function fetchBatchMatchSummary(batchId, signal) {
  return request(matchPath(null, batchId), 'GET', { signal });
}

export async function fetchMatchSummary(matchId) {
  try {
    return await request(matchPath(matchId), 'GET');
  } catch {
    // A freshly completed upload can still display its live result.
    return null;
  }
}

function writtenSummaryPath(matchId, batchId, team) {
  let path;
  if (batchId) path = '/api/batches/' + encodeURIComponent(batchId);
  else path = '/api/matches/' + encodeURIComponent(matchId);
  path += '/written-summary';
  if (team) path += '?team=' + encodeURIComponent(team);
  return path;
}

// GET reads the saved paragraph. POST asks Gemma to write a new one.
export function fetchSavedWrittenSummary(matchId, batchId, signal, team = '') {
  const path = writtenSummaryPath(matchId, batchId, team);
  return request(path, 'GET', { signal });
}

export function fetchWrittenSummary(matchId, batchId, signal, team = '') {
  const path = writtenSummaryPath(matchId, batchId, team);
  return request(path, 'POST', { signal });
}
// #endregion

// #region Highlights
export function resolveVideoUrl(rawPath) {
  if (!rawPath) return '';
  let clean = String(rawPath).replace(/\\/g, '/');
  if (clean.startsWith('http://') || clean.startsWith('https://')) return clean;
  if (!clean.startsWith('/')) clean = '/' + clean;
  return API_BASE + clean;
}

// Events can share a reel. Older matches use their individual clips in order.
export function getEventVideos(events, type) {
  const videos = [];
  for (const event of events) {
    const eventType = event.eventType || event.event;
    if (eventType !== type) continue;
    const path = event.typeReelUrl || event.clipFileLocation || event.clip_url;
    const url = resolveVideoUrl(path);
    if (url && !videos.includes(url)) videos.push(url);
  }
  return videos;
}

// Home uses the same saved matches as History. A batch already counts as one match.
export async function fetchHomeHighlights() {
  const matches = await fetchAllMatches();
  const groups = { All: [], Goals: [], Fouls: [], 'Master Highlights': [] };

  for (const match of matches) {
    const reel = match.reelUrl || match.reel?.url;
    if (reel) {
      groups['Master Highlights'].push({ match, videoPath: resolveVideoUrl(reel) });
    }

    for (const event of match.events || []) {
      const details = goalOrFoulDetails(event, match.occurBy);
      const path = event.clipFileLocation || event.video_path || event.VideoPath || event.clip_url;
      if (!details || !path) continue;

      const clip = { match, event, details, videoPath: resolveVideoUrl(path) };
      groups.All.push(clip);
      if (details.label === 'Goal') groups.Goals.push(clip);
      if (details.label === 'Foul') groups.Fouls.push(clip);
    }
  }
  // groups.All = groups.Goals.concat(groups.Fouls);

  return groups;
}

export async function fetchHighlights(matchId, batchId) {
  try {
    let summaries;
    if (batchId) {
      summaries = [await fetchBatchMatchSummary(batchId)];
    } else if (matchId) {
      summaries = [await fetchMatchSummary(matchId)];
    } else {
      summaries = await fetchAllMatches();
    }

    const highlights = [];
    for (const summary of summaries) {
      if (!summary) continue;
      let clipNumber = 0;
      for (const event of summary.events || []) {
        const path = event.clipFileLocation || event.video_path || event.VideoPath;
        if (!path) continue;
        clipNumber += 1;
        const videoPath = resolveVideoUrl(path);
        highlights.push(highlightForScreen(summary, event, videoPath, clipNumber));
      }
    }
    return highlights;
  } catch (error) {
    console.error('Error fetching highlights:', error);
    return [];
  }
}
// #endregion

// #region Upload a match
// Video upload. Add new fields in UploadScreen.jsx. The picker also supplies the file sizes for progress.
export async function uploadVideo(form, onAccepted) {
  const key = accountKey();
  if (getActiveAnalysis()) return;
  if (transfers.get(key)?.type === 'uploading') return;

  // One video starts a job. Multiple videos start one batch.
  let path = '/api/processing/submit-file';
  let field = 'video';
  if (form.getAll('videos').length > 0) {
    path = '/api/batches';
    field = 'videos';
  }
  const files = form.getAll(field);

  let bytes = 0;
  for (const file of files) bytes += file.size || 0;
  let label = files[0].name;
  if (files.length > 1) label = files.length + ' match chunks';

  const controller = new AbortController();
  const transfer = { type: 'uploading', controller, progress: 0, label, bytes };
  transfers.set(key, transfer);
  notify();

  function showProgress(progress) {
    if (controller.signal.aborted) return;
    transfers.set(key, { ...transfer, progress });
    notify();
  }

  try {
    const result = await sendVideoForm(path, form, showProgress, controller.signal);
    if (controller.signal.aborted) return;

    let record = { type: 'job', id: result.job_id, fileName: label };
    if (result.batch_id) {
      record = { type: 'batch', id: result.batch_id, fileName: label };
    }
    transfers.delete(key);

    // Only the account that started the upload should see its result.
    if (key === accountKey() && onAccepted) onAccepted(record);
    saveAnalysis(key, record);
  } catch (error) {
    if (controller.signal.aborted) return;
    transfers.set(key, { type: 'error', message: error.message || 'Upload failed.' });
    notify();
  }
}
// #endregion

// #region Upload progress, cancel and resume
// Resume or cancel. Transfers live in memory while files are being sent.
// After the server accepts them, save the ID so a refresh can reopen the job.
const transfers = new Map();
const watchers = new Set();

function accountKey() {
  const user = JSON.parse(storage.getItem('user') || 'null');
  const account = user?.userId ?? user?.email ?? 'guest';
  return 'footy.activeAnalysis.' + account;
}

function notify() {
  for (const refresh of watchers) refresh();
}

export function getActiveAnalysis() {
  const raw = storage.getItem(accountKey());
  if (!raw) return null;
  try {
    const record = JSON.parse(raw);
    if (!record?.id) return null;
    if (record.type === 'job' || record.type === 'batch') return record;
    return null;
  } catch {
    return null;
  }
}

function saveAnalysis(key, record) {
  storage.setItem(key, JSON.stringify(record));
  notify();
}

export function rememberAnalysis(type, id, fileName = '') {
  saveAnalysis(accountKey(), { type, id, fileName });
}

export function forgetAnalysis(type, id) {
  // A response from an old job must never clear a newer job.
  const saved = getActiveAnalysis();
  if (saved?.type === type && saved.id === id) {
    storage.removeItem(accountKey());
    notify();
  }
}

export function getUploadState() {
  const savedJob = getActiveAnalysis();
  if (savedJob) return savedJob;
  return transfers.get(accountKey()) || null;
}

// Our event updates this tab. The browser's storage event updates other tabs.
export function watchUpload(setState) {
  function refresh() {
    setState(getUploadState());
  }

  watchers.add(refresh);
  const unsubscribe = storage.listen(refresh);
  refresh();
  return () => {
    watchers.delete(refresh);
    unsubscribe();
  };
}

export function cancelTransfer() {
  const key = accountKey();
  const transfer = transfers.get(key);
  transfers.delete(key);
  transfer?.controller?.abort();
  notify();
}

// XMLHttpRequest lets the progress bar follow the upload and lets Cancel stop it.
function sendVideoForm(path, form, onProgress, signal) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', API_BASE + path);
    const abort = () => xhr.abort();
    xhr.upload.onprogress = event => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    };

    // The returned job_id or batch_id opens the correct processing screen.
    xhr.onload = () => {
      let data;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        reject(new Error('Invalid upload response from the backend.'));
        return;
      }
      if (xhr.status < 200 || xhr.status >= 300) {
        let message = 'Upload failed.';
        if (typeof data?.detail === 'string') message = data.detail;
        reject(new Error(message));
        return;
      }
      if (!data?.job_id && !data?.batch_id) {
        reject(new Error('The backend did not return an analysis ID.'));
        return;
      }
      resolve(data);
    };
    xhr.onerror = () => reject(new Error('Upload failed. Check the backend connection.'));
    xhr.onabort = () => reject(new Error('Upload cancelled'));
    xhr.onloadend = () => signal.removeEventListener('abort', abort);
    if (signal.aborted) {
      reject(new Error('Upload cancelled'));
      return;
    }
    signal.addEventListener('abort', abort, { once: true });
    xhr.send(form);
  });
}
// #endregion
