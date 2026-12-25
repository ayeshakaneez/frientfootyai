import { storage } from '../storage';
import { notify } from '../ui';
import { useEffect, useState } from 'react';
import { addFavorite, fetchFavorites, removeFavorite } from './api.js';

// Guest and signed-in accounts each have their own database switch.
export function databaseFavoritesEnabled(flags) {
  if (flags.authentication === false) {
    return flags.guest_favorites_backend === true;
  }
  return flags.favorite_matches_backend === true;
}

export default function useFavorites(flags) {
  const guest = flags.authentication === false;
  const saveInDatabase = databaseFavoritesEnabled(flags);
  const saveInBrowser = flags.favorite_matches && !saveInDatabase;

  // Keep browser and database storage separate. Only one of these is enabled.
  const database = useDatabaseFavorites(saveInDatabase, guest);
  const browser = useBrowserFavorites(saveInBrowser);
  if (saveInDatabase) return database;
  return browser;
}

// Example IDs are "match:25" for a video and "batch:abc" for a whole batch.
export function favoriteId(match) {
  if (match.batchId) return 'batch:' + match.batchId;
  const id = match.matchId ?? match.M_id;
  if (id == null) return null;
  return 'match:' + id;
}

// #region Local Favorites. These IDs stay in storage on this computer.
function useBrowserFavorites(enabled) {
  const [ids, setIds] = useState([]);

  // Keep two open tabs in sync when a favorite or the signed-in user changes.
  useEffect(() => {
    if (!enabled) return;
    function refresh() {
      setIds(readFavorites());
    }
    refresh();
    return storage.listen(refresh);
  }, [enabled]);

  function isFavorite(match) {
    return ids.includes(favoriteId(match));
  }

  function setFavorite(match, selected) {
    try {
      setIds(saveFavorite(match, selected));
    } catch {
      notify('Could not save Favorites. Check that local storage is enabled.');
    }
  }

  function forgetDeleted(match) {
    if (enabled && isFavorite(match)) setFavorite(match, false);
  }

  return { enabled, isFavorite, setFavorite, forgetDeleted };
}

// Local mode only. User 2 gets "footy.favorites.2" and guests get "footy.favorites.guest".
function accountKey() {
  const user = JSON.parse(storage.getItem('user') || 'null');
  const account = user?.userId ?? user?.email ?? 'guest';
  return 'footy.favorites.' + account;
}

export function readFavorites() {
  try {
    const text = storage.getItem(accountKey());
    const saved = JSON.parse(text || '[]');
    if (Array.isArray(saved)) return saved;
    return [];
  } catch {
    return [];
  }
}

export function saveFavorite(match, selected) {
  const id = favoriteId(match);
  if (!id) throw new Error('Missing match ID.');

  // Remove the old entry first so the same match can only appear once.
  const favorites = readFavorites().filter(savedId => savedId !== id);
  if (selected) favorites.push(id);
  storage.setItem(accountKey(), JSON.stringify(favorites));
  return favorites;
}

// #endregion

// #region SQL Favorites. The server uses the shared guest ID or checks a login token.
function loginToken() {
  try {
    const user = JSON.parse(storage.getItem('user'));
    return user?.favoriteToken;
  } catch {
    return null;
  }
}

function useDatabaseFavorites(enabled, guest) {
  const [ids, setIds] = useState([]);
  const [status, setStatus] = useState('loading');
  const [saving, setSaving] = useState(false);
  const [accountToken, setAccountToken] = useState(loginToken);
  let token = accountToken;
  if (guest) token = null;

  // A different tab may sign out or switch accounts.
  useEffect(() => {
    if (!enabled || guest) return;
    function syncAccount(event) {
      if (event.key === 'user' || event.key === null) setAccountToken(loginToken());
    }
    return storage.listen(syncAccount);
  }, [enabled, guest]);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();

    async function loadDatabaseFavorites() {
      if (!guest && !token) {
        setStatus('signin');
        return;
      }

      setStatus('loading');
      try {
        const saved = await fetchFavorites(token, controller.signal);
        if (controller.signal.aborted) return;
        setIds(saved);
        setStatus('ready');
      } catch (error) {
        if (controller.signal.aborted) return;
        if (!guest && error.status === 401) setStatus('signin');
        else setStatus('error');
      }
    }

    loadDatabaseFavorites();
    return () => controller.abort();
  }, [enabled, guest, token]);

  function isFavorite(match) {
    return status === 'ready' && ids.includes(favoriteId(match));
  }

  async function setFavorite(match, selected) {
    const id = favoriteId(match);
    setSaving(true);
    try {
      let updated;
      if (selected) {
        updated = await addFavorite(id, token);
      } else {
        updated = await removeFavorite(id, token);
      }

      // A different tab may have changed the account during the request.
      if (!guest && token !== loginToken()) return;
      setIds(updated);
    } catch (error) {
      if (!guest && token !== loginToken()) return;
      if (!guest && error.status === 401) setStatus('signin');
      notify('Could not update Favorites. ' + error.message);
    } finally {
      setSaving(false);
    }
  }

  // The History API already removed this card from SQL in the same transaction.
  function forgetDeleted(match) {
    const deletedId = favoriteId(match);
    setIds(saved => saved.filter(id => id !== deletedId));
  }

  return { enabled, status, saving, isFavorite, setFavorite, forgetDeleted };
}
// #endregion
