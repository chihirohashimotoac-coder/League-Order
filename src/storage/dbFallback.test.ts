import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { BACKEND_MARK_KEY, openBackend, resetBackendCache, storageKeyOf } from './db';

/** IndexedDB を開けないとき: 既存のデータがありうるなら、空の別の保存先で始めない。 */

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  localStorage.clear();
  resetBackendCache();
});

afterEach(() => {
  vi.restoreAllMocks();
});

function failOpen(name: string): void {
  vi.spyOn(indexedDB, 'open').mockImplementation(() => {
    const request = {} as IDBOpenDBRequest;
    setTimeout(() => {
      Object.defineProperty(request, 'error', { value: new DOMException('no', name) });
      request.onerror?.(new Event('error'));
    });
    return request;
  });
}

/** 印を付けない版 (v1.22.1 以前) が使っていたデータベース。 */
async function usedBefore(): Promise<void> {
  const backend = await openBackend();
  await backend.put('teams', { id: 't1' });
  backend.close();
  resetBackendCache();
  localStorage.removeItem(BACKEND_MARK_KEY);
}

describe('IndexedDB を開けないとき', () => {
  it('印がなくても、データベースがあれば切り替えずに失敗を返し、次は同じデータを開ける', async () => {
    await usedBefore();
    failOpen('UnknownError');
    await expect(openBackend()).rejects.toMatchObject({ name: 'UnknownError' });
    vi.restoreAllMocks();
    expect(await (await openBackend()).getAll('teams')).toHaveLength(1);
  });

  it('データベースの有無を確かめられなければ、切り替えない', async () => {
    await usedBefore();
    failOpen('UnknownError');
    vi.spyOn(indexedDB, 'databases').mockRejectedValue(new DOMException('no', 'UnknownError'));
    await expect(openBackend()).rejects.toMatchObject({ name: 'UnknownError' });
  });

  it('データベースがなければ localStorage で始める', async () => {
    failOpen('UnknownError');
    expect((await openBackend()).kind).toBe('localstorage');
  });

  it('有無を確かめられなくても、すでに localStorage に保存しているなら、それを使い続ける', async () => {
    localStorage.setItem(storageKeyOf('teams'), JSON.stringify([{ id: 't1' }]));
    failOpen('UnknownError');
    vi.spyOn(indexedDB, 'databases').mockRejectedValue(new DOMException('no', 'UnknownError'));
    const backend = await openBackend();
    expect(backend.kind).toBe('localstorage');
    expect(await backend.getAll('teams')).toHaveLength(1);
  });

  it('ブラウザが IndexedDB を使わせない (SecurityError) なら localStorage で始める', async () => {
    failOpen('SecurityError');
    vi.spyOn(indexedDB, 'databases').mockRejectedValue(new DOMException('no', 'SecurityError'));
    expect((await openBackend()).kind).toBe('localstorage');
  });

  it('保存先に触るだけで例外になる設定でも、このタブだけの保存で始める', async () => {
    failOpen('SecurityError');
    vi.spyOn(indexedDB, 'databases').mockRejectedValue(new DOMException('no', 'SecurityError'));
    const originals = Object.getOwnPropertyDescriptors(globalThis);
    const get = () => {
      throw new DOMException('no', 'SecurityError');
    };
    try {
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, get });
      expect((await openBackend()).kind).toBe('memory');
      resetBackendCache();
      Object.defineProperty(globalThis, 'indexedDB', { configurable: true, get });
      expect((await openBackend()).kind).toBe('memory');
    } finally {
      for (const name of ['localStorage', 'indexedDB'] as const) Object.defineProperty(globalThis, name, originals[name]);
    }
  });

  it('SecurityError でも、データベースがあるとわかれば切り替えない', async () => {
    await usedBefore();
    failOpen('SecurityError');
    await expect(openBackend()).rejects.toMatchObject({ name: 'SecurityError' });
  });
});
