import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';

// Restore only this app's settings. Keep them available while navigating.
const prefix = 'friendFooty.';
const values = new Map();
const listeners = new Set();

export async function restoreStorage() {
  const all = await AsyncStorage.getAllKeys();
  const keys = all.filter(key => key.startsWith(prefix));
  const records = await AsyncStorage.multiGet(keys);
  for (const [key, value] of records) values.set(key.slice(prefix.length), value);
}

function changed(key) {
  for (const listener of listeners) listener({ key });
}

export const storage = {
  getItem(key) {
    return values.get(key) ?? null;
  },
  setItem(key, value) {
    values.set(key, value);
    AsyncStorage.setItem(prefix + key, value).catch(console.warn);
    changed(key);
  },
  removeItem(key) {
    values.delete(key);
    AsyncStorage.removeItem(prefix + key).catch(console.warn);
    changed(key);
  },
  listen(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

// The Expo web preview can be open in more than one tab.
if (Platform.OS === 'web' && typeof window !== 'undefined') {
  window.addEventListener('storage', event => {
    if (event.key === null) {
      values.clear();
      changed(null);
    } else if (event.key.startsWith(prefix)) {
      const key = event.key.slice(prefix.length);
      if (event.newValue === null) values.delete(key);
      else values.set(key, event.newValue);
      changed(key);
    }
  });
}
