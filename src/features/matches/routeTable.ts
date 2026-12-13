import { useSyncExternalStore } from 'react';
import { EngineError, requestEngine, type EngineInfo } from '../arrange/engineClient';
import type { StandardRoute } from './standardRoutes.generated';
import { STANDARD_ROUTES_COMMIT } from './standardRoutes.generated';
import { BUNDLED_ROUTES, type RouteTableData } from './checkout';

/**
 * The checkout routes the live sheet shows (アガリ候補), kept in step with 01 Arrangement Support
 * without a League Order release (docs/ARRANGE_INTEGRATION.md §3).
 *
 * 1. The table last fetched from 01 Arrangement Support's engine (`standard-routes`), stored on
 *    this device with the engine's version — used whenever there is one.
 * 2. Otherwise the bundled table (`standardRoutes.generated.ts`, made by the same function of
 *    01 Arrangement Support) — so the first run and an offline venue still show routes at once.
 *
 * The live sheet asks for a refresh when it opens (`refreshRouteTable`): at most once a day, in
 * the background, never delaying what is on screen. A failed refresh keeps what is held.
 */

export interface RouteTable extends RouteTableData {
  /** Where the table came from: the engine (with its version and when) or the bundled copy. */
  origin: { kind: 'engine'; engine: EngineInfo; fetchedAt: number } | { kind: 'bundled'; commit: string };
}

export const ROUTE_TABLE_STORAGE_KEY = 'league-order:standard-routes';
/** A stored table younger than this is not fetched again. */
export const ROUTE_TABLE_REFRESH_MS = 24 * 60 * 60 * 1000;

const BUNDLED: RouteTable = { ...BUNDLED_ROUTES, origin: { kind: 'bundled', commit: STANDARD_ROUTES_COMMIT } };

type Rec = Record<string, unknown>;
const isRec = (value: unknown): value is Rec => typeof value === 'object' && value !== null && !Array.isArray(value);
const DART = /^(?:[SDT](?:[1-9]|1\d|20)|SB|BULL)$/u;
const SOURCES = new Set<StandardRoute['source']>(['excel-first-candidate', 'derived-rule-v1', 'derived-two-dart-v2']);
const points = (id: string): number => (id === 'BULL' ? 50 : id === 'SB' ? 25 : Number(id.slice(1)) * { S: 1, D: 2, T: 3 }[id[0] as 'S' | 'D' | 'T']);
/** A route of known darts that adds up to `left` and finishes on a double or the bull. */
const isRoute = (value: unknown, max: number, left: number): value is string[] =>
  Array.isArray(value) && value.length >= 1 && value.length <= max && value.every((id) => typeof id === 'string' && DART.test(id)) &&
  value.reduce((sum: number, id: string) => sum + points(id), 0) === left && /^(?:D|BULL$)/u.test(value[value.length - 1] as string);

function parseEntries(value: unknown, maxDarts: number, withSecond: boolean): Record<number, StandardRoute> | null {
  if (!isRec(value)) return null;
  const out: Record<number, StandardRoute> = {};
  for (const [key, entry] of Object.entries(value)) {
    const left = Number(key);
    if (!Number.isInteger(left) || left < 2 || left > 170 || !isRec(entry)) return null;
    if (!isRoute(entry.route, maxDarts, left) || !SOURCES.has(entry.source as StandardRoute['source']) || typeof entry.review !== 'string') return null;
    // The other candidate: a different route, graded S or A (otherwise none is shown).
    const second = withSecond && isRec(entry.second) && isRoute(entry.second.route, 3, left) && (entry.second.grade === 'S' || entry.second.grade === 'A') &&
      entry.second.route.join(' ') !== entry.route.join(' ')
      ? { route: entry.second.route, grade: entry.second.grade as 'S' | 'A' }
      : undefined;
    out[left] = { route: entry.route, source: entry.source as StandardRoute['source'], review: entry.review, ...(second ? { second } : {}) };
  }
  return out;
}

/**
 * Every leaf of the bundled table is there: a table missing some would hide their routes. A newer
 * 01 Arrangement Support may add leaves (each still checked above).
 */
const hasLeaves = (table: Record<number, unknown>, bundled: Record<number, unknown>): boolean => Object.keys(bundled).every((key) => key in table);

/** A table from the engine (or storage), checked field by field; `null` when anything is off. */
export function parseRouteTable(value: unknown): RouteTableData | null {
  if (!isRec(value)) return null;
  const three = parseEntries(value.three, 3, true);
  const two = parseEntries(value.two, 2, false);
  return three && two && hasLeaves(three, BUNDLED_ROUTES.three) && hasLeaves(two, BUNDLED_ROUTES.two) ? { three, two } : null;
}

function readStored(): RouteTable | null {
  try {
    const raw = typeof window === 'undefined' ? null : window.localStorage.getItem(ROUTE_TABLE_STORAGE_KEY);
    if (!raw) return null;
    const stored: unknown = JSON.parse(raw);
    if (!isRec(stored) || !isRec(stored.origin) || typeof stored.origin.fetchedAt !== 'number') return null;
    const table = parseRouteTable(stored.table);
    const engine = isRec(stored.origin.engine) && typeof stored.origin.engine.appVersion === 'string' && typeof stored.origin.engine.commit === 'string' ? stored.origin.engine : null;
    if (!table || !engine) return null;
    return { ...table, origin: { kind: 'engine', engine: { appVersion: engine.appVersion as string, commit: engine.commit as string, protocolVersion: Number(engine.protocolVersion) }, fetchedAt: stored.origin.fetchedAt } };
  } catch {
    return null;
  }
}

let current: RouteTable | null = null;
const listeners = new Set<() => void>();

export function currentRouteTable(): RouteTable {
  current ??= readStored() ?? BUNDLED;
  return current;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The table in use; components re-render when a fresher one arrives. */
export function useRouteTable(): RouteTable {
  return useSyncExternalStore(subscribe, currentRouteTable, currentRouteTable);
}

let refreshing: Promise<void> | null = null;
/**
 * When a tab of this device last asked the engine (success or not), written before asking: the
 * table is asked for at most once a day on this device, whichever tab opens the live sheet.
 */
export const ROUTE_TABLE_ASKED_KEY = 'league-order:standard-routes-asked-at';
/** The same, for this tab (when storage is blocked). */
let askedHere = -Infinity;

function askedAt(): number {
  try {
    return Math.max(askedHere, Number(window.localStorage.getItem(ROUTE_TABLE_ASKED_KEY)) || -Infinity);
  } catch {
    return askedHere;
  }
}

const isFresh = (table: RouteTable | null, now: number): table is RouteTable => table?.origin.kind === 'engine' && now - table.origin.fetchedAt < ROUTE_TABLE_REFRESH_MS;

/** The Web Lock that makes "read when it was last asked, then ask and write it down" one step across tabs. */
const REFRESH_LOCK = 'league-order:standard-routes-refresh';

/**
 * Fetches the latest table from the engine when the held one is a day old (or bundled). Tabs
 * take turns (Web Locks): a tab that waited reads again what the other one stored and asked.
 * Without Web Locks, the check and the write still run back to back in this tab.
 */
export function refreshRouteTable(now = Date.now()): Promise<void> {
  if (refreshing) return refreshing;
  if (isFresh(currentRouteTable(), now)) return Promise.resolve();
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  // (lib.dom types the lock's promise as wrapping the callback's promise; it resolves flat.)
  const step: Promise<unknown> = locks ? locks.request(REFRESH_LOCK, () => refreshOnce(now)) : refreshOnce(now);
  const done = step
    .then(
      () => undefined,
      () => undefined, // keep what is held; asked again a day later
    )
    .finally(() => {
      refreshing = null;
    });
  refreshing = done;
  return done;
}

async function refreshOnce(now: number): Promise<void> {
  // Another tab may have fetched it meanwhile.
  const stored = readStored();
  if (isFresh(stored, now)) {
    current = stored;
    listeners.forEach((listener) => listener());
    return;
  }
  if (now - askedAt() < ROUTE_TABLE_REFRESH_MS) return;
  askedHere = now;
  try {
    window.localStorage.setItem(ROUTE_TABLE_ASKED_KEY, String(now));
  } catch {
    // Storage blocked: this tab still asks once a day at most (`askedHere`).
  }
  // The engine client checks first that the loaded engine is the published one.
  const { data, engine } = await requestEngine('standard-routes', `routes-${now}`);
  const table = parseRouteTable(data.table);
  if (!table) throw new EngineError('BAD_RESPONSE', '基準ルート表を読めません。');
  current = { ...table, origin: { kind: 'engine', engine, fetchedAt: now } };
  try {
    window.localStorage.setItem(ROUTE_TABLE_STORAGE_KEY, JSON.stringify({ table, origin: current.origin }));
  } catch {
    // Storage full or blocked: the fresh table is still used for this session.
  }
  listeners.forEach((listener) => listener());
}

/** For tests. */
export function resetRouteTableForTests(): void {
  current = null;
  refreshing = null;
  askedHere = -Infinity;
  window.localStorage.removeItem(ROUTE_TABLE_ASKED_KEY);
}
