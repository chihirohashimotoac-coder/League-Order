import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type {
  AppSettings,
  LeagueFormat,
  OrderId,
  OrderVersion,
  PairSetting,
  Player,
  SavedOrder,
  SeasonCommit,
  Team,
  TeamId,
} from '../domain/types';
import type { N01CacheRecord } from '../domain/n01/types';
import { Repository, type N01SyncChange, type SeasonChange, type Snapshot } from '../storage/repository';
import { onConnectionEvent, StorageRefusal, type BackendKind } from '../storage/db';
import { buildSeed } from '../storage/seed';
import { adoptDeviceTicket } from '../storage/deviceTicket';
import { isBlankPair } from '../domain/games/pairKey';
import { useToast } from '../components/ui';
import { rescueSnapshot } from '../storage/integrity';
import { sameValue } from '../utils/merge';

/**
 * Application data store.
 *
 * All persistent entities live here; the optimizer and the order session never touch
 * storage. An ordinary edit updates React state first and then writes through to the
 * repository, so the UI stays responsive and keeps working if a write fails (which is
 * exactly what happens on the in-memory fallback backend).
 *
 * 書き込みの結果は 3 通り: 保存できた / 書き込みに失敗した (画面の内容は残し、失敗を知らせる) /
 * 断られた (`StorageRefusal`: 別のタブの変更と両立しない。最新の内容を読み直して知らせる)。
 */

export interface AppData {
  teams: Team[];
  players: Player[];
  formats: LeagueFormat[];
  pairs: PairSetting[];
  orders: SavedOrder[];
  seasonCommits: SeasonCommit[];
  settings: AppSettings;
  /** Cached n01 data (derived, re-fetchable; not part of backups). */
  n01Cache: N01CacheRecord[];
}

/** Records an n01 sync writes in one batch (see `integrations/n01/sync.ts`). */
export type N01SyncWrite = Omit<N01SyncChange, 'activate'>;

/** オーダーの保存の結果。`refused` は、別のタブで変わっていたので上書きしなかったとき。 */
export type SaveOrderResult = { status: 'stored'; order: SavedOrder } | { status: 'failed' | 'refused'; message: string };

/**
 * Outcome of a delete attempt.
 *
 * An order whose appearances are still counted in the season totals cannot be deleted:
 * see `deleteOrder` below and `Repository.deleteOrder`.
 */
export interface DeleteOrderResult {
  ok: boolean;
  reason: 'deleted' | 'seasonCommitted' | 'notFound' | 'failed';
  message: string;
}

export const SEASON_COMMITTED_DELETE_MESSAGE =
  'このオーダーはシーズン成績へ反映されています。先に「シーズン反映を取り消す」必要があります。';

/** Outcome of a season commit, so the UI can report exactly what moved. */
export interface SeasonCommitResult {
  ok: boolean;
  /** Number of players whose totals changed. */
  changed: number;
  /** True when the commit was already up to date and nothing was applied. */
  noop: boolean;
  /** Players whose totals had to be clamped at zero (hand-edited totals). */
  clamped: string[];
  message: string;
}

/**
 * 保存先との接続。
 * - `blocked`: 別のタブの古い接続が閉じるのを待っている (閉じれば自動で続く)。
 * - `newer`: データベースがこの版のアプリより新しい。`failed`: そのほかの理由で開けない。
 * - `wanted`: 新しい版のタブが、この画面が接続を譲るのを待っている。`released`: 譲った (もう保存できない)。
 */
export type StorageConnection = 'opening' | 'blocked' | 'newer' | 'failed' | 'open' | 'wanted' | 'released';

export interface AppStore extends AppData {
  ready: boolean;
  connection: StorageConnection;
  /** 開けなかった保存先を開き直す。 */
  retryOpen(): void;
  /** 新しい版のタブに接続を譲る。 */
  release(): void;
  /** 保存に失敗した変更が、この画面にだけある。 */
  hasFailedWrites: boolean;
  /** データ全体を置き換えるたびに増える。作業中の画面の状態は、これをキーに捨てる。 */
  dataset: number;
  /** この画面が読んだ後に、別のタブがデータ全体を置き換えた (保存はすべて断られる)。 */
  outdated: boolean;
  /** 置き換えられたデータを読み直し、画面を作り直す (`outdated` のとき、利用者が選ぶ)。 */
  reload(): Promise<void>;
  backendKind: BackendKind | null;
  /** Non-null when persistence is degraded and the user should be told. */
  storageNotice: string | null;
  activeTeamId: TeamId | null;
  activeTeam: Team | null;
  /** Players of the active team, non-archived first. */
  teamPlayers: Player[];
  /** Formats usable by the active team (team-specific plus shared). */
  teamFormats: LeagueFormat[];
  teamPairs: PairSetting[];
  teamOrders: SavedOrder[];
  /** Ledger lookup by order id. */
  seasonCommitFor(orderId: OrderId): SeasonCommit | null;

  /*
   * 編集は、保存できたら true を返す。false のとき、理由はすでに知らせてある。`base` は編集を始めたときの
   * レコード (新しいレコードなら null、省略すると今の画面の値): 変えた項目だけが、最新のレコードに当たる。
   */
  setActiveTeam(teamId: TeamId): Promise<boolean>;
  saveTeam(team: Team, base?: Team | null): Promise<boolean>;
  /** Resolves once the deletion is stored, so a confirmed delete cannot come back. */
  deleteTeam(teamId: TeamId): Promise<void>;
  savePlayer(player: Player, base?: Player | null): Promise<boolean>;
  deletePlayer(playerId: string): Promise<boolean>;
  saveFormat(format: LeagueFormat, base?: LeagueFormat | null): Promise<boolean>;
  deleteFormat(formatId: string): Promise<boolean>;
  /** 何も設定していない状態 (`isBlankPair`) に戻すと、行を消す。 */
  savePair(pair: PairSetting): Promise<boolean>;
  /** `base` は、作業を始めたとき (または最後に保存したとき) のオーダー。新しいオーダーなら null。 */
  saveOrder(order: SavedOrder, base: SavedOrder | null): Promise<SaveOrderResult>;
  /**
   * Deletes a saved order, or refuses when its season contribution is still counted.
   * Deleting never rolls season totals back by itself — that is `withdrawSeason`.
   */
  deleteOrder(orderId: string): Promise<DeleteOrderResult>;
  /**
   * 設定を変える。変更は**最新の**設定に当たるので、同じ操作の中のほかの変更 (まだ描画されていないもの) も、
   * 別のタブの変更も消さない。今の値から決める変更は、関数で渡す。
   */
  updateSettings(change: Partial<AppSettings> | ((latest: AppSettings) => Partial<AppSettings>)): Promise<boolean>;
  /**
   * Applies a finalized version's appearances to the season totals, idempotently.
   * Re-running it for the same version changes nothing; running it for a newer version
   * applies only the difference (see `domain/orders/seasonLedger.ts`).
   * Resolves once it is stored (one transaction); the screen changes only then.
   * 計算は保存済みのオーダー・台帳・累計から行う (`Repository.commitSeason`)。
   */
  commitSeason(order: SavedOrder, version: OrderVersion): Promise<SeasonCommitResult>;
  /** Withdraws an order's season contribution entirely; resolves once it is stored. */
  withdrawSeason(orderId: OrderId): Promise<SeasonCommitResult>;
  /** データ全体の置き換えを始められるか (できなければ、理由を知らせて例外)。端末の設定などを先に消す前に確かめる。 */
  checkReplaceable(): Promise<void>;
  /**
   * `seen`: 確認画面に示した保存先の内容 (`storedSnapshot`)。それから変わっていれば、置き換えずに断る。
   * `onStored`: 保存が終わり、画面を作り直す直前に行うこと (失敗しても、画面は新しいデータになる)。
   */
  replaceEverything(snapshot: Snapshot, options?: { seen?: Snapshot; onStored?: () => void }): Promise<void>;
  /** First run: installs the sample team (labelled as demo data). */
  loadSample(): Promise<void>;
  /**
   * First run: creates the captain's own team with its roster and first format in one
   * step, and makes it the active team.
   */
  createTeamSetup(team: Team, players: readonly Player[], format: LeagueFormat): Promise<void>;
  /**
   * Stores the result of an n01 sync (team binding, players, managed format, cache) as one
   * batch, and only then shows it. `activate` makes the team the active one (new teams).
   */
  applyN01Sync(write: N01SyncWrite, options?: { activate?: boolean }): Promise<void>;
  /** Cached n01 records of a team. */
  n01CacheFor(teamId: TeamId): N01CacheRecord[];
  /**
   * When a sync of the team last succeeded *in this app session* (not persisted). Only
   * this may be called "最新": a cache read back after a restart is just old data.
   */
  n01SessionSyncAt(teamId: TeamId): number | null;
  snapshot(): Snapshot;
  /** 保存先の今の内容。画面が古い (データ全体が置き換えられた) か、読めなければ例外。 */
  storedSnapshot(): Promise<Snapshot>;
  /**
   * 書き出す内容。ふだんは保存先の内容を 1 つのトランザクションで読む (画面には、別のタブの変更の一部しか
   * ないことがある)。保存できていない変更があるか、保存先が置き換えられた・読めないときは、画面の内容 (`unsaved`)。
   */
  exportSnapshot(): Promise<{ snapshot: Snapshot; unsaved: boolean }>;
}

/** 使用中のチーム: 設定のチームがなければ、最初のチーム。 */
const activeTeamOf = ({ settings, teams }: Pick<AppData, 'settings' | 'teams'>): TeamId | null =>
  settings.activeTeamId && teams.some((team) => team.id === settings.activeTeamId) ? settings.activeTeamId : (teams[0]?.id ?? null);

const AppStoreContext = createContext<AppStore | null>(null);

const EMPTY: AppData = {
  teams: [],
  players: [],
  formats: [],
  pairs: [],
  orders: [],
  seasonCommits: [],
  n01Cache: [],
  settings: {
    activeTeamId: null,
    optimizer: {
      defaultMaxConsecutive: 2,
      consecutiveMode: 'soft',
      minAppearanceMode: 'hard',
      fairnessScope: 'today',
      timeLimitMs: 1200,
      nodeLimit: 300_000,
      maxCombosPerGame: 400,
      beamWidth: 48,
    },
    lastPreset: 'BALANCED',
    customWeights: {
      strength: 0.6,
      gameFit: 0.5,
      pairFit: 0.4,
      fairness: 0.9,
      roleFairness: 0.3,
      novelty: 0.05,
      consecutive: 0.5,
      season: 0.25,
    },
    n01: { autoSync: true, historyDepth: 2, showPredictions: true },
  },
};

const STORAGE_NOTICES: Partial<Record<BackendKind, string>> = {
  localstorage:
    'IndexedDB が使用できないため localStorage に保存しています。データ量が多いと保存できない場合があります。',
  memory:
    'このブラウザ・モードでは保存領域が使用できません。データはこのタブを閉じると失われます。JSON エクスポートで控えを取ってください。',
};

const WRITE_FAILURE_NOTICE =
  '保存に失敗しました。表示中の内容はこのタブでは有効ですが、保存されていません。JSON エクスポートで控えを取ってください。';

/** 別のタブに「データ全体を置き換えた」と知らせる (再読み込みの案内用。保存を断るのは `Repository` の照合)。 */
const CHANNEL = 'darts-league-order:replaced';

/** A season commit or withdrawal that could not be stored: nothing was changed. */
const SEASON_WRITE_FAILED = '保存に失敗したため、シーズン累計は変更していません。もう一度お試しください。';

export function AppStoreProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [data, setData] = useState<AppData>(EMPTY);
  const [ready, setReady] = useState(false);
  const [connection, setConnection] = useState<StorageConnection>('opening');
  const [openAttempt, setOpenAttempt] = useState(0);
  const [backendKind, setBackendKind] = useState<BackendKind | null>(null);
  /** Set once a write has actually failed, so a lost save is never silent (spec §24). */
  const [writeFailed, setWriteFailed] = useState(false);
  const [sessionSyncs, setSessionSyncs] = useState<Record<TeamId, number>>({});
  const [dataset, setDataset] = useState(0);
  const [outdated, setOutdated] = useState(false);
  /**
   * 状態に置く: 各操作は、それを作った描画のときの Repository (= データの世代) に結び付く。データ全体を
   * 置き換えると新しいインスタンスに替わり、置き換え前から続く処理 (n01 の同期など) の書き込みは断られる。
   */
  const [repository, setRepository] = useState<Repository | null>(null);
  /**
   * 保存に失敗し、画面にだけ変更があるレコードと、最後に保存できていた値 (作成に失敗したものは null)。次の
   * 保存はこの値からの差分にして、保存できなかった変更も一緒に保存する。
   */
  const unsavedFrom = useRef(new Map<string, { id: string } | null>());
  /** 保存先から最後にまとめて読んだ内容。もう読めないとき (置き換え後など) に、累計と台帳をそろえて書き出す。 */
  const lastRead = useRef<Snapshot | null>(null);
  const channelRef = useRef<BroadcastChannel | null>(null);
  const toast = useToast();

  const load = useCallback(async (from: Repository): Promise<AppData> => {
    const snapshot = await from.loadAll();
    // The cache is a convenience: a failure to read it must never stop the app.
    const n01Cache = await from.loadN01Cache().catch(() => [] as N01CacheRecord[]);
    return { ...snapshot, n01Cache };
  }, []);

  useEffect(
    () => onConnectionEvent((event) => setConnection((current) => (event === 'blocked' ? 'blocked' : current === 'released' ? current : 'wanted'))),
    [],
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const opened = await Repository.open();
      await opened.claimEpoch().catch(() => undefined);
      // No seeding here: an empty database is the first-run state, where the captain
      // chooses between their own team and the sample (see `loadSample`). Seeding
      // silently made the demo roster look like real data, and "delete everything" could
      // never get back to a clean start.
      const loaded = await load(opened);
      if (cancelled) return;
      setRepository(opened);
      setBackendKind(opened.backendKind);
      lastRead.current = loaded;
      setData(loaded);
      // 読み込みの間に、新しい版のタブが待ち始めていることがある。
      setConnection((current) => (current === 'wanted' ? current : 'open'));
      setReady(true);
    })().catch((error: unknown) => {
      // 空の状態で始めない: データはそのまま残っている。
      if (!cancelled) setConnection((error as { name?: unknown } | null)?.name === 'VersionError' ? 'newer' : 'failed');
    });
    return () => {
      cancelled = true;
    };
  }, [load, openAttempt]);

  useEffect(() => {
    if (!repository || typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel(CHANNEL);
    channelRef.current = channel;
    channel.onmessage = () => {
      void repository.isCurrent().then((current) => setOutdated(!current), () => undefined);
    };
    return () => {
      channelRef.current = null;
      channel.close();
    };
  }, [repository]);

  /** 書き込みの失敗 (容量不足など): 画面の内容は残し、必ず知らせる。 */
  const reportFailure = useCallback(() => {
    setWriteFailed(true);
    toast.show(WRITE_FAILURE_NOTICE, 'error');
  }, [toast]);

  const dataRef = useRef(data);
  dataRef.current = data;
  const writeFailedRef = useRef(writeFailed);
  writeFailedRef.current = writeFailed;

  /** 書き込みを断られた: 理由を知らせ、画面を保存済みの最新の内容にそろえる。 */
  const handleRefusal = useCallback(
    async (from: Repository, refusal: StorageRefusal, notify = true): Promise<void> => {
      if (notify) toast.show(refusal.message, 'error');
      if (refusal.kind === 'stale') setOutdated(true);
      // 保存できていない内容が画面にだけあるときは、読み直して消さない (書き出しで控えを取れるように)。
      if (refusal.kind === 'stale' || writeFailedRef.current) return;
      try {
        const next = from.fork();
        const loaded = await load(next);
        // 作業中のチームのまま読み直す: 別のタブが使用中のチームを切り替えても、この画面の未保存のオーダーを
        // 捨てない。そのチームが消えていれば切り替えず、読み直しを案内する。
        const working = activeTeamOf(dataRef.current);
        if (!(await from.isCurrent()) || (working !== null && !loaded.teams.some((team) => team.id === working))) setOutdated(true);
        else {
          lastRead.current = loaded;
          setData({ ...loaded, settings: { ...loaded.settings, activeTeamId: working ?? loaded.settings.activeTeamId } });
        }
      } catch {
        // 読み直せなくても、断ったこと自体は知らせてある。
      }
    },
    [load, toast],
  );

  /** 累計・台帳を動かした後や消した後に、書き出し用の控え (`lastRead`) を新しくする。画面には出さない。 */
  const remember = useCallback(async (from: Repository): Promise<void> => {
    const snapshot = await from.readSnapshot().catch(() => null);
    if (snapshot) lastRead.current = snapshot;
  }, []);

  /**
   * Applies a state change and persists it.
   *
   * A persistence failure never breaks the UI — the in-memory state stays authoritative
   * so the captain can finish the match — but it is never swallowed either: a lost write
   * is reported immediately and latched into `storageNotice`, because a save that only
   * looks successful is how an order disappears on the next reload (spec §24).
   *
   * 競合で断られた変更は、保存できなかった変更とは違って画面に残さない: この変更だけを取り消す。
   */
  const write = useCallback(
    async (update: (current: AppData) => AppData, persist: (from: Repository) => Promise<void>): Promise<boolean> => {
      let change: { before: AppData; after: AppData } | undefined;
      setData((current) => {
        const after = update(current);
        change = { before: current, after };
        return after;
      });
      if (!repository) return false;
      try {
        await persist(repository);
        return true;
      } catch (error) {
        if (error instanceof StorageRefusal) {
          if (error.kind === 'conflict') setData((current) => (change ? undone(current, change.before, change.after) : current));
          await handleRefusal(repository, error);
        } else reportFailure();
        return false;
      }
    },
    [repository, handleRefusal, reportFailure],
  );

  const store = useMemo<AppStore>(() => {
    const activeTeamId = activeTeamOf(data);

    const activeTeam = data.teams.find((team) => team.id === activeTeamId) ?? null;

    const teamPlayers = data.players
      .filter((player) => player.teamId === activeTeamId)
      .sort(
        (a, b) =>
          Number(a.archived) - Number(b.archived) ||
          a.createdAt - b.createdAt ||
          a.name.localeCompare(b.name, 'ja'),
      );

    const teamFormats = data.formats
      .filter((format) => format.teamId === activeTeamId || format.teamId === null)
      .sort((a, b) => a.createdAt - b.createdAt);

    const teamPairs = data.pairs.filter((pair) => pair.teamId === activeTeamId);
    const teamOrders = data.orders
      .filter((order) => order.teamId === activeTeamId)
      .sort((a, b) => b.createdAt - a.createdAt);

    const snapshot = (): Snapshot => ({
      teams: data.teams,
      players: data.players,
      formats: data.formats,
      pairs: data.pairs,
      orders: data.orders,
      seasonCommits: data.seasonCommits,
      settings: { ...data.settings, activeTeamId },
    });

    const seasonCommitFor = (orderId: OrderId): SeasonCommit | null =>
      data.seasonCommits.find((commit) => commit.id === orderId) ?? null;

    /**
     * 1 件の編集を保存する。別のタブの変更が合わさったときは、合わせた後のレコードを画面に出す。
     * `base` を省くと、今の画面の値を編集前の値とみなす。保存に失敗した変更が残っていれば `unsavedFrom` を使う。
     */
    const stored = async <K extends 'teams' | 'players' | 'formats' | 'pairs'>(
      kind: K,
      next: AppData[K][number],
      base: AppData[K][number] | null | undefined,
      save: (known: AppData[K][number] | null) => Promise<AppData[K][number]>,
    ): Promise<void> => {
      const rows = data[kind] as AppData[K][number][];
      const held = unsavedFrom.current.has(next.id);
      const known = held ? (unsavedFrom.current.get(next.id) as AppData[K][number] | null) : base === undefined ? (rows.find((row) => row.id === next.id) ?? null) : base;
      try {
        const merged = await save(known);
        // 先に始めた保存が、この保存の間に失敗した: その変更はまだ保存できていないので、画面から消さず、次に保存する。
        if (!held && unsavedFrom.current.has(next.id)) return;
        unsavedFrom.current.delete(next.id);
        if (!sameValue(merged, next)) {
          setData((current) => ({ ...current, [kind]: upsert(current[kind] as { id: string }[], merged) }));
        }
      } catch (error) {
        if (!(error instanceof StorageRefusal) && !unsavedFrom.current.has(next.id)) unsavedFrom.current.set(next.id, known);
        throw error;
      }
    };

    const changeSettings: AppStore['updateSettings'] = (change) => {
      const apply = (latest: AppSettings): AppSettings => ({ ...latest, ...(typeof change === 'function' ? change(latest) : change) });
      let shown: AppSettings | undefined;
      return write(
        (current) => {
          shown = apply(current.settings);
          return { ...current, settings: shown };
        },
        async (from) => {
          const saved = await from.updateSettings(apply);
          // 別のタブの変更と合わさった、保存した値を画面に出す。この後の編集がすでに画面にあれば、それが保存
          // されたときに合わせる。使用中のチームは画面ごとのものなので、別のタブの切り替えには合わせない。
          // 保存できていない変更があれば、それを画面から消さない。
          if (writeFailedRef.current) return;
          setData((current) =>
            shown && sameValue(current.settings, shown) ? { ...current, settings: { ...saved, activeTeamId: current.settings.activeTeamId } } : current,
          );
        },
      );
    };

    /**
     * 確定してから画面に出す操作 (下記)。失敗も拒否も知らせてから投げ直すので、呼び出し側は成功を表示しない。
     * 保存先がまだなければ undefined (起動前)。
     */
    const confirmed = async <T,>(persist: (from: Repository) => Promise<T>): Promise<T> => {
      if (!repository) throw new Error('storage is not ready');
      try {
        return await persist(repository);
      } catch (error) {
        if (error instanceof StorageRefusal) await handleRefusal(repository, error);
        else reportFailure();
        throw error;
      }
    };

    /** シーズン累計を動かす操作。保存できたものだけを画面に出す。 */
    const season = async (
      persist: (from: Repository) => Promise<SeasonChange | null>,
      describe: (change: SeasonChange) => string,
      orderId: OrderId,
    ): Promise<SeasonCommitResult> => {
      const refused = (message: string): SeasonCommitResult => ({ ok: false, changed: 0, noop: true, clamped: [], message });
      if (!repository) return refused(SEASON_WRITE_FAILED);
      let change: SeasonChange | null;
      try {
        change = await persist(repository);
      } catch (error) {
        if (error instanceof StorageRefusal) {
          await handleRefusal(repository, error, false);
          return refused(error.message);
        }
        setWriteFailed(true);
        return refused(SEASON_WRITE_FAILED);
      }
      void remember(repository);
      setData((current) => ({
        ...current,
        players: (change?.updatedPlayers ?? []).reduce((acc, player) => upsert(acc, player), current.players),
        orders: change?.order
          ? upsert(current.orders, change.order)
          : current.orders.map((order) => (order.id === orderId && !change ? { ...order, seasonApplied: false } : order)),
        seasonCommits: change?.commit
          ? upsert(current.seasonCommits, change.commit)
          : current.seasonCommits.filter((commit) => commit.id !== orderId),
      }));
      if (!change) return refused('まだ反映されていません');
      return { ok: true, changed: change.updatedPlayers.length, noop: change.noop, clamped: change.clamped, message: describe(change) };
    };

    return {
      ...data,
      ready,
      connection,
      retryOpen: () => {
        setConnection('opening');
        setOpenAttempt((n) => n + 1);
      },
      release: () => {
        repository?.close();
        setConnection('released');
      },
      hasFailedWrites: writeFailed,
      dataset,
      outdated,
      backendKind,
      storageNotice: writeFailed
        ? WRITE_FAILURE_NOTICE
        : backendKind
          ? (STORAGE_NOTICES[backendKind] ?? null)
          : null,
      activeTeamId,
      activeTeam,
      teamPlayers,
      teamFormats,
      teamPairs,
      teamOrders,
      seasonCommitFor,

      reload: async () => {
        if (!repository) return;
        const next = repository.fork();
        const loaded = await load(next);
        adoptDeviceTicket();
        lastRead.current = loaded;
        unsavedFrom.current.clear();
        setRepository(next);
        setData(loaded);
        setOutdated(false);
        setSessionSyncs({});
        setDataset((current) => current + 1);
      },

      checkReplaceable: () => confirmed((from) => from.checkReplaceable()),

      setActiveTeam: (teamId) => changeSettings({ activeTeamId: teamId }),

      saveTeam: (team, base) =>
        write(
          (current) => ({
            ...current,
            teams: upsert(current.teams, team),
            settings: current.settings.activeTeamId
              ? current.settings
              : { ...current.settings, activeTeamId: team.id },
          }),
          (from) => stored('teams', team, base, (known) => from.saveTeam(team, known)),
        ),

      /**
       * Deletes a team and everything scoped to it.
       *
       * Unlike the ordinary writes above, this one persists *before* the UI reports the
       * team gone, and the caller awaits it. Deleting a team is confirmed, destructive
       * and unrecoverable, so the one thing it must never do is look done and then come
       * back: with the optimistic path the screen updated immediately while the removal
       * was still in flight, and reopening the app in that window brought the team back
       * with all of its data. Paying a few milliseconds here buys a deletion that means
       * what it says.
       *
       * The new active team is saved in the same step. Previously only the in-memory copy
       * moved, leaving stored settings pointing at a team that no longer existed.
       */
      deleteTeam: async (teamId) => {
        const seen = new Set([...data.players, ...data.orders].filter((row) => row.teamId === teamId).map((row) => row.id));
        await confirmed((from) => from.deleteTeam(teamId, seen).then(() => void remember(from)));

        setData((current) => {
          const teams = current.teams.filter((team) => team.id !== teamId);
          return {
            ...current,
            teams,
            players: current.players.filter((player) => player.teamId !== teamId),
            formats: current.formats.filter((format) => format.teamId !== teamId),
            pairs: current.pairs.filter((pair) => pair.teamId !== teamId),
            orders: current.orders.filter((order) => order.teamId !== teamId),
            seasonCommits: current.seasonCommits.filter((commit) => commit.teamId !== teamId),
            n01Cache: current.n01Cache.filter((record) => record.teamId !== teamId),
            settings:
              current.settings.activeTeamId === teamId
                ? { ...current.settings, activeTeamId: teams[0]?.id ?? null }
                : current.settings,
          };
        });
      },

      savePlayer: (player, base) =>
        write(
          (current) => ({ ...current, players: upsert(current.players, player) }),
          (from) => stored('players', player, base, (known) => from.savePlayer(player, known)).then(() => void remember(from)),
        ),

      deletePlayer: (playerId) =>
        write(
          (current) => ({
            ...current,
            players: current.players.filter((player) => player.id !== playerId),
            // Pair settings that reference the removed player are meaningless.
            pairs: current.pairs.filter((pair) => pair.a !== playerId && pair.b !== playerId),
          }),
          (from) => from.deletePlayer(playerId).then(() => void remember(from)),
        ),

      saveFormat: (format, base) =>
        write(
          (current) => ({ ...current, formats: upsert(current.formats, format) }),
          (from) => stored('formats', format, base, (known) => from.saveFormat(format, known)),
        ),

      deleteFormat: (formatId) =>
        write(
          (current) => ({ ...current, formats: current.formats.filter((f) => f.id !== formatId) }),
          (from) => from.deleteFormat(formatId).then(() => void remember(from)),
        ),

      savePair: (pair) =>
        write(
          (current) => ({ ...current, pairs: isBlankPair(pair) ? current.pairs.filter((entry) => entry.id !== pair.id) : upsert(current.pairs, pair) }),
          (from) => stored('pairs', pair, undefined, (known) => from.savePair(pair, known)).then(() => void remember(from)),
        ),

      saveOrder: async (order, base) => {
        try {
          // 保存先が決める値 (反映済みの印) を含む、保存したままのオーダーを画面に出す。
          const saved = repository ? await repository.saveOrder(order, base) : order;
          setData((current) => ({ ...current, orders: upsert(current.orders, saved) }));
          return { status: 'stored', order: saved };
        } catch (error) {
          if (error instanceof StorageRefusal) {
            await handleRefusal(repository!, error, false);
            return { status: 'refused', message: error.message };
          }
          // 保存できていないが、書き出しで控えを取れるように画面には残す。
          setData((current) => ({ ...current, orders: upsert(current.orders, order) }));
          setWriteFailed(true);
          return { status: 'failed', message: WRITE_FAILURE_NOTICE };
        }
      },

      deleteOrder: async (orderId) => {
        // Season totals are the one thing in this app that cannot be reconstructed from
        // anything else. An order that still has a ledger entry is therefore undeletable
        // until the captain explicitly withdraws the contribution, which keeps the two
        // steps visible instead of silently changing the standings. 台帳は、削除と同じ
        // トランザクションで保存先のものを確かめる (画面の台帳は古いことがある)。
        const order = data.orders.find((entry) => entry.id === orderId);
        if (!order) return { ok: false, reason: 'notFound', message: 'オーダーが見つかりません' };
        try {
          if ((await repository?.deleteOrder(orderId, order)) === 'blocked') {
            await handleRefusal(repository!, new StorageRefusal('conflict', SEASON_COMMITTED_DELETE_MESSAGE), false);
            return { ok: false, reason: 'seasonCommitted', message: SEASON_COMMITTED_DELETE_MESSAGE };
          }
        } catch (error) {
          if (error instanceof StorageRefusal) {
            await handleRefusal(repository!, error, false);
            return { ok: false, reason: 'failed', message: error.message };
          }
          return { ok: false, reason: 'failed', message: '保存に失敗したため、削除していません。もう一度お試しください。' };
        }
        if (repository) void remember(repository);
        setData((current) => ({ ...current, orders: current.orders.filter((entry) => entry.id !== orderId) }));
        return { ok: true, reason: 'deleted', message: '削除しました' };
      },

      updateSettings: changeSettings,

      /*
       * A season commit and its withdrawal store first, in one transaction, and update the
       * screen afterwards (like the operations further below). They rewrite the season
       * totals that every later order is generated from, and the captain confirmed each in
       * a dialog: shown as done while the three writes were still in flight, a reload in
       * that window kept the raised totals without their ledger entry — the next commit
       * then added the same appearances a second time, and nothing was left to withdraw.
       * 計算も保存先の最新の値から同じトランザクションの中で行うので、続けて押しても、別のタブから
       * 同時に反映しても、後のものは先のものが確定した累計から始まる。
       */
      commitSeason: (order, version) =>
        season(
          (from) => from.commitSeason(order.id, version, Date.now()),
          (change) =>
            change.noop
              ? `v${version.version} は既に反映済みです (二重加算はありません)`
              : `v${version.version} をシーズン累計へ反映しました (${change.updatedPlayers.length} 名を更新)`,
          order.id,
        ),

      withdrawSeason: (orderId) =>
        season(
          (from) => from.withdrawSeason(orderId),
          (change) => `シーズン反映を取り消しました (${change.updatedPlayers.length} 名を更新)`,
          orderId,
        ),

      /*
       * The operations below store first and update the screen afterwards, which is the
       * opposite of the optimistic `write()` used for ordinary edits above.
       *
       * The split is deliberate. An ordinary edit — renaming a player, saving an order —
       * should never make the captain wait on IO, and losing one to a failed write costs
       * a retype. These are different: each one replaces or creates the whole database,
       * every caller already awaits them, and each is something the captain explicitly
       * confirmed. Updating the screen first makes them *look* finished while the write
       * is still in flight, and reopening the app inside that window undoes them — a
       * deleted sample comes back, a reset restores everything, a just-created team is
       * missing. CI caught two of these, on `deleteTeam` and on 全データ削除; the rest
       * share the shape and are corrected here rather than one failure at a time.
       *
       * `applyN01Sync` below already works this way.
       */
      replaceEverything: async (incoming, { seen, onStored } = {}) => {
        // 置き換え前の画面や処理は、元のインスタンス (古い世代) のまま断られる。
        const next = await confirmed(async (from) => {
          const replaced = from.fork();
          await replaced.replaceAll(incoming, { seen });
          return replaced;
        });
        // ここから先は確定済み: 知らせや後始末に失敗しても、画面は必ず新しいデータに切り替える。
        for (const step of [() => channelRef.current?.postMessage('replaced'), onStored]) {
          try {
            step?.();
          } catch (error) {
            console.error('データの置き換え後の処理に失敗しました', error);
          }
        }
        lastRead.current = incoming;
        unsavedFrom.current.clear();
        setRepository(next);
        // A replace clears every store, the n01 cache included (it is re-fetchable).
        setData({ ...incoming, n01Cache: [] });
        setSessionSyncs({});
        setWriteFailed(false);
        setOutdated(false);
        setDataset((current) => current + 1);
      },

      loadSample: async () => {
        const sample = buildSeed();
        const next = await confirmed(async (from) => {
          const replaced = from.fork();
          const settings = await replaced.replaceAll(sample, { onlyIfEmpty: true });
          return { replaced, loaded: { ...sample, settings } };
        });
        lastRead.current = next.loaded;
        setRepository(next.replaced);
        setData({ ...next.loaded, n01Cache: [] });
      },

      createTeamSetup: async (team, players, format) => {
        await confirmed((from) => from.saveTeamSetup({ team, players, format }));
        setData((current) => ({
          ...current,
          teams: upsert(current.teams, team),
          players: players.reduce((acc, player) => upsert(acc, player), current.players),
          formats: upsert(current.formats, format),
          settings: { ...current.settings, activeTeamId: team.id },
        }));
      },

      applyN01Sync: async (change, options = {}) => {
        const stored = await confirmed((from) => from.applyN01Sync({ ...change, activate: options.activate }));
        const { team, players } = stored ?? change;
        setData((current) => ({
          ...current,
          teams: upsert(current.teams, team),
          players: players.reduce((acc, player) => upsert(acc, player), current.players),
          formats: change.format ? upsert(current.formats, change.format) : current.formats,
          n01Cache: change.cache.reduce(
            (acc, record) => upsert(acc, record),
            current.n01Cache.filter((record) => !change.removeCache?.includes(record.id)),
          ),
          settings: options.activate
            ? { ...current.settings, activeTeamId: change.team.id }
            : current.settings,
        }));
        const fetchedAt = change.cache.find((record) => record.kind === 'sync')?.fetchedAt;
        if (fetchedAt !== undefined) setSessionSyncs((current) => ({ ...current, [change.team.id]: fetchedAt }));
      },

      n01SessionSyncAt: (teamId) => sessionSyncs[teamId] ?? null,

      n01CacheFor: (teamId) => data.n01Cache.filter((record) => record.teamId === teamId),

      snapshot,

      storedSnapshot: async () => {
        if (!repository) throw new Error('storage is not ready');
        return repository.readSnapshot();
      },

      exportSnapshot: async () => {
        const stored = await repository?.readSnapshot().catch(() => null);
        if (stored && !writeFailed) return { snapshot: stored, unsaved: false };
        // 画面の累計は、別のタブの反映を台帳なしで含むことがある: 累計と台帳は、同時に読んだものを使う。
        const known = stored ?? lastRead.current;
        return { snapshot: known ? rescueSnapshot(snapshot(), known) : snapshot(), unsaved: true };
      },
    };
  }, [data, ready, connection, dataset, outdated, backendKind, writeFailed, repository, load, write, sessionSyncs, handleRefusal, reportFailure, remember]);

  return <AppStoreContext.Provider value={store}>{children}</AppStoreContext.Provider>;
}

/** `before` → `after` の変更だけを `current` から取り消す。その後にまた変わった行は、そのままにする。 */
function undone(current: AppData, before: AppData, after: AppData): AppData {
  const revert = <T extends { id: string }>(rows: T[], old: readonly T[], next: readonly T[]): T[] => {
    if (old === next) return rows;
    const [was, now] = [new Map(old.map((row) => [row.id, row])), new Map(next.map((row) => [row.id, row]))];
    let result = rows;
    for (const id of new Set([...was.keys(), ...now.keys()])) {
      const row = was.get(id);
      if (row === now.get(id) || result.find((entry) => entry.id === id) !== now.get(id)) continue;
      result = row ? upsert(result, row) : result.filter((entry) => entry.id !== id);
    }
    return result;
  };
  return {
    ...current,
    teams: revert(current.teams, before.teams, after.teams),
    players: revert(current.players, before.players, after.players),
    formats: revert(current.formats, before.formats, after.formats),
    pairs: revert(current.pairs, before.pairs, after.pairs),
  };
}

function upsert<T extends { id: string }>(list: readonly T[], value: T): T[] {
  const index = list.findIndex((entry) => entry.id === value.id);
  if (index < 0) return [...list, value];
  const next = [...list];
  next[index] = value;
  return next;
}

export function useAppStore(): AppStore {
  const store = useContext(AppStoreContext);
  if (!store) throw new Error('useAppStore must be used inside <AppStoreProvider>');
  return store;
}
