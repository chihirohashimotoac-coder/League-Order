import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STANDARD_ROUTES, STANDARD_ROUTES_TWO_DARTS } from './standardRoutes.generated';
import type * as EngineClient from '../arrange/engineClient';

const requestEngine = vi.fn();
vi.mock('../arrange/engineClient', async (original) => ({ ...(await original<typeof EngineClient>()), requestEngine }));

const { ROUTE_TABLE_ASKED_KEY, ROUTE_TABLE_REFRESH_MS, ROUTE_TABLE_STORAGE_KEY, currentRouteTable, parseRouteTable, refreshRouteTable, resetRouteTableForTests } = await import('./routeTable');
const { checkoutCandidates, checkoutRoute: route } = await import('./checkout');
const checkoutRoute = (left: number): string[] | null => route(left, 3, currentRouteTable());

const ENGINE = { appVersion: 'v1.9.0', commit: 'def', protocolVersion: 1 };
const engineTable = () => {
  // A newer table from the engine: 121's standard route changed.
  const three = { ...STANDARD_ROUTES, 121: { route: ['T17', 'T10', 'D20'], source: 'excel-first-candidate', review: 'none' } };
  return { three, two: STANDARD_ROUTES_TWO_DARTS };
};

beforeEach(() => {
  localStorage.clear();
  resetRouteTableForTests();
  requestEngine.mockReset();
});
afterEach(() => resetRouteTableForTests());

describe('route table (bundled copy, then the latest from 01 Arrangement Support)', () => {
  it('starts from the bundled table and shows a second candidate only when graded S or A', () => {
    expect(currentRouteTable().origin.kind).toBe('bundled');
    expect(checkoutCandidates(121)).toEqual([
      { route: ['T20', 'S11', 'BULL'], grade: 'standard' },
      { route: ['T11', 'T16', 'D20'], grade: 'S' },
    ]);
    expect(checkoutCandidates(100)).toHaveLength(1);
    expect(checkoutCandidates(169)).toEqual([]);
    // Every bundled second route adds up and ends on a double or the bull (checked by the parser).
    expect(parseRouteTable({ three: STANDARD_ROUTES, two: STANDARD_ROUTES_TWO_DARTS })).not.toBeNull();
    expect(Object.values(STANDARD_ROUTES).filter((entry) => entry.second).length).toBeGreaterThan(100);
  });

  it('takes the engine’s table, keeps it on the device and fetches again only after a day', async () => {
    requestEngine.mockResolvedValue({ data: { table: engineTable() }, engine: ENGINE });
    await refreshRouteTable(1_000);
    expect(checkoutRoute(121)).toEqual(['T17', 'T10', 'D20']);
    expect(currentRouteTable().origin).toMatchObject({ kind: 'engine', engine: ENGINE });
    await refreshRouteTable(1_000 + ROUTE_TABLE_REFRESH_MS - 1);
    expect(requestEngine).toHaveBeenCalledTimes(1);

    // Another tab fetched a fresher one: taken from storage without asking the engine.
    const later = 1_000 + ROUTE_TABLE_REFRESH_MS;
    localStorage.setItem(ROUTE_TABLE_STORAGE_KEY, JSON.stringify({ table: engineTable(), origin: { kind: 'engine', engine: { ...ENGINE, appVersion: 'v1.9.1' }, fetchedAt: later } }));
    await refreshRouteTable(later + 1);
    expect(requestEngine).toHaveBeenCalledTimes(1);
    expect(currentRouteTable().origin).toMatchObject({ engine: { appVersion: 'v1.9.1' } });
    localStorage.setItem(ROUTE_TABLE_STORAGE_KEY, JSON.stringify({ table: engineTable(), origin: { kind: 'engine', engine: ENGINE, fetchedAt: 1_000 } }));

    resetRouteTableForTests(); // a new session reads it back from storage
    expect(checkoutRoute(121)).toEqual(['T17', 'T10', 'D20']);
    await refreshRouteTable(1_000 + ROUTE_TABLE_REFRESH_MS);
    expect(requestEngine).toHaveBeenCalledTimes(2);
  });

  it('two tabs opening the live sheet at once ask the engine once (the check and the write are one step)', async () => {
    // Another tab sees a write a moment later, as between the tabs of a real browser.
    const setItem = Storage.prototype.setItem;
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      setTimeout(() => setItem.call(this, key, value), 0);
    });
    requestEngine.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve({ data: { table: engineTable() }, engine: ENGINE }), 5)));
    // Web Locks: one holder at a time per name, shared by every tab of the origin.
    let tail: Promise<unknown> = Promise.resolve();
    const request = vi.fn((_name: string, callback: () => Promise<unknown>) => {
      const run = tail.then(callback);
      tail = run.catch(() => undefined);
      return run;
    });
    Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true });
    try {
      vi.resetModules();
      const tabA = await import('./routeTable');
      vi.resetModules();
      const tabB = await import('./routeTable');
      await Promise.all([tabA.refreshRouteTable(5_000), tabB.refreshRouteTable(5_000)]);
      expect(requestEngine).toHaveBeenCalledTimes(1);
      expect(request).toHaveBeenCalledWith('league-order:standard-routes-refresh', expect.any(Function));
      // The tab that waited takes the other tab's table once the write reaches it, without asking.
      await new Promise((resolve) => setTimeout(resolve, 0));
      await tabB.refreshRouteTable(5_001);
      expect(tabB.currentRouteTable().origin.kind).toBe('engine');
      expect(requestEngine).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
      Reflect.deleteProperty(navigator, 'locks');
    }
  });

  it('without Web Locks, still asks once a day', async () => {
    expect('locks' in navigator).toBe(false);
    requestEngine.mockResolvedValue({ data: { table: engineTable() }, engine: ENGINE });
    await refreshRouteTable(1_000);
    await refreshRouteTable(2_000);
    expect(requestEngine).toHaveBeenCalledTimes(1);
  });

  it('keeps what it holds when the engine fails or sends a broken table', async () => {
    requestEngine.mockRejectedValueOnce(new Error('offline'));
    await refreshRouteTable(1);
    expect(currentRouteTable().origin.kind).toBe('bundled');
    // Asked at most once a day on this device, whichever tab opens the live sheet.
    await refreshRouteTable(1 + ROUTE_TABLE_REFRESH_MS - 1);
    expect(requestEngine).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(ROUTE_TABLE_ASKED_KEY)).toBe('1');
    resetRouteTableForTests();
    localStorage.setItem(ROUTE_TABLE_ASKED_KEY, '5'); // another tab is asking
    await refreshRouteTable(6);
    expect(requestEngine).toHaveBeenCalledTimes(1);
    resetRouteTableForTests();

    const broken = engineTable();
    requestEngine.mockResolvedValueOnce({ data: { table: { ...broken, three: { ...broken.three, 121: { route: ['T20', 'T20', 'D20'], source: 'excel-first-candidate', review: 'none' } } } }, engine: ENGINE });
    await refreshRouteTable(2);
    expect(checkoutRoute(121)).toEqual(['T20', 'S11', 'BULL']);

    // A table missing a leaf would hide its route: not taken.
    const partial: Record<number, unknown> = { ...engineTable().three };
    delete partial[121];
    requestEngine.mockResolvedValueOnce({ data: { table: { ...engineTable(), three: partial } }, engine: ENGINE });
    resetRouteTableForTests();
    await refreshRouteTable(3);
    expect(checkoutRoute(121)).toEqual(['T20', 'S11', 'BULL']);

    // A newer table may add a leaf; a second candidate equal to the standard route is not shown.
    const table = engineTable();
    const extra = { ...table, two: { ...table.two, 2: { route: ['D1'], source: 'derived-two-dart-v2', review: 'none' } }, three: { ...table.three, 40: { ...STANDARD_ROUTES[40], second: { route: [...STANDARD_ROUTES[40].route], grade: 'S' } } } };
    requestEngine.mockResolvedValueOnce({ data: { table: extra }, engine: ENGINE });
    resetRouteTableForTests();
    await refreshRouteTable(4);
    expect(currentRouteTable().origin.kind).toBe('engine');
    expect(checkoutCandidates(40)).toHaveLength(1);
    expect(parseRouteTable(extra)?.three[40].second).toBeUndefined();

    requestEngine.mockResolvedValueOnce({ data: { table: { three: {}, two: {} } }, engine: ENGINE });
    localStorage.removeItem(ROUTE_TABLE_STORAGE_KEY);
    resetRouteTableForTests(); // a broken answer counts as a failure: start afresh
    await refreshRouteTable(3);
    expect(currentRouteTable().origin.kind).toBe('bundled');

    localStorage.setItem(ROUTE_TABLE_STORAGE_KEY, '{"table":1}');
    resetRouteTableForTests();
    expect(currentRouteTable().origin.kind).toBe('bundled');
  });
});
