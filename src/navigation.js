import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { BackHandler, Platform } from 'react-native';

export const Navigation = createContext(null);
export function useNavigate() { return useContext(Navigation).navigate; }
export function useLocation() { return useContext(Navigation).location; }
export function useOutletContext() { return useContext(Navigation).flags; }

// Both /batches/ID and /summary/batch/ID end with the batch ID.
// The same <Route path="..." element={...} /> lines work in both App.jsx files.
// The :batchId part stands for a real batch number in the current address.
export function Route({ path, element }) {
  const { pathname } = useLocation();
  if (pathname === path) return element;
  if (path.endsWith('/:batchId') && pathname.startsWith(path.split(':')[0])) return element;
  return null;
}

// Use <Navigate> for an automatic redirect, and navigate() inside a button.
export function Navigate({ to, replace = false, state }) {
  const navigate = useNavigate();
  useEffect(() => {
    navigate(to, { replace, state });
  }, [navigate, to, replace, state]);
  return null;
}

export function useParams() {
  const { pathname } = useLocation();
  if (pathname.startsWith('/batches/') || pathname.startsWith('/summary/batch/')) {
    return { batchId: decodeURIComponent(pathname.split('/').pop()) };
  }
  return {};
}

function readPath(url, state = null) {
  const start = url.indexOf('?');
  if (start < 0) return { pathname: url, search: '', state };
  return { pathname: url.slice(0, start), search: url.slice(start), state };
}

const web = Platform.OS === 'web' && typeof window !== 'undefined';

function firstPage() {
  if (!web) return readPath('/');
  return readPath(window.location.pathname + window.location.search, window.history.state?.footy);
}

export function usePages() {
  const [location, setLocation] = useState(firstPage);
  const previous = useRef([]);

  // A button calls navigate('/summary', { state: { matchId } }).
  const navigate = useCallback((url, options = {}) => {
    if (url === -1) {
      if (web && window.history.state?.footyDepth) {
        window.history.back();
        return;
      }
      if (!web) {
        setLocation(previous.current.pop() || readPath('/home'));
        return;
      }
      url = '/home';
      options = { replace: true };
    }
    const next = readPath(url, options.state);
    if (web) {
      const depth = window.history.state?.footyDepth || 0;
      const data = { footy: next.state, footyDepth: options.replace ? depth : depth + 1 };
      if (options.replace) window.history.replaceState(data, '', url);
      else window.history.pushState(data, '', url);
    } else if (!options.replace) {
      previous.current.push(current.current);
    }
    current.current = next;
    setLocation(next);
  }, []);

  const current = useRef(location);
  useEffect(() => {
    current.current = location;
  }, [location]);

  useEffect(() => {
    if (web) {
      const update = () => setLocation(firstPage());
      window.addEventListener('popstate', update);
      return () => window.removeEventListener('popstate', update);
    }
    const listener = BackHandler.addEventListener('hardwareBackPress', () => {
      if (previous.current.length === 0) return false;
      navigate(-1);
      return true;
    });
    return () => listener.remove();
  }, [navigate]);
  return { location, navigate };
}
