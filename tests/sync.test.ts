import { afterEach, describe, expect, it, vi } from 'vitest';
import { mergeStates, syncData } from '../src/engine/merge';
import { newCard, review, Rating, type SrsCard } from '../src/engine/srs';
import { decodeData, encodeData, GIST_FILE, syncCore } from '../src/gist';
import type { State } from '../src/store';

const settings = { reminderTime: '19:00', ttsRate: 1, voiceURI: '', unlimited: false, appUrl: '', inAppReminders: true };

function state(p: Partial<State> = {}): State {
  return { completed: {}, activeDays: [], cards: {}, mistakes: [], positions: {}, reviewsByDay: {}, settings, ...p };
}

const entry = { chunk: 'push a fix', ru: 'запушить фикс', example: 'I will push a fix today.' };
function card(id: string, at: number): SrsCard {
  return newCard(id, { type: 'vocab', lessonId: 'a2-01', entry }, new Date(at), '2026-12-01');
}

describe('mergeStates', () => {
  it('unions lessons, days, mistakes and keeps local settings', () => {
    const pc = state({
      completed: { 'a2-01': { day: '2026-12-01', correct: 40, total: 45, xp: 400 } },
      activeDays: ['2026-12-01'],
      mistakes: [{ id: '1-a', day: '2026-12-01', lessonId: 'a2-01', prompt: 'p', yours: 'y', correct: 'c' }],
      settings: { ...settings, voiceURI: 'pc-voice' },
    });
    const phone = state({
      completed: { 'a2-02': { day: '2026-12-02', correct: 41, total: 45, xp: 410 } },
      activeDays: ['2026-12-02'],
      mistakes: [{ id: '2-b', day: '2026-12-02', lessonId: 'a2-02', prompt: 'p', yours: 'y', correct: 'c' }],
      settings: { ...settings, voiceURI: 'phone-voice' },
    });
    const m = mergeStates(pc, phone);
    expect(Object.keys(m.completed).sort()).toEqual(['a2-01', 'a2-02']);
    expect(m.activeDays).toEqual(['2026-12-01', '2026-12-02']);
    expect(m.mistakes.map((x) => x.id)).toEqual(['2-b', '1-a']);
    expect(m.settings.voiceURI).toBe('pc-voice');
  });

  it('is idempotent and symmetric in data', () => {
    const a = state({ activeDays: ['2026-12-01'], reviewsByDay: { '2026-12-01': 5 } });
    const b = state({ activeDays: ['2026-12-03'], reviewsByDay: { '2026-12-01': 3, '2026-12-03': 7 } });
    const ab = mergeStates(a, b);
    expect(syncData(mergeStates(ab, b))).toEqual(syncData(ab));
    expect(syncData(mergeStates(b, a))).toEqual(syncData(ab));
    expect(ab.reviewsByDay).toEqual({ '2026-12-01': 5, '2026-12-03': 7 });
  });

  it('a real pass beats placement, otherwise the earlier pass wins', () => {
    const real = { day: '2026-12-05', correct: 1, total: 1, xp: 10 };
    const skipped = { day: '2026-12-01', correct: 0, total: 0, xp: 0, viaPlacement: true };
    expect(mergeStates(state({ completed: { x: skipped } }), { completed: { x: real } }).completed.x).toEqual(real);
    const early = { ...real, day: '2026-12-02' };
    expect(mergeStates(state({ completed: { x: real } }), { completed: { x: early } }).completed.x).toEqual(early);
  });

  it('keeps the newer SRS card and drops positions of completed lessons', () => {
    const old = card('v:1', Date.UTC(2026, 11, 1));
    const reviewed = review(old, Rating.Good, new Date(Date.UTC(2026, 11, 3)));
    const pos = { stage: 2, item: 3, correct: 1, total: 1, xp: 10, stageScores: [] };
    const m = mergeStates(state({ cards: { 'v:1': old }, positions: { 'a2-01': pos, 'a2-02': pos } }), {
      cards: { 'v:1': reviewed },
      completed: { 'a2-01': { day: '2026-12-03', correct: 1, total: 1, xp: 1 } },
      positions: { 'a2-02': { ...pos, stage: 4 } },
    });
    expect(m.cards['v:1'].card.reps).toBe(1);
    expect(m.positions['a2-01']).toBeUndefined();
    expect(m.positions['a2-02'].stage).toBe(4);
  });
});

/** In-memory fake of the parts of the GitHub Gist API we use. */
function fakeGitHub(token = 'tok') {
  const gists = new Map<string, Record<string, { content: string }>>();
  let n = 0;
  const calls: string[] = [];
  const fetchMock = vi.fn(async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    const path = url.replace('https://api.github.com', '');
    calls.push(`${method} ${path.split('?')[0]}`);
    const auth = (init.headers as Record<string, string>)?.Authorization;
    if (auth !== `Bearer ${token}`) return new Response('{}', { status: 401 });
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (method === 'GET' && path.startsWith('/gists?')) return json([...gists].map(([id, files]) => ({ id, files })));
    const m = path.match(/^\/gists\/(\w+)$/);
    if (method === 'GET' && m) return gists.has(m[1]) ? json({ id: m[1], files: gists.get(m[1]) }) : json({}, 404);
    const body = JSON.parse(String(init.body ?? '{}'));
    if (method === 'POST' && path === '/gists') {
      const id = `g${++n}`;
      gists.set(id, body.files);
      return json({ id }, 201);
    }
    if (method === 'PATCH' && m) {
      gists.set(m[1], { ...gists.get(m[1]), ...body.files });
      return json({ id: m[1] });
    }
    return json({}, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
  return { gists, calls };
}

describe('gist sync', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('encodes and decodes progress', async () => {
    const s = state({ activeDays: ['2026-12-01'], cards: { 'v:1': card('v:1', 0) } });
    expect(await decodeData(await encodeData(syncData(s)))).toEqual(JSON.parse(JSON.stringify(syncData(s))));
  });

  it('first device creates the gist, second device finds it and both end up merged', async () => {
    const gh = fakeGitHub();
    const pc = state({ completed: { 'a2-01': { day: '2026-12-01', correct: 1, total: 1, xp: 100 } }, activeDays: ['2026-12-01'] });
    const r1 = await syncCore('tok', undefined, pc);
    expect(r1.pushed).toBe(true);
    expect(gh.gists.size).toBe(1);

    const phone = state({ activeDays: ['2026-12-02'], settings: { ...settings, voiceURI: 'android' } });
    const r2 = await syncCore('tok', undefined, phone);
    expect(r2.gistId).toBe(r1.gistId);
    expect(r2.state.completed['a2-01']).toBeDefined();
    expect(r2.state.activeDays).toEqual(['2026-12-01', '2026-12-02']);
    expect(r2.state.settings.voiceURI).toBe('android');

    const r3 = await syncCore('tok', r1.gistId, r1.state);
    expect(r3.state.activeDays).toEqual(['2026-12-01', '2026-12-02']);
    expect(r3.pushed).toBe(false);
    const stored = await decodeData(gh.gists.get(r1.gistId)![GIST_FILE].content);
    expect(stored.activeDays).toEqual(['2026-12-01', '2026-12-02']);
  });

  it('does not push when nothing changed', async () => {
    const gh = fakeGitHub();
    const r1 = await syncCore('tok', undefined, state({ activeDays: ['2026-12-01'] }));
    gh.calls.length = 0;
    const r2 = await syncCore('tok', r1.gistId, r1.state);
    expect(r2.pushed).toBe(false);
    expect(gh.calls).toEqual([`GET /gists/${r1.gistId}`]);
  });

  it('recreates the gist if it was deleted', async () => {
    const gh = fakeGitHub();
    const r1 = await syncCore('tok', undefined, state({ activeDays: ['2026-12-01'] }));
    gh.gists.clear();
    const r2 = await syncCore('tok', r1.gistId, r1.state);
    expect(r2.gistId).not.toBe(r1.gistId);
    expect(gh.gists.size).toBe(1);
  });

  it('reports a bad token clearly', async () => {
    fakeGitHub('right');
    await expect(syncCore('wrong', undefined, state())).rejects.toThrow(/токен/);
  });
});
