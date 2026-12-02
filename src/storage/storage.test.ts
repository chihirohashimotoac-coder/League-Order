import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { openBackend, resetBackendCache, LocalStorageBackend, MemoryBackend, type StorageBackend } from './db';
import { DEFAULT_SETTINGS, Repository, type Snapshot } from './repository';
import { BACKUP_SCHEMA_VERSION, parseBackup, serialiseBackup } from './backup';
import { buildSeed } from './seed';

async function freshRepository(): Promise<Repository> {
  resetBackendCache();
  const backend = await openBackend();
  await backend.clearAll();
  return new Repository(backend);
}

describe('storage backend', () => {
  it('uses IndexedDB when it is available', async () => {
    resetBackendCache();
    const backend = await openBackend();
    expect(backend.kind).toBe('indexeddb');
  });

  it('round-trips records through the memory fallback with the same interface', async () => {
    const backend: StorageBackend = new MemoryBackend();
    await backend.put('teams', { id: 't1', name: 'A', createdAt: 1 });
    await backend.put('teams', { id: 't2', name: 'B', createdAt: 2 });
    expect(await backend.getAll('teams')).toHaveLength(2);
    await backend.put('teams', { id: 't1', name: 'A2', createdAt: 1 });
    expect(await backend.get<{ name: string } & { id: string }>('teams', 't1')).toMatchObject({ name: 'A2' });
    await backend.remove('teams', 't1');
    expect(await backend.getAll('teams')).toHaveLength(1);
    await backend.clearAll();
    expect(await backend.getAll('teams')).toHaveLength(0);
  });
});

describe('IndexedDB writes resolve only once committed', () => {
  /**
   * Records, for every readwrite transaction opened while `run` is awaited, whether it had
   * committed by the time `run`'s promise resolved. A request's `success` comes before its
   * transaction commits: a write that resolved there let a reload lose it.
   */
  async function committedWhenResolved(run: () => Promise<void>): Promise<boolean[]> {
    const original = IDBDatabase.prototype.transaction;
    const committed: { done: boolean }[] = [];
    IDBDatabase.prototype.transaction = function transaction(this: IDBDatabase, ...args: Parameters<IDBDatabase['transaction']>) {
      const created = original.apply(this, args);
      if (args[1] === 'readwrite') {
        const entry = { done: false };
        committed.push(entry);
        created.addEventListener('complete', () => {
          entry.done = true;
        });
      }
      return created;
    } as IDBDatabase['transaction'];
    try {
      await run();
      return committed.map((entry) => entry.done);
    } finally {
      IDBDatabase.prototype.transaction = original;
    }
  }

  beforeEach(async () => {
    resetBackendCache();
    await (await openBackend()).clearAll();
  });

  it('put, putMany, remove and clear wait for the commit', async () => {
    const backend = await openBackend();
    expect(await committedWhenResolved(() => backend.put('teams', { id: 't1', name: 'A', createdAt: 1 }))).toEqual([true]);
    expect(await committedWhenResolved(() => backend.putMany('teams', [{ id: 't2', name: 'B', createdAt: 2 }]))).toEqual([true]);
    expect(await committedWhenResolved(() => backend.remove('teams', 't1'))).toEqual([true]);
    expect(await committedWhenResolved(() => backend.clear('teams'))).toEqual([true]);
  });

  it('a putMany that cannot store one record stores none of them', async () => {
    const backend = await openBackend();
    // A record without a key makes `put` throw: the records queued before it must not land.
    const records = [{ id: 'p1', name: 'A', createdAt: 1 }, { name: 'no id', createdAt: 2 }] as unknown as { id: string }[];
    await expect(backend.putMany('teams', records)).rejects.toBeTruthy();
    expect(await backend.getAll('teams')).toEqual([]);
  });
});

describe('Repository', () => {
  let repository: Repository;

  beforeEach(async () => {
    repository = await freshRepository();
  });

  it('returns defaults for an empty database', async () => {
    const snapshot = await repository.loadAll();
    expect(snapshot.teams).toEqual([]);
    expect(snapshot.settings).toEqual(DEFAULT_SETTINGS);
  });

  it('persists and reloads the seed data', async () => {
    const seed = buildSeed();
    await repository.replaceAll(seed);

    const loaded = await repository.loadAll();
    expect(loaded.teams).toHaveLength(1);
    expect(loaded.players).toHaveLength(5);
    expect(loaded.formats).toHaveLength(1);
    expect(loaded.formats[0].games).toHaveLength(6);
    expect(loaded.settings.activeTeamId).toBe(seed.teams[0].id);
  });

  it('keeps an unknown rating as null through a save/load cycle', async () => {
    const seed = buildSeed();
    seed.players[0] = { ...seed.players[0], rating: null };
    await repository.replaceAll(seed);
    const loaded = await repository.loadAll();
    const reloaded = loaded.players.find((p) => p.id === seed.players[0].id)!;
    expect(reloaded.rating).toBeNull();
    expect(reloaded.rating).not.toBe(0);
  });

  it('deletes a team together with everything scoped to it', async () => {
    const seed = buildSeed();
    await repository.replaceAll(seed);
    await repository.deleteTeam(seed.teams[0].id, DEFAULT_SETTINGS);
    const loaded = await repository.loadAll();
    expect(loaded.teams).toHaveLength(0);
    expect(loaded.players).toHaveLength(0);
    expect(loaded.formats).toHaveLength(0);
  });

  it('deletes a player together with the pair settings naming them', async () => {
    const seed = buildSeed();
    await repository.replaceAll(seed);
    const [a, b] = seed.players;
    await repository.savePair({ id: 'pair_ab', teamId: a.teamId, a: a.id, b: b.id, affinity: 'GOOD', pastTogetherCount: 0 });
    await repository.deletePlayer(a.id, ['pair_ab']);
    const loaded = await repository.loadAll();
    expect(loaded.players.map((player) => player.id)).not.toContain(a.id);
    expect(loaded.pairs).toEqual([]);
  });

  it('merges newly added optimizer options into stored settings', async () => {
    const seed = buildSeed();
    await repository.replaceAll(seed);
    // Simulate settings written by an older build that had no `beamWidth`.
    await repository.saveSettings({
      ...seed.settings,
      optimizer: { ...seed.settings.optimizer, beamWidth: undefined as unknown as number },
    });
    const loaded = await repository.loadAll();
    expect(loaded.settings.optimizer.beamWidth).toBe(DEFAULT_SETTINGS.optimizer.beamWidth);
  });
});

describe('failed writes never lose stored data', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('a replace that cannot store one record leaves the previous data in place', async () => {
    const repository = await freshRepository();
    const seed = buildSeed();
    await repository.replaceAll(seed);
    // キーのないレコードは IndexedDB の put で例外になる (置き換えの途中で失敗させる)。
    const broken = { ...seed, teams: [{ name: 'no id' }] } as unknown as Snapshot;
    await expect(repository.replaceAll(broken)).rejects.toBeTruthy();
    const loaded = await repository.loadAll();
    expect(loaded.teams.map((team) => team.id)).toEqual(seed.teams.map((team) => team.id));
    expect(loaded.players).toHaveLength(seed.players.length);
  });

  it('localStorage reports a failed write and rolls a batch back', async () => {
    const items = new Map<string, string>();
    // 容量が足りなくなるストア (小さい値の書き戻しは入る)。
    let fullStore: string | null = null;
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (key.endsWith(`:${fullStore}`)) throw new DOMException('quota', 'QuotaExceededError');
        items.set(key, value);
      },
      removeItem: (key: string) => items.delete(key),
    });
    const backend = new LocalStorageBackend();
    await backend.put('teams', { id: 't1' });
    await backend.put('players', { id: 'p1' });

    fullStore = 'teams';
    await expect(backend.put('teams', { id: 't2' })).rejects.toThrow('quota');

    // 1 つ目のストアは書け、2 つ目で失敗する: 1 つ目を元に戻す。
    fullStore = 'players';
    await expect(
      backend.writeBatch([
        { store: 'teams', put: [{ id: 't3' }] },
        { store: 'players', put: [{ id: 'p2' }] },
      ]),
    ).rejects.toThrow('quota');
    expect((await backend.getAll('teams')).map((row) => row.id)).toEqual(['t1']);
    expect((await backend.getAll('players')).map((row) => row.id)).toEqual(['p1']);
  });

  it('localStorage puts every store back when one shared quota runs out midway', async () => {
    // ブラウザと同じく、容量は全キーで共有。`teams` を空にした空きを `players` が使うので、
    // `teams` は `players` が縮んだあとでないと書き戻せない。
    const items = new Map<string, string>();
    const quota = 60;
    const used = (): number => [...items.values()].reduce((sum, value) => sum + value.length, 0);
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (used() - (items.get(key)?.length ?? 0) + value.length > quota) throw new DOMException('quota', 'QuotaExceededError');
        items.set(key, value);
      },
      removeItem: (key: string) => items.delete(key),
    });
    const backend = new LocalStorageBackend();
    await backend.put('teams', { id: 't'.repeat(20) });
    await backend.put('players', { id: 'p' });
    await backend.put('formats', { id: 'f' });

    await expect(
      backend.writeBatch([
        { store: 'teams', clear: true },
        { store: 'players', clear: true, put: [{ id: 'p'.repeat(20) }] },
        { store: 'formats', clear: true, put: [{ id: 'f'.repeat(24) }] },
      ]),
    ).rejects.toThrow('quota');
    expect((await backend.getAll('teams')).map((row) => row.id)).toEqual(['t'.repeat(20)]);
    expect((await backend.getAll('players')).map((row) => row.id)).toEqual(['p']);
    expect((await backend.getAll('formats')).map((row) => row.id)).toEqual(['f']);
  });

  it('localStorage passes on the original error when even the write-back fails', async () => {
    // 1 件目の書き込みのあと、保存が使えなくなった (書き戻しも失敗する) 場合。呼び出し元には最初の
    // エラーが届き、画面は「保存に失敗しました」を出す。書き戻せなかったストアは新しい値のまま残る。
    const items = new Map<string, string>();
    let writes = 0;
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => {
        writes += 1;
        if (writes > 3) throw new DOMException(writes === 4 ? 'quota' : 'disabled', 'QuotaExceededError');
        items.set(key, value);
      },
      removeItem: (key: string) => items.delete(key),
    });
    const backend = new LocalStorageBackend();
    await backend.put('teams', { id: 't1' });
    await backend.put('players', { id: 'p1' });

    await expect(
      backend.writeBatch([
        { store: 'teams', put: [{ id: 't2' }] },
        { store: 'players', put: [{ id: 'p2' }] },
      ]),
    ).rejects.toThrow('quota');
    expect((await backend.getAll('teams')).map((row) => row.id)).toEqual(['t1', 't2']);
    expect((await backend.getAll('players')).map((row) => row.id)).toEqual(['p1']);
  });

  it('localStorage writes back only the stores it wrote (a store saved meanwhile by another tab is kept)', async () => {
    // まとめ書きの最初の書き込みが失敗した瞬間に、別のタブが pairs を保存した状況。書いていない
    // pairs を古い値で書き戻すと、そのタブの保存が消える。
    const items = new Map<string, string>();
    let failNext = false;
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (failNext) {
          failNext = false;
          items.set('darts-league-order:pairs', JSON.stringify([{ id: 'from_other_tab' }]));
          throw new DOMException('quota', 'QuotaExceededError');
        }
        items.set(key, value);
      },
      removeItem: (key: string) => items.delete(key),
    });
    const backend = new LocalStorageBackend();
    await backend.put('players', { id: 'p1' });
    await backend.put('pairs', { id: 'pr1' });

    failNext = true;
    await expect(
      backend.writeBatch([
        { store: 'players', remove: ['p1'] },
        { store: 'pairs', remove: ['pr1'] },
      ]),
    ).rejects.toThrow('quota');
    expect((await backend.getAll('pairs')).map((row) => row.id)).toEqual(['from_other_tab']);
    expect((await backend.getAll('players')).map((row) => row.id)).toEqual(['p1']);
  });

  it('localStorage replaces all data when the result fits, writing the shrinking stores first', async () => {
    // 元: teams 12 文字・n01Cache 41 文字。置き換え後: teams 61 文字・n01Cache 2 文字 (合計 63 で上限 100 に
    // 収まる)。teams を先に書くと一時的に 102 文字になって失敗するので、縮む n01Cache を先に書く。
    const items = new Map<string, string>();
    const quota = 100;
    const used = (): number => [...items.values()].reduce((sum, value) => sum + value.length, 0);
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (used() - (items.get(key)?.length ?? 0) + value.length > quota) throw new DOMException('quota', 'QuotaExceededError');
        items.set(key, value);
      },
      removeItem: (key: string) => items.delete(key),
    });
    const backend = new LocalStorageBackend();
    await backend.put('teams', { id: 't' });
    await backend.put('n01Cache', { id: 'c'.repeat(30) });

    await backend.writeBatch([
      { store: 'teams', clear: true, put: [{ id: 'T'.repeat(50) }] },
      { store: 'n01Cache', clear: true },
    ]);
    expect((await backend.getAll('teams')).map((row) => row.id)).toEqual(['T'.repeat(50)]);
    expect(await backend.getAll('n01Cache')).toEqual([]);
  });

  it('localStorage removes a key that did not exist before instead of leaving [] behind', async () => {
    // 元は teams 31 文字・formats 12 文字・players なしで、上限 43 にちょうど収まる。
    // 書き戻しで players に `[]` (2 文字) を残すと、teams を戻す空きが足りない。
    const items = new Map<string, string>();
    const quota = 43;
    const used = (): number => [...items.values()].reduce((sum, value) => sum + value.length, 0);
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (used() - (items.get(key)?.length ?? 0) + value.length > quota) throw new DOMException('quota', 'QuotaExceededError');
        items.set(key, value);
      },
      removeItem: (key: string) => items.delete(key),
    });
    const backend = new LocalStorageBackend();
    await backend.put('teams', { id: 't'.repeat(20) });
    await backend.put('formats', { id: 'f' });

    await expect(
      backend.writeBatch([
        { store: 'teams', clear: true },
        { store: 'players', put: [{ id: 'p'.repeat(18) }] },
        { store: 'formats', clear: true, put: [{ id: 'f'.repeat(20) }] },
      ]),
    ).rejects.toThrow('quota');
    expect((await backend.getAll('teams')).map((row) => row.id)).toEqual(['t'.repeat(20)]);
    expect((await backend.getAll('formats')).map((row) => row.id)).toEqual(['f']);
    expect([...items.keys()].some((key) => key.endsWith(':players'))).toBe(false);
  });
});

describe('JSON export / import', () => {
  it('reads an unknown preset as BALANCED', () => {
    const result = parseBackup(
      JSON.stringify({ schemaVersion: 1, app: 'darts-league-order', data: { teams: [{ id: 't1' }], settings: { lastPreset: 'SPEED' } } }),
    );
    expect(result.ok && result.snapshot.settings.lastPreset).toBe('BALANCED');
  });

  it('round-trips a full snapshot', () => {
    const seed = buildSeed();
    const json = serialiseBackup(seed);
    const result = parseBackup(json);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.snapshot.teams).toEqual(seed.teams);
    expect(result.snapshot.players).toEqual(seed.players);
    expect(result.snapshot.formats).toEqual(seed.formats);
    expect(result.snapshot.settings.activeTeamId).toBe(seed.settings.activeTeamId);
  });

  it('writes a versioned, identifiable envelope', () => {
    const parsed = JSON.parse(serialiseBackup(buildSeed()));
    expect(parsed.app).toBe('darts-league-order');
    expect(parsed.schemaVersion).toBe(BACKUP_SCHEMA_VERSION);
    expect(typeof parsed.exportedAt).toBe('string');
  });

  it('preserves a null rating rather than coercing it to 0', () => {
    const seed = buildSeed();
    seed.players[1] = { ...seed.players[1], rating: null };
    const result = parseBackup(serialiseBackup(seed));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.snapshot.players[1].rating).toBeNull();
  });

  it('rejects malformed JSON without applying anything', () => {
    const result = parseBackup('{ not json');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors[0]).toContain('JSON');
  });

  it('rejects a backup with no teams', () => {
    const result = parseBackup(JSON.stringify({ app: 'darts-league-order', schemaVersion: 1, data: {} }));
    expect(result.ok).toBe(false);
  });

  it('rejects a schema version from a newer build', () => {
    const seed = buildSeed();
    const backup = JSON.parse(serialiseBackup(seed));
    backup.schemaVersion = BACKUP_SCHEMA_VERSION + 1;
    const result = parseBackup(JSON.stringify(backup));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join(' ')).toContain('スキーマ版');
  });

  it('warns but still imports when the file came from elsewhere', () => {
    const seed = buildSeed();
    const backup = JSON.parse(serialiseBackup(seed));
    backup.app = 'something-else';
    const result = parseBackup(JSON.stringify(backup));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it('drops invalid aptitude levels and unknown game kinds instead of failing', () => {
    const seed = buildSeed();
    const backup = JSON.parse(serialiseBackup(seed));
    backup.data.players[0].skills = { G501: 9, CRICKET: 4, NOT_A_KIND: 3 };
    backup.data.formats[0].games[0].kinds = ['SINGLES', 'NOT_A_KIND'];
    const result = parseBackup(JSON.stringify(backup));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.snapshot.players[0].skills.G501).toBeUndefined();
    expect(result.snapshot.players[0].skills.CRICKET).toBe(4);
    expect(result.snapshot.formats[0].games[0].kinds).toEqual(['SINGLES']);
  });

  it('canonicalises pair ordering on import', () => {
    const seed = buildSeed();
    const backup = JSON.parse(serialiseBackup(seed));
    backup.data.pairs = [
      { id: 'pr1', teamId: seed.teams[0].id, a: 'zzz', b: 'aaa', affinity: 'GOOD', pastTogetherCount: 2 },
    ];
    const result = parseBackup(JSON.stringify(backup));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.snapshot.pairs[0].a).toBe('aaa');
    expect(result.snapshot.pairs[0].b).toBe('zzz');
  });

  it('import then persist then reload keeps the data identical', async () => {
    const repository = await freshRepository();
    const seed = buildSeed();
    const result = parseBackup(serialiseBackup(seed));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    await repository.replaceAll(result.snapshot);
    const loaded = await repository.loadAll();
    expect(loaded.players.map((p) => p.name).sort()).toEqual(seed.players.map((p) => p.name).sort());
  });
});
