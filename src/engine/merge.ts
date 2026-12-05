import type { LessonResult } from './progress';
import type { SrsCard } from './srs';
import type { Mistake, Position, State } from '../store';

/** Everything that is synced between devices. Settings stay per device (voices, URL differ). */
export type SyncData = Omit<State, 'settings'>;

export function syncData(s: SyncData): SyncData {
  return {
    completed: s.completed ?? {},
    activeDays: s.activeDays ?? [],
    cards: s.cards ?? {},
    mistakes: s.mistakes ?? [],
    positions: s.positions ?? {},
    placement: s.placement,
    reviewsByDay: s.reviewsByDay ?? {},
  };
}

function pickResult(a: LessonResult, b: LessonResult): LessonResult {
  // A real pass beats "skipped by placement"; otherwise the earlier pass keeps the daily rule intact.
  if (!!a.viaPlacement !== !!b.viaPlacement) return a.viaPlacement ? b : a;
  if (a.day !== b.day) return a.day < b.day ? a : b;
  return a.xp >= b.xp ? a : b;
}

function cardTime(c: SrsCard): number {
  return c.card.last_review ? new Date(c.card.last_review).getTime() : 0;
}

function pickCard(a: SrsCard, b: SrsCard): SrsCard {
  if (a.updated !== undefined && b.updated !== undefined) return a.updated >= b.updated ? a : b;
  // Older data without timestamps: more reviews, then the later review wins.
  if (a.card.reps !== b.card.reps) return a.card.reps > b.card.reps ? a : b;
  return cardTime(a) >= cardTime(b) ? a : b;
}

function progressOf(p: Position) {
  return p.stage * 10_000 + p.item;
}

function mergeRecords<T>(a: Record<string, T>, b: Record<string, T>, pick: (x: T, y: T) => T): Record<string, T> {
  const out: Record<string, T> = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = k in out ? pick(out[k], v) : v;
  return out;
}

/**
 * Merges two copies of the progress. Union everywhere, so nothing done on either
 * device is lost; the function is commutative except for settings, which come from `local`.
 */
export function mergeStates(local: State, remote: Partial<SyncData>): State {
  const a = syncData(local);
  const b = syncData({ ...emptyData(), ...remote });

  const completed = mergeRecords(a.completed, b.completed, pickResult);
  const positions = mergeRecords(a.positions, b.positions, (x, y) => (progressOf(x) >= progressOf(y) ? x : y));
  for (const id of Object.keys(positions)) if (completed[id]) delete positions[id];

  const mistakesById = new Map<string, Mistake>();
  for (const m of [...a.mistakes, ...b.mistakes]) mistakesById.set(m.id, m);
  const mistakes = [...mistakesById.values()]
    .sort((x, y) => (x.day !== y.day ? (x.day < y.day ? 1 : -1) : x.id < y.id ? 1 : x.id > y.id ? -1 : 0))
    .slice(0, 500);

  let placement = a.placement ?? b.placement;
  if (a.placement && b.placement) placement = a.placement.day <= b.placement.day ? a.placement : b.placement;

  return {
    completed,
    activeDays: [...new Set([...a.activeDays, ...b.activeDays])].sort(),
    cards: mergeRecords(a.cards, b.cards, pickCard),
    mistakes,
    positions,
    placement,
    reviewsByDay: mergeRecords(a.reviewsByDay, b.reviewsByDay, Math.max),
    settings: local.settings,
  };
}

function emptyData(): SyncData {
  return { completed: {}, activeDays: [], cards: {}, mistakes: [], positions: {}, reviewsByDay: {} };
}
