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
 * 2 と 3 に切り替えるのは、IndexedDB をこの端末で一度も使えていないときだけ (`openBackend`)。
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

/** 1 つのトランザクションの中の読み書き。`run` の中では、これ以外の非同期処理 (通信・画面) を待たない。 */
export interface StorageTransaction {
  getAll<T extends Identified>(store: StoreName): Promise<T[]>;
  get<T extends Identified>(store: StoreName, id: string): Promise<T | undefined>;
  put(store: StoreName, value: Identified): void;
  remove(store: StoreName, id: string): void;
  clear(store: StoreName): void;
}

export interface TransactOptions {
  /** ほかのタブを締め出せる保存先でだけ実行する (締め出せなければ `StorageRefusal('unsupported')`)。 */
  exclusive?: boolean;
}

/**
 * 保存先が書き込みを断った理由。書き込みの失敗 (容量不足など) とは別で、保存済みのデータは変わっていない。
 * - `stale`: データ全体が、この画面が読んだ後に置き換えられた (復元・全データ削除)。
 * - `conflict`: 対象のレコードが、この画面が読んだ後に別のタブで変わった。
 * - `unsupported`: ほかのタブとの同時更新を防げない環境なので、この操作は行わない。
 */
export class StorageRefusal extends Error {
  constructor(
    readonly kind: 'stale' | 'conflict' | 'unsupported',
    message: string,
  ) {
    super(message);
    this.name = 'StorageRefusal';
  }
}

export abstract class StorageBackend {
  abstract readonly kind: BackendKind;

  /**
   * `run` の読み取りと書き込みを 1 つの単位として行い、**確定してから**結果を返す。`run` が例外を投げたら
   * 何も書かない。読み取りから書き込みまでの間に、ほかのタブの書き込みは入らない。
   */
  abstract transact<T>(
    stores: readonly StoreName[],
    run: (tx: StorageTransaction) => Promise<T>,
    options?: TransactOptions,
  ): Promise<T>;

  /** 1 つのトランザクションでまとめて読む (別々の時点のストアを混ぜない)。 */
  abstract read<T>(stores: readonly StoreName[], run: (tx: Pick<StorageTransaction, 'get' | 'getAll'>) => Promise<T>): Promise<T>;

  /** 接続を閉じる (進行中のトランザクションは最後まで行われる)。以後の読み書きは失敗する。接続のない保存先では何もしない。 */
  close(): void {}

  getAll<T extends Identified>(store: StoreName): Promise<T[]> {
    return this.read([store], (tx) => tx.getAll<T>(store));
  }

  get<T extends Identified>(store: StoreName, id: string): Promise<T | undefined> {
    return this.read([store], (tx) => tx.get<T>(store, id));
  }

  put<T extends Identified>(store: StoreName, value: T): Promise<void> {
    return this.writeBatch([{ store, put: [value] }]);
  }

  putMany<T extends Identified>(store: StoreName, values: readonly T[]): Promise<void> {
    return this.writeBatch([{ store, put: values }]);
  }

  remove(store: StoreName, id: string): Promise<void> {
    return this.writeBatch([{ store, remove: [id] }]);
  }

  clear(store: StoreName): Promise<void> {
    return this.writeBatch([{ store, clear: true }]);
  }

  clearAll(): Promise<void> {
    return this.writeBatch(STORE_NAMES.map((store) => ({ store, clear: true })));
  }

  /** Applies writes to several stores as one unit: either every write lands or none does. */
  async writeBatch(operations: readonly BatchOperation[]): Promise<void> {
    if (operations.length === 0) return;
    await this.transact(
      operations.map((operation) => operation.store),
      async (tx) => applyBatch(tx, operations),
    );
  }
}

export function applyBatch(tx: StorageTransaction, operations: readonly BatchOperation[]): void {
  for (const operation of operations) {
    if (operation.clear) tx.clear(operation.store);
    for (const id of operation.remove ?? []) tx.remove(operation.store, id);
    for (const value of operation.put ?? []) tx.put(operation.store, value);
  }
}

const DB_NAME = 'darts-league-order';
// v2 added the `seasonCommits` store, v3 the `n01Cache` store. The upgrade handler
// creates any store that is missing, so an existing database is upgraded in place with
// its data intact.
const DB_VERSION = 3;

/** localStorage に保存するときの、そのストアのキー。 */
export const storageKeyOf = (store: StoreName): string => `${DB_NAME}:${store}`;

function promisify<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

/**
 * 接続の知らせ。
 * - `blocked`: 別のタブの古い接続が閉じるのを待っている (閉じれば自動で続く)。
 * - `versionchange`: 別のタブが新しい版で開こうとして、この接続が閉じるのを待っている。
 */
export type ConnectionEvent = 'blocked' | 'versionchange';
const connectionListeners = new Set<(event: ConnectionEvent) => void>();
let blocked = false;

export function onConnectionEvent(listener: (event: ConnectionEvent) => void): () => void {
  connectionListeners.add(listener);
  if (blocked) listener('blocked');
  return () => {
    connectionListeners.delete(listener);
  };
}

class IndexedDbBackend extends StorageBackend {
  readonly kind = 'indexeddb' as const;

  private constructor(private readonly db: IDBDatabase) {
    super();
    db.onversionchange = () => {
      // 画面があれば、未保存の作業を保存する機会を残して画面が閉じる。なければすぐ閉じる。
      if (connectionListeners.size === 0) db.close();
      for (const listener of [...connectionListeners]) listener('versionchange');
    };
  }

  static async open(): Promise<IndexedDbBackend> {
    try {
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
        // 失敗ではない: 古い接続が閉じれば、この要求はそのまま続く。
        request.onblocked = () => {
          blocked = true;
          for (const listener of [...connectionListeners]) listener('blocked');
        };
      });
      return new IndexedDbBackend(db);
    } finally {
      blocked = false;
    }
  }

  override close(): void {
    this.db.close();
  }

  private view(transaction: IDBTransaction): StorageTransaction {
    return {
      getAll: <T extends Identified>(store: StoreName) => promisify(transaction.objectStore(store).getAll() as IDBRequest<T[]>),
      get: <T extends Identified>(store: StoreName, id: string) => promisify(transaction.objectStore(store).get(id) as IDBRequest<T | undefined>),
      put: (store, value) => void transaction.objectStore(store).put(value),
      remove: (store, id) => void transaction.objectStore(store).delete(id),
      clear: (store) => void transaction.objectStore(store).clear(),
    };
  }

  async read<T>(stores: readonly StoreName[], run: (tx: StorageTransaction) => Promise<T>): Promise<T> {
    return run(this.view(this.db.transaction([...new Set(stores)], 'readonly')));
  }

  /**
   * A request's `success` comes before its transaction commits: resolving there let the
   * app move on (a reload, a closed tab) while the write could still be lost. So this waits
   * for `complete`. A `run` that throws (a refusal, a record it cannot key) aborts the whole
   * transaction, so the writes queued before it never land on their own.
   */
  async transact<T>(stores: readonly StoreName[], run: (tx: StorageTransaction) => Promise<T>): Promise<T> {
    const transaction = this.db.transaction([...new Set(stores)], 'readwrite');
    const done = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB write failed'));
      transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB write aborted'));
    });
    // `run` がまだ待っている間に中断されても、未処理の拒否にしない (下で必ず待つ)。
    done.catch(() => undefined);
    let result: T;
    try {
      result = await run(this.view(transaction));
      // 書き込みの応答を待つ自動の確定に任せず、すぐに確定する: その間にページが閉じると、保存が失われる。
      // Safari 14 以前には `commit` がなく、自動で確定する。
      (transaction as Partial<Pick<IDBTransaction, 'commit'>>).commit?.();
    } catch (error) {
      try {
        transaction.abort();
      } catch {
        // 書き込みの失敗で、すでに中断されている。
      }
      await done.catch(() => undefined);
      throw transaction.error ?? error;
    }
    await done;
    return result;
  }
}

/** Shared implementation for the two synchronous fallbacks. */
abstract class MapBackend extends StorageBackend {
  private queue: Promise<unknown> = Promise.resolve();

  protected abstract load(store: StoreName): Identified[];
  protected abstract store(store: StoreName, values: Identified[]): void;
  /** いま入っている量 (書く順番を決めるため)。 */
  protected abstract size(store: StoreName): number;

  /** `task` を、ほかの読み書きが終わってから 1 つずつ行う (この基本形はタブの中だけ)。 */
  protected serialise<T>(task: () => Promise<T>, _options: TransactOptions): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** ストアの今の状態を控え、それを書き戻す関数を返す (まとめ書きの失敗時に使う)。 */
  protected saved(store: StoreName): () => void {
    const values = this.load(store);
    return () => this.store(store, values);
  }

  read<T>(_stores: readonly StoreName[], run: (tx: StorageTransaction) => Promise<T>): Promise<T> {
    return this.serialise(() => run(this.view(new Map())), {});
  }

  /** 読み書きを `next` (このトランザクションで変えたストアの新しい中身) の上で行う。 */
  private view(next: Map<StoreName, Identified[]>): StorageTransaction {
    const rows = (store: StoreName): Identified[] => next.get(store) ?? this.load(store);
    return {
      getAll: async <T extends Identified>(store: StoreName) => [...rows(store)] as T[],
      get: async <T extends Identified>(store: StoreName, id: string) => rows(store).find((entry) => entry.id === id) as T | undefined,
      put: (store, value) => {
        const kept = [...rows(store)];
        const index = kept.findIndex((entry) => entry.id === value.id);
        if (index >= 0) kept[index] = value;
        else kept.push(value);
        next.set(store, kept);
      },
      remove: (store, id) => void next.set(store, rows(store).filter((entry) => entry.id !== id)),
      clear: (store) => void next.set(store, []),
    };
  }

  transact<T>(_stores: readonly StoreName[], run: (tx: StorageTransaction) => Promise<T>, options: TransactOptions = {}): Promise<T> {
    return this.serialise(async () => {
      // Compute every new store state first, then write them all, so a failure while
      // computing leaves nothing half-applied.
      const next = new Map<StoreName, Identified[]>();
      const result = await run(this.view(next));
      this.commit(next);
      return result;
    }, options);
  }

  /**
   * shortcut: 途中の `setItem` の失敗は元に戻すが、書き込みの最中にブラウザごと止まると一部のストアだけが
   * 新しくなりうる (localStorage には複数キーの確定がない)。台帳を localStorage で守る必要が出たら控えを先に書く。
   */
  private commit(next: ReadonlyMap<StoreName, Identified[]>): void {
    // 縮むストアから書く。localStorage は容量を全キーで共有するので、先に空きを作れば、結果が
    // 容量に収まるまとめ書きは途中で容量を超えない (例: 置き換えで n01Cache を消してから teams を増やす)。
    const writes = [...next]
      .map(([store, values]) => ({ store, values, growth: JSON.stringify(values).length - this.size(store) }))
      .sort((a, b) => a.growth - b.growth);
    // 書き込みが失敗したら (localStorage の容量超過)、書いたストアだけを元に戻す。まだ書いていない
    // ストアには触らない (その間に別のタブが保存した内容を、古い値で消さない)。
    const written: (() => void)[] = [];
    try {
      for (const { store, values } of writes) {
        const restore = this.saved(store);
        this.store(store, values);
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

  /**
   * localStorage は `getItem` と `setItem` の間に別のタブが書けるので、読み書きはすべて Web Locks で
   * 全タブを通して 1 つずつ行う。Web Locks のない環境では、通常の編集だけを受け付け、
   * 同時更新で壊れる操作 (`exclusive`) は断る。
   */
  protected override serialise<T>(task: () => Promise<T>, options: TransactOptions): Promise<T> {
    const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
    if (locks) return locks.request(DB_NAME, task) as Promise<T>;
    if (options.exclusive) {
      return Promise.reject(
        new StorageRefusal(
          'unsupported',
          'このブラウザでは、ほかのタブとの同時更新を防げないため、この操作はできません (データは変更していません)。ブラウザを更新するか、別のブラウザをお使いください。',
        ),
      );
    }
    return super.serialise(task, options);
  }

  /**
   * 空とみなすのは、キーがないときだけ。読めない・壊れているときは例外にする: 空として扱うと、空の内容を
   * 書き出したり、次の保存で残っているデータを上書きしたりする。取り直せる n01 のキャッシュだけは空にする。
   */
  protected load(store: StoreName): Identified[] {
    try {
      const raw = localStorage.getItem(storageKeyOf(store));
      const parsed: unknown = raw === null ? [] : JSON.parse(raw);
      if (!Array.isArray(parsed)) throw new Error(`${storageKeyOf(store)} is not a list`);
      return parsed;
    } catch (error) {
      if (store === 'n01Cache') return [];
      throw error;
    }
  }

  protected size(store: StoreName): number {
    return localStorage.getItem(storageKeyOf(store))?.length ?? 0;
  }

  protected store(store: StoreName, values: Identified[]): void {
    // 容量超過や途中で保存が無効になったときは例外を投げる。保存できたように見せず、
    // ストアが保存の失敗を通知する。
    localStorage.setItem(storageKeyOf(store), JSON.stringify(values));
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

  protected load(store: StoreName): Identified[] {
    return [...(this.data.get(store) ?? [])];
  }

  protected size(): number {
    return 0;
  }

  protected store(store: StoreName, values: Identified[]): void {
    this.data.set(store, values);
  }
}

async function probeLocalStorage(): Promise<boolean> {
  try {
    // `localStorage` に触るだけ (typeof も) で例外になる設定がある。
    const key = `${DB_NAME}:probe`;
    localStorage.setItem(key, '1');
    localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

/** この端末で IndexedDB を使えたことの印 (データではない)。 */
export const BACKEND_MARK_KEY = `${DB_NAME}:backend`;

function markedIndexedDb(): boolean {
  try {
    return localStorage.getItem(BACKEND_MARK_KEY) === 'indexeddb';
  } catch {
    return false;
  }
}

/**
 * 開けなかったデータベースに、すでにデータがありうるか。あるのに別の保存先へ切り替えると、データが
 * 消えたように見え、空の保存先で作業を続けることになる。v1.22.1 以前は印を付けていないので、印がなくても
 * データベースの有無を確かめ、ないと言い切れなければ「ありうる」とする。
 */
async function mayHoldData(error: unknown): Promise<boolean> {
  const name = (error as { name?: unknown } | null)?.name;
  // VersionError: この版より新しいデータベース。AbortError: 版の更新の途中で中断。
  if (name === 'VersionError' || name === 'AbortError' || markedIndexedDb()) return true;
  try {
    return (await indexedDB.databases()).some((database) => database.name === DB_NAME);
  } catch {
    // ブラウザが IndexedDB を使わせない (Cookie のブロック・古い Firefox のプライベートウィンドウ)。
    // shortcut: 許可されていた頃のデータの有無は分からないまま始める, 断ると、この設定の人は観戦もできなくなるため。
    if (name === 'SecurityError' || name === 'InvalidStateError') return false;
    // 確かめられない: すでに localStorage で使っている端末だけは、そのまま続ける。
    return !holdsLocalData();
  }
}

function holdsLocalData(): boolean {
  try {
    return localStorage.getItem(storageKeyOf('teams')) !== null;
  } catch {
    return false;
  }
}

let cached: Promise<StorageBackend> | null = null;

/**
 * Opens (once per page load) the best backend this environment supports. 既存のデータベースを開けないときは
 * 例外を投げる (空の別の保存先には切り替えない)。次の呼び出しで開き直す。
 */
export function openBackend(): Promise<StorageBackend> {
  if (!cached) {
    const opening = (async () => {
      try {
        // 設定によっては `indexedDB` に触るだけ (typeof も) で例外になる。
        if (typeof indexedDB !== 'undefined') {
          const backend = await IndexedDbBackend.open();
          try {
            localStorage.setItem(BACKEND_MARK_KEY, 'indexeddb');
          } catch {
            // 印がなくても動く。
          }
          return backend;
        }
      } catch (error) {
        if (await mayHoldData(error)) throw error;
        // Fall through to the next backend.
      }
      if (await probeLocalStorage()) {
        return new LocalStorageBackend();
      }
      return new MemoryBackend();
    })();
    cached = opening;
    opening.catch(() => {
      if (cached === opening) cached = null;
    });
  }
  return cached;
}

/** Test seam: forgets the cached backend so the next call re-probes. */
export function resetBackendCache(): void {
  cached = null;
}

export { IndexedDbBackend, LocalStorageBackend, MemoryBackend };
