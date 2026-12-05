import { create } from 'zustand';
import { mergeStates, syncData } from './engine/merge';
import { SyncError, syncCore } from './gist';
import { exportState, useStore } from './store';

/* ---------- Device config + auto sync ---------- */

const KEY = 'it-english-sync';

export interface SyncConfig {
  token: string;
  gistId?: string;
  lastSync?: string;
}

export function getSyncConfig(): SyncConfig | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as SyncConfig) : null;
  } catch {
    return null;
  }
}

function saveSyncConfig(c: SyncConfig | null) {
  try {
    if (c) localStorage.setItem(KEY, JSON.stringify(c));
    else localStorage.removeItem(KEY);
  } catch {
    /* storage unavailable */
  }
}

export type SyncState = 'off' | 'idle' | 'syncing' | 'error';

export const useSync = create<{ state: SyncState; error: string; lastSync: string; gistId: string }>(() => {
  const c = getSyncConfig();
  return { state: c ? 'idle' : 'off', error: '', lastSync: c?.lastSync ?? '', gistId: c?.gistId ?? '' };
});

let running: Promise<boolean> | null = null;
let applying = false;
let timer: ReturnType<typeof setTimeout> | undefined;

/** Syncs now. Resolves true on success. Concurrent calls share one run. */
export function syncNow(): Promise<boolean> {
  if (running) return running;
  const cfg = getSyncConfig();
  if (!cfg) return Promise.resolve(false);
  clearTimeout(timer);
  timer = undefined;
  useSync.setState({ state: 'syncing', error: '' });
  running = (async () => {
    try {
      const r = await syncCore(cfg.token, cfg.gistId, exportState());
      // Progress may have changed while we were waiting on the network: merge it in, don't overwrite.
      const merged = mergeStates(exportState(), r.state);
      applying = true;
      useStore.setState(syncData(merged));
      applying = false;
      const lastSync = new Date().toISOString();
      if (getSyncConfig()) saveSyncConfig({ ...cfg, gistId: r.gistId, lastSync });
      useSync.setState({ state: getSyncConfig() ? 'idle' : 'off', lastSync, gistId: r.gistId });
      return true;
    } catch (e) {
      applying = false;
      useSync.setState({ state: 'error', error: e instanceof SyncError ? e.message : `Ошибка синхронизации: ${String(e)}` });
      return false;
    } finally {
      running = null;
    }
  })();
  return running;
}

/** First connect on this device: checks the token and pulls/creates the gist. */
export async function connectSync(token: string): Promise<boolean> {
  saveSyncConfig({ token: token.trim() });
  const ok = await syncNow();
  if (!ok) {
    const error = useSync.getState().error;
    saveSyncConfig(null);
    useSync.setState({ state: 'off', error });
  }
  return ok;
}

export function disconnectSync() {
  clearTimeout(timer);
  saveSyncConfig(null);
  useSync.setState({ state: 'off', error: '', lastSync: '', gistId: '' });
}

const DATA_KEYS = ['completed', 'activeDays', 'cards', 'mistakes', 'positions', 'placement', 'reviewsByDay'] as const;

/** Starts background sync: on start, after changes (debounced), when the app is shown/hidden or back online. */
export function startAutoSync(): () => void {
  const schedule = (ms: number) => {
    if (!getSyncConfig()) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      void syncNow();
    }, ms);
  };
  const unsub = useStore.subscribe((s, prev) => {
    if (applying) return;
    if (DATA_KEYS.some((k) => s[k] !== prev[k])) schedule(15_000);
  });
  const onVisibility = () => {
    if (!getSyncConfig()) return;
    if (document.visibilityState === 'hidden') {
      if (timer) void syncNow();
    } else {
      const last = useSync.getState().lastSync;
      if (!last || Date.now() - new Date(last).getTime() > 60_000) void syncNow();
    }
  };
  const onOnline = () => schedule(1_000);
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('online', onOnline);
  if (getSyncConfig()) void syncNow();
  return () => {
    unsub();
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('online', onOnline);
  };
}
