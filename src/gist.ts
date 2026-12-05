import { mergeStates, syncData, type SyncData } from './engine/merge';
import type { State } from './store';

/* ---------- GitHub Gist transport (pure, testable with a mocked fetch) ---------- */

const API = 'https://api.github.com';
export const GIST_FILE = 'it-english-progress.json';
const DESCRIPTION = 'IT English course progress (synced by the app)';

export class SyncError extends Error {}

function headers(token: string): HeadersInit {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

async function gh(token: string, path: string, init: RequestInit = {}): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`${API}${path}`, {
      ...init,
      cache: 'no-store',
      headers: { ...headers(token), ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
    });
  } catch {
    throw new SyncError('Нет связи с GitHub. Синхронизирую, когда появится интернет.');
  }
  if (res.status === 401) throw new SyncError('GitHub не принял токен: он неверный, истёк или отозван. Создай новый.');
  if (res.status === 403 || res.status === 429)
    throw new SyncError('GitHub отклонил запрос: у токена нет права «gist» или превышен лимит запросов.');
  return res;
}

async function gzipBase64(text: string): Promise<string> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

async function gunzipBase64(b64: string): Promise<string> {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).text();
}

/** File format: a small JSON wrapper around gzipped progress (keeps the gist small). */
export async function encodeData(d: SyncData): Promise<string> {
  return JSON.stringify({ format: 'it-english-sync', v: 1, savedAt: new Date().toISOString(), gz: await gzipBase64(JSON.stringify(d)) });
}

export async function decodeData(content: string): Promise<SyncData> {
  const wrap = JSON.parse(content) as { format?: string; gz?: string };
  if (wrap.format !== 'it-english-sync' || typeof wrap.gz !== 'string') throw new SyncError('Файл в gist повреждён или не от этого курса.');
  return syncData(JSON.parse(await gunzipBase64(wrap.gz)) as SyncData);
}

interface GistFile {
  content?: string;
  truncated?: boolean;
  raw_url?: string;
}

/** Returns null if the gist no longer exists. */
async function readGist(token: string, id: string): Promise<SyncData | null | 'empty'> {
  const res = await gh(token, `/gists/${id}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new SyncError(`GitHub ответил ошибкой ${res.status}.`);
  const gist = (await res.json()) as { files?: Record<string, GistFile> };
  const file = gist.files?.[GIST_FILE];
  if (!file) return 'empty';
  let content = file.content ?? '';
  if (file.truncated && file.raw_url) content = await (await fetch(file.raw_url, { cache: 'no-store' })).text();
  return decodeData(content);
}

async function findGist(token: string): Promise<string | undefined> {
  for (let page = 1; page <= 10; page++) {
    const res = await gh(token, `/gists?per_page=100&page=${page}`);
    if (!res.ok) throw new SyncError(`GitHub ответил ошибкой ${res.status}.`);
    const list = (await res.json()) as { id: string; files: Record<string, unknown> }[];
    const hit = list.find((g) => g.files && GIST_FILE in g.files);
    if (hit) return hit.id;
    if (list.length < 100) return undefined;
  }
  return undefined;
}

async function writeGist(token: string, id: string | undefined, content: string): Promise<string> {
  const body = JSON.stringify(
    id ? { files: { [GIST_FILE]: { content } } } : { description: DESCRIPTION, public: false, files: { [GIST_FILE]: { content } } },
  );
  const res = await gh(token, id ? `/gists/${id}` : '/gists', { method: id ? 'PATCH' : 'POST', body });
  if (!res.ok) throw new SyncError(`Не удалось сохранить прогресс в gist (ошибка ${res.status}).`);
  return ((await res.json()) as { id: string }).id;
}

/** Pull → merge → push (only if something changed). */
export async function syncCore(token: string, gistId: string | undefined, local: State): Promise<{ state: State; gistId: string; pushed: boolean }> {
  let id = gistId;
  let remote: SyncData | null | 'empty' = null;
  if (id) {
    remote = await readGist(token, id);
    if (remote === null) id = undefined; // deleted on GitHub: find another or create a new one
  }
  if (!id) {
    id = await findGist(token);
    if (id) remote = await readGist(token, id);
  }
  const remoteData = remote && remote !== 'empty' ? remote : null;
  const merged = remoteData ? mergeStates(local, remoteData) : local;
  const mergedJson = JSON.stringify(syncData(merged));
  const changed = !remoteData || JSON.stringify(syncData(remoteData)) !== mergedJson;
  if (changed || !id) id = await writeGist(token, id, await encodeData(syncData(merged)));
  return { state: merged, gistId: id, pushed: changed };
}

