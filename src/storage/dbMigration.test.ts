import { beforeEach, describe, expect, it } from 'vitest';
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { STORE_NAMES, openBackend, resetBackendCache } from './db';
import { Repository } from './repository';
import { buildSeed } from './seed';

/**
 * 旧版の IndexedDB からの移行。版 1 は `seasonCommits` と `n01Cache` が、版 2 は `n01Cache` がない。
 * レコードも旧版の形 (PPR・ディシプリン・世代の印がない) で用意する。
 */
beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  localStorage.clear();
  resetBackendCache();
});

function legacyRows() {
  const seed = buildSeed();
  const players = seed.players.map(({ ppr: _ppr, ...player }, index) => ({ ...player, seasonAppearances: index }));
  const formats = seed.formats.map(({ discipline: _discipline, ...format }) => format);
  return { teams: seed.teams, players, formats, pairs: seed.pairs, settings: [{ id: 'app', activeTeamId: seed.teams[0].id }] };
}

async function writeOld(version: 1 | 2): Promise<ReturnType<typeof legacyRows>> {
  const missing: string[] = version === 1 ? ['seasonCommits', 'n01Cache'] : ['n01Cache'];
  const rows = legacyRows();
  const db = await new Promise<IDBDatabase>((resolve) => {
    const request = indexedDB.open('darts-league-order', version);
    request.onupgradeneeded = () => {
      for (const store of STORE_NAMES) if (!missing.includes(store)) request.result.createObjectStore(store, { keyPath: 'id' });
      for (const [store, values] of Object.entries(rows)) for (const value of values) request.transaction!.objectStore(store).put(value);
    };
    request.onsuccess = () => resolve(request.result);
  });
  db.close();
  return rows;
}

describe.each([1, 2] as const)('版 %i のデータベース', (version) => {
  it('同じ場所で移行し、レコードを失わず、以後の保存もできる', async () => {
    const before = await writeOld(version);
    const repository = await Repository.open();
    expect(repository.backendKind).toBe('indexeddb');
    await repository.claimEpoch();
    const loaded = await repository.loadAll();
    expect(loaded.teams).toEqual(before.teams);
    expect(loaded.players.map((player) => [player.id, player.name, player.rating, player.seasonAppearances])).toEqual(before.players.map((player) => [player.id, player.name, player.rating, player.seasonAppearances]));
    expect(loaded.players.every((player) => player.ppr === null)).toBe(true);
    expect(loaded.formats.map((format) => format.id)).toEqual(before.formats.map((format) => format.id));
    expect(loaded.pairs).toHaveLength(before.pairs.length);
    expect(loaded.settings.activeTeamId).toBe(before.teams[0].id);
    expect(loaded.seasonCommits).toEqual([]);
    await repository.updateSettings((latest) => ({ ...latest, lastPreset: 'WIN_FIRST' }));
    resetBackendCache();
    expect((await new Repository(await openBackend()).loadAll()).settings.lastPreset).toBe('WIN_FIRST');
  });
});
