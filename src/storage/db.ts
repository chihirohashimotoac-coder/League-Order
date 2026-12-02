/**
 * Persistence backends (docs/DESIGN.md §10).
 *
 * The app is offline-first, so storage must never be the reason it fails to start.
 * Three backends are tried in order and the first that works is used:
 *
 * 1. **IndexedDB** — the real store; survives reloads and works offline.
 * 2. **localStorage** — fallback for browsers/modes where IndexedDB is blocked.
 * 3. **memory** — last resort (private windows with all storage disabled). The app
 *    still works for the session; the UI warns that nothing will be saved.
 *
 * All three implement one interface, so nothing above this file knows which is active.
 */

export const STORE_NAMES = [
  'teams',
  'players',
  'formats',
  'pairs',
  'orders',
  'seasonCommits',
  'settings',
  // Cached n01 data (docs/N01_MASTER_DESIGN.md §5): derived, re-fetchable, never exported.
  'n01Cache',
] as const;

export type StoreName = (typeof STORE_NAMES)[number];

export interface Identified {
  id: string;
}

export type BackendKind = 'indexeddb' | 'localstorage' | 'memory';

/** まとめ書きのうち 1 ストア分: 空にする (`clear`) → id を消す → レコードを書く、の順に適用する。 */
export interface BatchOperation {
  store: StoreName;
  clear?: boolean;
  put?: readonly Identified[];
  remove?: readonly string[];
}

export interface StorageBackend {
  readonly kind: BackendKind;
  getAll<T extends Identified>(store: StoreName): Promise<T[]>;
  get<T extends Identified>(store: StoreName, id: string): Promise<T | undefined>;
  put<T extends Identified>(store: StoreName, value: T): Promise<void>;
  putMany<T extends Identified>(store: StoreName, values: readonly T[]): Promise<void>;
  remove(store: StoreName, id: string): Promise<void>;
  clear(store: StoreName): Promise<void>;
  clearAll(): Promise<void>;
  /**
   * Applies writes to several stores as one unit. On IndexedDB this is a single
   * transaction: either every write lands or none does, so a sync can never leave a team
   * pointing at a format that was not saved.
   */
  writeBatch(operations: readonly BatchOperation[]): Promise<void>;
}

const DB_NAME = 'darts-league-order';
// v2 added the `seasonCommits` store, v3 the `n01Cache` store. The upgrade handler
// creates any store that is missing, so an existing database is upgraded in place with
// its data intact.
const DB_VERSION = 3;

function promisify<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

class IndexedDbBackend implements StorageBackend {
  readonly kind = 'indexeddb' as const;

  private constructor(private readonly db: IDBDatabase) {}

  static async open(): Promise<IndexedDbBackend> {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const upgraded = request.result;
        for (const store of STORE_NAMES) {
          if (!upgraded.objectStoreNames.contains(store)) {
            upgraded.createObjectStore(store, { keyPath: 'id' });
          }
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'));
      request.onblocked = () => reject(new Error('IndexedDB open blocked by another tab'));
    });
    return new IndexedDbBackend(db);
  }

  private tx(store: StoreName, mode: IDBTransactionMode): IDBObjectStore {
    return this.db.transaction(store, mode).objectStore(store);
  }

  /**
   * Runs writes in one readwrite transaction and resolves once it has **committed**.
   *
   * A request's `success` comes before its transaction commits: resolving there let the
   * app move on (a reload, a closed tab) while the write could still be lost. A request
   * that throws synchronously (a record it cannot key) aborts the whole transaction, so
   * the writes queued before it never land on their own.
   */
  private async write(stores: StoreName | readonly StoreName[], apply: (transaction: IDBTransaction) => void): Promise<void> {
    const transaction = this.db.transaction(stores as StoreName | StoreName[], 'readwrite');
    const done = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB write failed'));
      transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB write aborted'));
    });
    try {
      apply(transaction);
    } catch (error) {
      transaction.abort();
      await done.catch(() => undefined);
      throw error;
    }
    await done;
  }

  async getAll<T extends Identified>(store: StoreName): Promise<T[]> {
    return promisify(this.tx(store, 'readonly').getAll() as IDBRequest<T[]>);
  }

  async get<T extends Identified>(store: StoreName, id: string): Promise<T | undefined> {
    return promisify(this.tx(store, 'readonly').get(id) as IDBRequest<T | undefined>);
  }

  put<T extends Identified>(store: StoreName, value: T): Promise<void> {
    return this.write(store, (transaction) => {
      transaction.objectStore(store).put(value);
    });
  }

  async putMany<T extends Identified>(store: StoreName, values: readonly T[]): Promise<void> {
    if (values.length === 0) return;
    await this.write(store, (transaction) => {
      const target = transaction.objectStore(store);
      for (const value of values) target.put(value);
    });
  }

  remove(store: StoreName, id: string): Promise<void> {
    return this.write(store, (transaction) => {
      transaction.objectStore(store).delete(id);
    });
  }

  clear(store: StoreName): Promise<void> {
    return this.write(store, (transaction) => {
      transaction.objectStore(store).clear();
    });
  }

  async clearAll(): Promise<void> {
    for (const store of STORE_NAMES) await this.clear(store);
  }

  async writeBatch(operations: readonly BatchOperation[]): Promise<void> {
    const stores = [...new Set(operations.map((operation) => operation.store))];
    if (stores.length === 0) return;
    await this.write(stores, (transaction) => {
      for (const operation of operations) {
        const target = transaction.objectStore(operation.store);
        if (operation.clear) target.clear();
        for (const id of operation.remove ?? []) target.delete(id);
        for (const value of operation.put ?? []) target.put(value);
      }
    });
  }
}

/** Shared implementation for the two synchronous fallbacks. */
abstract class MapBackend implements StorageBackend {
  abstract readonly kind: BackendKind;

  protected abstract read(store: StoreName): Identified[];
  protected abstract write(store: StoreName, values: Identified[]): void;

  /** ストアの今の状態を控え、それを書き戻す関数を返す (まとめ書きの失敗時に使う)。 */
  protected saved(store: StoreName): () => void {
    const values = this.read(store);
    return () => this.write(store, values);
  }

  async getAll<T extends Identified>(store: StoreName): Promise<T[]> {
    return this.read(store) as T[];
  }

  async get<T extends Identified>(store: StoreName, id: string): Promise<T | undefined> {
    return this.read(store).find((entry) => entry.id === id) as T | undefined;
  }

  async put<T extends Identified>(store: StoreName, value: T): Promise<void> {
    await this.putMany(store, [value]);
  }

  async putMany<T extends Identified>(store: StoreName, values: readonly T[]): Promise<void> {
    const current = this.read(store);
    for (const value of values) {
      const index = current.findIndex((entry) => entry.id === value.id);
      if (index >= 0) current[index] = value;
      else current.push(value);
    }
    this.write(store, current);
  }

  async remove(store: StoreName, id: string): Promise<void> {
    this.write(
      store,
      this.read(store).filter((entry) => entry.id !== id),
    );
  }

  async clear(store: StoreName): Promise<void> {
    this.write(store, []);
  }

  async clearAll(): Promise<void> {
    for (const store of STORE_NAMES) await this.clear(store);
  }

  async writeBatch(operations: readonly BatchOperation[]): Promise<void> {
    // Synchronous stores: compute every new store state first, then write them all, so a
    // failure while computing leaves nothing half-applied.
    const next = new Map<StoreName, Identified[]>();
    for (const operation of operations) {
      const current = operation.clear ? [] : (next.get(operation.store) ?? this.read(operation.store));
      const removed = new Set(operation.remove ?? []);
      const kept = current.filter((entry) => !removed.has(entry.id));
      for (const value of operation.put ?? []) {
        const index = kept.findIndex((entry) => entry.id === value.id);
        if (index >= 0) kept[index] = value;
        else kept.push(value);
      }
      next.set(operation.store, kept);
    }
    // 縮むストアから書く。localStorage は容量を全キーで共有するので、先に空きを作れば、結果が
    // 容量に収まるまとめ書きは途中で容量を超えない (例: 置き換えで n01Cache を消してから teams を増やす)。
    const size = (values: readonly Identified[]): number => JSON.stringify(values).length;
    const writes = [...next]
      .map(([store, values]) => ({ store, values, growth: size(values) - size(this.read(store)) }))
      .sort((a, b) => a.growth - b.growth);
    // 書き込みが失敗したら (localStorage の容量超過)、書いたストアだけを元に戻す。まだ書いていない
    // ストアには触らない (その間に別のタブが保存した内容を、古い値で消さない)。
    const written: (() => void)[] = [];
    try {
      for (const { store, values } of writes) {
        const restore = this.saved(store);
        this.write(store, values);
        written.push(restore);
      }
    } catch (error) {
      // 元の状態は容量に収まっていた。小さくなる書き戻しが空きを作るので、失敗した書き戻しは
      // 1 つも進まなくなるまで繰り返す (順番によっては、先に戻すストアの空きが足りない)。
      let pending = written;
      while (pending.length > 0) {
        const failed = pending.filter((restore) => {
          try {
            restore();
            return false;
          } catch {
            return true;
          }
        });
        if (failed.length === pending.length) break;
        pending = failed;
      }
      throw error;
    }
  }
}

class LocalStorageBackend extends MapBackend {
  readonly kind = 'localstorage' as const;

  protected read(store: StoreName): Identified[] {
    try {
      const raw = localStorage.getItem(`${DB_NAME}:${store}`);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  protected write(store: StoreName, values: Identified[]): void {
    // 容量超過や途中で保存が無効になったときは例外を投げる。保存できたように見せず、
    // ストアが保存の失敗を通知する。
    localStorage.setItem(`${DB_NAME}:${store}`, JSON.stringify(values));
  }

  /** 生の値のまま書き戻す。元になかったキーは消す (`[]` を残すと、その分の容量がふさがる)。 */
  protected override saved(store: StoreName): () => void {
    const key = `${DB_NAME}:${store}`;
    const raw = localStorage.getItem(key);
    return () => (raw === null ? localStorage.removeItem(key) : localStorage.setItem(key, raw));
  }
}

class MemoryBackend extends MapBackend {
  readonly kind = 'memory' as const;
  private readonly data = new Map<StoreName, Identified[]>();

  protected read(store: StoreName): Identified[] {
    return [...(this.data.get(store) ?? [])];
  }

  protected write(store: StoreName, values: Identified[]): void {
    this.data.set(store, values);
  }
}

async function probeLocalStorage(): Promise<boolean> {
  try {
    const key = `${DB_NAME}:probe`;
    localStorage.setItem(key, '1');
    localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

let cached: Promise<StorageBackend> | null = null;

/** Opens (once per page load) the best backend this environment supports. */
export function openBackend(): Promise<StorageBackend> {
  if (!cached) {
    cached = (async () => {
      if (typeof indexedDB !== 'undefined') {
        try {
          return await IndexedDbBackend.open();
        } catch {
          // Fall through to the next backend.
        }
      }
      if (typeof localStorage !== 'undefined' && (await probeLocalStorage())) {
        return new LocalStorageBackend();
      }
      return new MemoryBackend();
    })();
  }
  return cached;
}

/** Test seam: forgets the cached backend so the next call re-probes. */
export function resetBackendCache(): void {
  cached = null;
}

export { IndexedDbBackend, LocalStorageBackend, MemoryBackend };
