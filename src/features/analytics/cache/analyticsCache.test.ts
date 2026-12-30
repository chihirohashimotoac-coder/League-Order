import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANALYTICS_DB_NAME, AnalyticsCache, clearAnalyticsDatabase } from './analyticsCache';

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});
afterEach(() => vi.useRealTimers());

const openRaw = (version: number): Promise<IDBDatabase> =>
  new Promise((resolve) => {
    const request = indexedDB.open(ANALYTICS_DB_NAME, version);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains('entries')) request.result.createObjectStore('entries', { keyPath: 'key' });
    };
    request.onsuccess = () => resolve(request.result);
  });

describe('分析のキャッシュと、別のタブの版の更新', () => {
  it('更新を待つ別の要求の後ろに並んでも待ち続けない: 削除は失敗を返し、読み書きはこのタブの中で続ける', async () => {
    const old = await openRaw(1);
    const upgrade = openRaw(2);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const cache = new AnalyticsCache();
    const answers = Promise.allSettled([clearAnalyticsDatabase(), cache.put('k', 1, 1000)]);
    let done = false;
    void answers.then(() => (done = true));
    await vi.advanceTimersByTimeAsync(10_000);
    vi.useRealTimers();
    expect(done).toBe(true);
    expect(await answers).toMatchObject([{ status: 'rejected' }, { status: 'fulfilled', value: true }]);
    expect(cache.mode).toBe('memory');
    old.close();
    (await upgrade).close();
  });

  it('待つのをやめた後に開いた接続は、残さず閉じる', async () => {
    const old = await openRaw(1);
    const upgrade = new Promise<void>((resolve) => {
      const request = indexedDB.deleteDatabase(ANALYTICS_DB_NAME);
      request.onsuccess = () => resolve();
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const answer = clearAnalyticsDatabase().then(() => 'done', () => 'refused');
    await vi.advanceTimersByTimeAsync(10_000);
    vi.useRealTimers();
    expect(await Promise.race([answer, new Promise((resolve) => setTimeout(resolve, 50, 'waiting'))])).toBe('refused');
    old.close();
    await upgrade;
    // 遅れて開いた接続が残っていれば、次の更新が待たされる。
    (await openRaw(2)).close();
  });

  it('開いたままのキャッシュは、別のタブの版の更新を待たせない', async () => {
    const cache = new AnalyticsCache();
    expect(await cache.put('k', 1, 1000)).toBe(true);
    expect(cache.mode).toBe('indexeddb');
    const upgraded = await Promise.race([openRaw(2), new Promise<null>((resolve) => setTimeout(resolve, 500, null))]);
    expect(upgraded).not.toBeNull();
    upgraded!.close();
    // 閉じた後の読み書きは、例外にせず「なし」にする。
    expect(await cache.get('k')).toBeNull();
    await expect(cache.put('k2', 1, 1000)).resolves.toBeTypeOf('boolean');
  });
});
