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
import { teamLabel } from '../domain/orders/ownership';
import { isBlankPair, pairKey } from '../domain/games/pairKey';
import { useToast } from '../components/ui';
import { changedKeys, rebase, sameValue } from '../utils/merge';

/**
 * Application data store.
 *
 * All persistent entities live here; the optimizer and the order session never touch storage.
 *
 * 保存先が正本。画面 (`data`) は保存できた値を示し、書き込みに失敗した変更は `unsaved` に分けて持つ。
 * 断られた変更 (`StorageRefusal`: 別のタブの変更と両立しない) は残さず、最新の内容を読み直す。
 * 決まりは docs/UNSAVED_CHANGES.md。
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

/** 保存できなかった変更 1 件 (レコードごとに 1 件。設定はまとめて 1 件)。 */
export interface UnsavedChange {
  key: string;
  label: string;
  /** 保存できたら true。できなければ理由を知らせ、一覧に残す。 */
  retry(): Promise<boolean>;
  /** 使用中のチームは変わらない。 */
  discard(): void;
  /** 再試行すると使用中になるチーム (保存できなかったチームの切り替えだけ)。作業中のオーダーを失うので、確かめてから行う。 */
  switchesTo?: TeamId;
}

type RowKind = 'teams' | 'players' | 'formats' | 'pairs' | 'orders';
/** 使用中のチームは含めない: 保存できてから変える (`setActiveTeam`)。 */
type SettingsPatch = Omit<Partial<AppSettings>, 'activeTeamId'>;
type SettingsChange = SettingsPatch | ((latest: AppSettings) => SettingsPatch);
/**
 * 保存できなかった行。`base` と `next` で違う項目だけが未保存で、`base` のその項目は変える直前の保存済みの値。
 * `base` が null なら新しい行 (ペア設定は、行がないことを「普通・0 回」とみなすので null にしない)。
 */
interface UnsavedRow {
  kind: RowKind;
  base: { id: string } | null;
  next: { id: string };
}
interface Unsaved {
  rows: UnsavedRow[];
  settings: SettingsChange[];
  /** 保存できなかったチームの切り替え先。画面の使用中のチームには重ねない。 */
  switchTo: TeamId | null;
}
const NOTHING_UNSAVED: Unsaved = { rows: [], settings: [], switchTo: null };

/** 中の 1 つずつを項目とみなす設定。変更には、変えた項目だけを入れる (`narrowed`)。 */
const NESTED_SETTINGS = ['optimizer', 'customWeights', 'n01'] as const;
type Fields = Record<string, unknown>;

const withSettings = (settings: AppSettings, changes: readonly SettingsChange[]): AppSettings =>
  changes.reduce<AppSettings>((latest, change) => {
    if (typeof change === 'function') return { ...latest, ...change(latest) };
    const nested = NESTED_SETTINGS.filter((key) => change[key]).map((key) => [key, { ...latest[key], ...change[key] }]);
    return { ...latest, ...change, ...Object.fromEntries(nested) };
  }, settings);

/** `shown` (画面の設定) から変えた項目だけにする: 別のタブが変えた隣の項目を、画面の古い値に戻さない。 */
function narrowed(shown: AppSettings, change: SettingsPatch): SettingsPatch {
  const result = { ...change } as Fields;
  for (const key of NESTED_SETTINGS) {
    if (!change[key]) continue;
    const [from, to] = [shown[key] ?? {}, change[key]] as Fields[];
    const keys = changedKeys(from, to);
    if (keys.length > 0) result[key] = Object.fromEntries(keys.map((name) => [name, to[name]]));
    else delete result[key];
  }
  return result as SettingsPatch;
}

type SaveResult = 'stored' | 'failed' | 'refused';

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
  /** 結果を待っている保存がある (まだ保存済みではない)。 */
  saving: boolean;
  /**
   * 使用中のチームを変えうる保存の結果を待っている間の説明 (待っていなければ null)。結果が決まるまで、使用中の
   * チームは元のまま。成功すると作業中のオーダーは切り離されるので、この間は新しい作業を始めさせない。
   */
  switching: string | null;
  /** 保存中のペア設定の結果が決まるのを待ち、保存済みのペア設定を返す (先に見せているだけの値で生成しない)。 */
  settledPairs(teamId: TeamId): Promise<PairSetting[]>;
  /** 保存できなかった変更。正本の写し (ほかの項目) には混ぜない (docs/UNSAVED_CHANGES.md)。 */
  unsaved: readonly UnsavedChange[];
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

  /** 保存できてから、使用中のチームを変える。頼んだ順に 1 つずつ行い、保存の途中では取りやめられない。 */
  setActiveTeam(teamId: TeamId): Promise<boolean>;
  /*
   * 編集は、保存できたら true を返す。false のとき、理由はすでに知らせてある。`base` は編集を始めたときの
   * レコード (新しいレコードなら null、省略すると今の画面の値): 変えた項目だけが、最新のレコードに当たる。
   */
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
  updateSettings(change: SettingsChange): Promise<boolean>;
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
   * 書き出す内容: 保存先の今の内容を 1 つのトランザクションで読む (画面の内容は混ぜない)。`replaced` は、
   * この画面が読んだ後に別のタブが全体を置き換えていたとき。読めなければ例外。
   */
  exportSnapshot(): Promise<{ snapshot: Snapshot; replaced: boolean }>;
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

const WRITE_FAILED = '保存に失敗しました。変更は「未保存の変更」に残しています。空き容量を確かめて、再試行してください。';
/** 確定してから画面に出す操作が失敗したとき。 */
const NOTHING_CHANGED = '保存に失敗しました。何も変わっていません。もう一度お試しください。';

/** 別のタブに「データ全体を置き換えた」と知らせる (再読み込みの案内用。保存を断るのは `Repository` の照合)。 */
const CHANNEL = 'darts-league-order:replaced';

/** A season commit or withdrawal that could not be stored: nothing was changed. */
const SEASON_WRITE_FAILED = '保存に失敗したため、シーズン累計は変更していません。もう一度お試しください。';

export function AppStoreProvider({ children }: { children: ReactNode }): React.JSX.Element {
  /** 正本の写し: 保存できた値だけを入れる。画面に出すのは `data`。 */
  const [saved, showSaved] = useState<AppData>(EMPTY);
  const savedRef = useRef(saved);
  /** ref は、描画を待たずに続く保存・生成・読み直しが読む。 */
  const replaceSaved = useCallback((change: (current: AppData) => AppData): void => {
    savedRef.current = change(savedRef.current);
    showSaved(savedRef.current);
  }, []);
  const [ready, setReady] = useState(false);
  const [connection, setConnection] = useState<StorageConnection>('opening');
  const [openAttempt, setOpenAttempt] = useState(0);
  const [backendKind, setBackendKind] = useState<BackendKind | null>(null);
  /** 保存できなかった変更 (ref は、描画を待たずに続く保存が読む)。 */
  const [unsaved, showUnsaved] = useState(NOTHING_UNSAVED);
  const unsavedRef = useRef(unsaved);
  const setUnsaved = useCallback((change: (current: Unsaved) => Unsaved): void => {
    unsavedRef.current = change(unsavedRef.current);
    showUnsaved(unsavedRef.current);
  }, []);
  /** 保存の間だけ先に見せる変更 (ペア設定と設定)。 */
  const [previews, setPreviews] = useState<readonly { apply: (current: AppData) => AppData }[]>([]);
  /** 結果を待っている保存の数。 */
  const [saving, setSaving] = useState(0);
  /** 使用中のチームを変える操作の、待ち行列の最後と、結果を待っているもの。 */
  const lastSwitch = useRef<Promise<unknown>>(Promise.resolve());
  const [switches, setSwitches] = useState<readonly { from: Repository | null; label: string }[]>([]);
  /** 同じレコードの、いちばん後の保存。次の保存はこれを待つ。 */
  const lastSave = useRef(new Map<string, Promise<SaveResult>>());
  /** 保存が確定するたびに増える。読み直しの間に進んでいたら、読んだ内容は古い。 */
  const revision = useRef(0);
  const [sessionSyncs, setSessionSyncs] = useState<Record<TeamId, number>>({});
  const [dataset, setDataset] = useState(0);
  const [outdated, setOutdated] = useState(false);
  /**
   * 状態に置く: 各操作は、それを作った描画のときの Repository (= データの世代) に結び付く。データ全体を
   * 置き換えると新しいインスタンスに替わり、置き換え前から続く処理 (n01 の同期など) の書き込みは断られる。
   */
  const [repository, showRepository] = useState<Repository | null>(null);
  /** 描画を待たずに替える: 前のデータへの遅い応答を、新しいデータの画面に入れない。 */
  const repositoryRef = useRef(repository);
  const setRepository = useCallback((next: Repository): void => {
    repositoryRef.current = next;
    showRepository(next);
  }, []);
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
      replaceSaved(() => loaded);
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
  }, [load, openAttempt, replaceSaved, setRepository]);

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

  const data = useMemo<AppData>(
    () =>
      previews.reduce(
        (current, preview) => preview.apply(current),
        unsaved.settings.length > 0 ? { ...saved, settings: withSettings(saved.settings, unsaved.settings) } : saved,
      ),
    [saved, unsaved.settings, previews],
  );

  /** 保存できた変更を、正本の写しに入れる。 */
  const adopt = useCallback((change: (current: AppData) => AppData): void => {
    revision.current += 1;
    replaceSaved(change);
  }, [replaceSaved]);

  /** 保存先を読み直す。読む間にこの画面の保存が確定したら、読んだ内容は古いので、もう一度読む。 */
  const readSettled = useCallback(
    async (next: Repository, from: Repository): Promise<{ loaded: AppData; current: boolean }> => {
      for (;;) {
        const seen = revision.current;
        const loaded = await load(next);
        const current = await from.isCurrent();
        if (seen === revision.current) return { loaded, current };
      }
    },
    [load],
  );

  /** 書き込みを断られた: 理由を知らせ、画面を保存済みの最新の内容にそろえる。 */
  const handleRefusal = useCallback(
    async (from: Repository, refusal: StorageRefusal, notify = true): Promise<void> => {
      if (notify) toast.show(refusal.message, 'error');
      // この画面がすでに読み直した・置き換えた後に届いた、前のデータへの保存。
      if (repositoryRef.current !== from) return;
      if (refusal.kind === 'stale') {
        setOutdated(true);
        return;
      }
      try {
        const { loaded, current } = await readSettled(from.fork(), from);
        if (repositoryRef.current !== from) return;
        // 作業中のチームのまま読み直す: 別のタブが使用中のチームを切り替えても、この画面の未保存のオーダーを
        // 捨てない。そのチームが消えていれば切り替えず、読み直しを案内する。
        const own = activeTeamOf(savedRef.current);
        const remains = (id: TeamId | null): boolean => loaded.teams.some((team) => team.id === id);
        if (!current || (own !== null && !remains(own))) {
          setOutdated(true);
          return;
        }
        replaceSaved(() => ({ ...loaded, settings: { ...loaded.settings, activeTeamId: own ?? loaded.settings.activeTeamId } }));
      } catch {
        // 読み直せなくても、断ったこと自体は知らせてある。
      }
    },
    [readSettled, replaceSaved, toast],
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

    /** 結果を待つ間、保存中とする。 */
    const tracked = async <T,>(work: () => Promise<T>): Promise<T> => {
      setSaving((count) => count + 1);
      try {
        return await work();
      } finally {
        setSaving((count) => count - 1);
      }
    };

    /** この操作を始めたときのデータを、まだ画面に出している (復元などでデータ全体を置き換えた後に届いた応答は、画面に入れない)。 */
    const isShown = (): boolean => repository !== null && repositoryRef.current !== null && repositoryRef.current.sharesDataWith(repository);

    /**
     * 変更を 1 つ保存する (docs/UNSAVED_CHANGES.md §2, §3.1)。同じ `key` の保存は順番に行う。`preview` があれば
     * 保存の間だけ先に見せる。`follows` (ペア設定を続けて押したとき) は先の変更の上にあるので、先が成功しなければ
     * 同じ扱いにする。
     */
    const save = async (
      key: string,
      persist: (from: Repository) => Promise<() => void>,
      onFailure: () => void,
      { preview, quiet = false, follows = false, onRefusal }: { preview?: (current: AppData) => AppData; quiet?: boolean; follows?: boolean; onRefusal?: (refusal: StorageRefusal) => void } = {},
    ): Promise<SaveResult> => {
      if (!repository) return 'refused';
      setSaving((count) => count + 1);
      const shown = preview && { apply: preview };
      if (shown) setPreviews((current) => [...current, shown]);
      const previous = lastSave.current.get(key);
      const saving = (async () => {
        const before = previous && (await previous);
        let settle: (() => void) | undefined;
        let result: SaveResult;
        if (follows && before && before !== 'stored') result = before;
        else {
          try {
            settle = await persist(repository);
            result = 'stored';
          } catch (cause) {
            // 失敗の応答が届くまでにデータ全体が置き換えられていれば、未保存の変更に積まずに断る。
            const error: unknown = cause instanceof StorageRefusal ? cause : await repository.requireCurrent().then(() => cause, (stale: unknown) => stale);
            result = error instanceof StorageRefusal ? 'refused' : 'failed';
            if (error instanceof StorageRefusal) {
              onRefusal?.(error);
              await handleRefusal(repository, error, !quiet);
            } else if (!quiet) toast.show(WRITE_FAILED, 'error');
          }
        }
        // 結果と、先に見せた変更の取り下げと、保存中の終わりは、同じ描画で行う。
        if (isShown()) {
          if (result === 'failed') onFailure();
          settle?.();
        }
        if (shown) setPreviews((current) => current.filter((entry) => entry !== shown));
        setSaving((count) => count - 1);
        return result;
      })();
      lastSave.current.set(key, saving);
      const result = await saving;
      if (lastSave.current.get(key) === saving) lastSave.current.delete(key);
      return result;
    };

    const show = (current: AppData, kind: RowKind, value: AppData[RowKind][number]): AppData => ({
      ...current,
      [kind]: kind === 'pairs' && isBlankPair(value as PairSetting) ? current.pairs.filter((pair) => pair.id !== value.id) : upsert(current[kind] as { id: string }[], value),
      // 最初のチームは、保存と同時に使用中になる (`Repository.saveTeam`)。
      settings: kind === 'teams' && !current.settings.activeTeamId ? { ...current.settings, activeTeamId: value.id } : current.settings,
    });
    const showPair = (kind: RowKind, value: { id: string }) => (kind === 'pairs' ? (current: AppData) => show(current, kind, value as PairSetting) : undefined);

    /** 1 行の `from` → `next` を書き、保存できたら画面と未保存の変更に反映する処理を返す。 */
    const putRow = async (from: Repository, kind: RowKind, base: { id: string } | null, next: { id: string }, strict?: boolean) => {
      const write = (): Promise<AppData[RowKind][number]> => {
        switch (kind) {
          case 'teams': return from.saveTeam(next as Team, base as Team | null, strict);
          case 'players': return from.savePlayer(next as Player, base as Player | null, strict);
          case 'formats': return from.saveFormat(next as LeagueFormat, base as LeagueFormat | null, strict);
          case 'pairs': return from.savePair(next as PairSetting, base as PairSetting | null, strict);
          default: return from.saveOrder(next as SavedOrder, base as SavedOrder | null);
        }
      };
      const row = await write();
      const settle = (): void => {
        adopt((current) => show(current, kind, row));
        setUnsaved((current) => ({ ...current, rows: current.rows.flatMap((entry) => (keyOf(entry.kind, entry.next) === keyOf(kind, next) ? withoutSaved(entry, base, next) : [entry])) }));
      };
      return { row, settle };
    };

    /** 1 行を保存する。`base` を省くと、今の画面の値を編集前の値とみなす。 */
    const saveRow = async <K extends RowKind>(
      kind: K,
      next: AppData[K][number],
      base: AppData[K][number] | null | undefined,
      quiet?: boolean,
    ): Promise<{ result: SaveResult; row: AppData[K][number]; message: string }> => {
      const known: { id: string } | null = base === undefined ? ((data[kind] as { id: string }[]).find((row) => row.id === next.id) ?? null) : base;
      let row = next;
      let message = '';
      const result = await save(
        keyOf(kind, next),
        async (from) => {
          const written = await putRow(from, kind, known, next);
          row = written.row as AppData[K][number];
          return written.settle;
        },
        () => setUnsaved((current) => ({ ...current, rows: withFailed(current.rows, kind, known, next, savedRef.current.pairs) })),
        { preview: showPair(kind, next), quiet, follows: kind === 'pairs', onRefusal: (refusal) => (message = refusal.message) },
      );
      return { result, row, message };
    };

    /** 保存できなかった行の再試行。待つ間に変わっていることがあるので、書く直前の未保存の変更を使う。 */
    const retryRow = async ({ kind, next }: UnsavedRow): Promise<boolean> => {
      const key = keyOf(kind, next);
      const planned = (): Pick<UnsavedRow, 'base' | 'next'> | null => {
        const held = unsavedRef.current.rows.find((row) => keyOf(row.kind, row.next) === key);
        return held ? (kind === 'pairs' ? pairChange(held, savedRef.current.pairs) : held) : null;
      };
      const result = await save(
        key,
        async (from) => {
          const change = planned();
          if (!change) throw new StorageRefusal('conflict', 'この変更は、後の操作で置き換わったか取り消されているため、保存していません。');
          return (await putRow(from, kind, change.base, change.next, true)).settle;
        },
        // 失敗しても、未保存の変更はそのまま残っている。
        () => undefined,
        { preview: showPair(kind, planned()?.next ?? next) },
      );
      return result === 'stored';
    };
    const isStored = async (row: Promise<{ result: SaveResult }>): Promise<boolean> => (await row).result === 'stored';

    /** 保存できなかった設定の変更があれば、最新の設定に重ねて一緒に保存する。 */
    const changeSettings: AppStore['updateSettings'] = async (wanted) => {
      const change = typeof wanted === 'function' ? wanted : narrowed(data.settings, wanted);
      const result = await save(
        'settings',
        async (from) => {
          const changes = [...unsavedRef.current.settings, change];
          const stored = await from.updateSettings((latest) => withSettings(latest, changes));
          return () => {
            // 使用中のチームは画面ごとのもの: 別のタブの切り替えには合わせない。
            adopt((current) => ({ ...current, settings: { ...stored, activeTeamId: current.settings.activeTeamId } }));
            setUnsaved((current) => ({ ...current, settings: [] }));
          };
        },
        () => setUnsaved((current) => ({ ...current, settings: [...current.settings, change] })),
        { preview: (current) => ({ ...current, settings: withSettings(current.settings, [change]) }) },
      );
      return result === 'stored';
    };

    /** 使用中のチームを変えうる操作を、頼んだ順に、画面に反映し終えるまで 1 つずつ行う。終わるまで `label` を示す。 */
    const inTurn = async <T,>(label: string, work: () => Promise<T>): Promise<T> => {
      const waiting = { from: repository, label };
      setSwitches((current) => [...current, waiting]);
      const turn = lastSwitch.current.then(work);
      lastSwitch.current = turn.catch(() => undefined);
      try {
        return await turn;
      } finally {
        setSwitches((current) => current.filter((entry) => entry !== waiting));
      }
    };
    const labelOf = (teamId: TeamId): string => teamLabel(data.teams.find((team) => team.id === teamId)?.name ?? '');
    /** 使用中のチームが決まった: 保存できていなかった古い切り替えは、もう残さない。 */
    const activated = (): void => setUnsaved((current) => ({ ...current, switchTo: null }));

    const switchTeam = (teamId: TeamId): Promise<boolean> =>
      inTurn(`「${labelOf(teamId)}」に切り替えています…`, async () => {
        if (!isShown()) return false;
        // 二重の送信など、順番が来たときにはもう使用中のもの。
        if (activeTeamOf(savedRef.current) === teamId) {
          activated();
          return true;
        }
        const result = await save(
          'activeTeam',
          async (from) => {
            await from.updateSettings((latest) => ({ ...latest, activeTeamId: teamId }));
            await from.requireCurrent();
            return () => {
              adopt((current) => ({ ...current, settings: { ...current.settings, activeTeamId: teamId } }));
              activated();
            };
          },
          () => setUnsaved((current) => ({ ...current, switchTo: teamId })),
        );
        return result === 'stored' && isShown();
      });

    const nameOf = (id: string): string => data.players.find((player) => player.id === id)?.name ?? '削除された選手';
    // 別のタブが消したチームへの切り替えは、もうできない。
    const switchTo = saved.teams.find((team) => team.id === unsaved.switchTo);
    const unsavedChanges: UnsavedChange[] = [
      ...unsaved.rows.map((entry) => {
        const { kind, next } = entry;
        const key = keyOf(kind, next);
        const base = kind === 'pairs' ? storedPair(saved.pairs, next as PairSetting) : entry.base;
        const title = kind === 'pairs' ? `${nameOf((next as PairSetting).a)} / ${nameOf((next as PairSetting).b)}` : kind === 'orders' ? (next as SavedOrder).title : (next as Team | Player | LeagueFormat).name;
        return {
          key,
          label: `${ROW_LABELS[kind]}「${title}」の${base ? '変更' : '追加'}`,
          retry: () => retryRow(entry),
          discard: () => setUnsaved((current) => ({ ...current, rows: current.rows.filter((row) => keyOf(row.kind, row.next) !== key) })),
        };
      }),
      ...(unsaved.settings.length > 0
        ? [{ key: 'settings', label: '表示・観戦などの設定', retry: () => changeSettings({}), discard: () => setUnsaved((current) => ({ ...current, settings: [] })) }]
        : []),
      ...(switchTo ? [{ key: 'activeTeam', label: `チーム「${teamLabel(switchTo.name)}」への切り替え`, retry: () => switchTeam(switchTo.id), discard: activated, switchesTo: switchTo.id }] : []),
    ];

    /**
     * 確定してから画面に出す操作 (下記)。失敗も拒否も知らせてから投げ直すので、呼び出し側は成功を表示しない。
     * 保存先がまだなければ undefined (起動前)。
     */
    const confirmed = async <T,>(persist: (from: Repository) => Promise<T>): Promise<T> => {
      if (!repository) throw new Error('storage is not ready');
      try {
        return await tracked(() => persist(repository));
      } catch (error) {
        if (error instanceof StorageRefusal) await handleRefusal(repository, error);
        else toast.show(NOTHING_CHANGED, 'error');
        throw error;
      }
    };

    /**
     * `confirmed` のうち、使用中のチームを変えうるもの: 成功すると作業中のオーダーが切り離されるので、応答を画面に入れる
     * 直前に、データの世代をもう一度確かめる。
     */
    const confirmedSwitch = <T,>(persist: (from: Repository) => Promise<T>): Promise<T> =>
      confirmed(async (from) => {
        const result = await persist(from);
        await from.requireCurrent();
        return result;
      });

    /** 消したレコードへの未保存の変更は、もう保存できないので一緒に消す。 */
    const forget = (gone: (row: { id: string; teamId?: string | null; a?: string; b?: string }) => boolean): void =>
      setUnsaved((current) => ({ ...current, rows: current.rows.filter((entry) => !gone(entry.next)) }));

    /** 削除: 消せてから画面から外す。失敗も拒否も知らせてある。 */
    const removed = async (id: string, persist: (from: Repository) => Promise<unknown>, change: (current: AppData) => AppData): Promise<boolean> => {
      try {
        await confirmed(persist);
      } catch {
        return false;
      }
      adopt(change);
      forget((row) => row.id === id || row.a === id || row.b === id);
      return true;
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
        change = await tracked(() => persist(repository));
      } catch (error) {
        if (error instanceof StorageRefusal) {
          await handleRefusal(repository, error, false);
          return refused(error.message);
        }
        return refused(SEASON_WRITE_FAILED);
      }
      adopt((current) => ({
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
      saving: saving > 0,
      // データ全体が置き換えられたら、待っている結果はもう反映しない: 作業中の内容を見られるように、操作止めを解く。
      switching: switches.find((entry) => repository && entry.from?.sharesDataWith(repository) && !repository.isReplaced)?.label ?? null,
      settledPairs: async (teamId) => {
        await Promise.all([...lastSave.current].filter(([key]) => key.startsWith('pairs:')).map(([, pending]) => pending));
        return savedRef.current.pairs.filter((pair) => pair.teamId === teamId);
      },
      unsaved: unsavedChanges,
      dataset,
      outdated,
      backendKind,
      storageNotice: backendKind ? (STORAGE_NOTICES[backendKind] ?? null) : null,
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
        const { loaded } = await readSettled(next, next);
        adoptDeviceTicket();
        setRepository(next);
        replaceSaved(() => loaded);
        setUnsaved(() => NOTHING_UNSAVED);
        setOutdated(false);
        setSessionSyncs({});
        setDataset((current) => current + 1);
      },

      checkReplaceable: () => confirmed((from) => from.checkReplaceable()),

      setActiveTeam: switchTeam,

      saveTeam: (team, base) => isStored(saveRow('teams', team, base)),

      /**
       * Deletes a team and everything scoped to it. The screen changes only once the removal is
       * stored: a deletion that looks done and then comes back is the one thing it must never do.
       *
       * The new active team is saved in the same step. Previously only the in-memory copy
       * moved, leaving stored settings pointing at a team that no longer existed.
       */
      deleteTeam: (teamId) =>
        inTurn(`「${labelOf(teamId)}」を削除しています…`, async () => {
          const seen = new Set([...data.players, ...data.orders].filter((row) => row.teamId === teamId).map((row) => row.id));
          await confirmedSwitch((from) => from.deleteTeam(teamId, seen));
          if (!isShown()) return;
          forget((row) => row.id === teamId || row.teamId === teamId);
          setUnsaved((current) => ({ ...current, switchTo: current.switchTo === teamId ? null : current.switchTo }));
          adopt((current) => {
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
        }),

      savePlayer: (player, base) => isStored(saveRow('players', player, base)),

      deletePlayer: (playerId) =>
        removed(
          playerId,
          (from) => from.deletePlayer(playerId),
          (current) => ({
            ...current,
            players: current.players.filter((player) => player.id !== playerId),
            // Pair settings that reference the removed player are meaningless.
            pairs: current.pairs.filter((pair) => pair.a !== playerId && pair.b !== playerId),
          }),
        ),

      saveFormat: (format, base) => isStored(saveRow('formats', format, base)),

      deleteFormat: (formatId) =>
        removed(
          formatId,
          (from) => from.deleteFormat(formatId),
          (current) => ({ ...current, formats: current.formats.filter((format) => format.id !== formatId) }),
        ),

      savePair: (pair) => isStored(saveRow('pairs', pair, undefined)),

      saveOrder: async (order, base) => {
        // 理由は呼び出し側が示す。
        const { result, row, message } = await saveRow('orders', order, base, true);
        return result === 'stored' ? { status: 'stored', order: row } : { status: result, message: result === 'failed' ? WRITE_FAILED : message };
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
          if ((await tracked(async () => repository?.deleteOrder(orderId, order))) === 'blocked') {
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
        adopt((current) => ({ ...current, orders: current.orders.filter((entry) => entry.id !== orderId) }));
        forget((row) => row.id === orderId);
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
       * The operations below replace or create the whole database, and the captain explicitly
       * confirmed each. Updating the screen first would make them *look* finished while the
       * write is still in flight, and reopening the app inside that window undoes them.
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
        setRepository(next);
        // A replace clears every store, the n01 cache included (it is re-fetchable).
        adopt(() => ({ ...incoming, n01Cache: [] }));
        setSessionSyncs({});
        setUnsaved(() => NOTHING_UNSAVED);
        setOutdated(false);
        setDataset((current) => current + 1);
      },

      loadSample: async () => {
        const sample = buildSeed();
        const next = await confirmed(async (from) => {
          const replaced = from.fork();
          return { replaced, loaded: { ...sample, ...(await replaced.replaceAll(sample, { onlyIfEmpty: true })) } };
        });
        setRepository(next.replaced);
        adopt(() => ({ ...next.loaded, n01Cache: [] }));
      },

      createTeamSetup: (team, players, format) =>
        inTurn(`「${teamLabel(team.name)}」を作成しています…`, async () => {
          await confirmedSwitch((from) => from.saveTeamSetup({ team, players, format }));
          if (!isShown()) return;
          adopt((current) => ({
            ...current,
            teams: upsert(current.teams, team),
            players: players.reduce((acc, player) => upsert(acc, player), current.players),
            formats: upsert(current.formats, format),
            settings: { ...current.settings, activeTeamId: team.id },
          }));
          activated();
        }),

      applyN01Sync: (change, options = {}) => {
        const apply = async (): Promise<void> => {
          const stored = await (options.activate ? confirmedSwitch : confirmed)((from) => from.applyN01Sync({ ...change, activate: options.activate }));
          if (!isShown()) return;
          const { team, players } = stored ?? change;
          adopt((current) => ({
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
          if (options.activate) activated();
          const fetchedAt = change.cache.find((record) => record.kind === 'sync')?.fetchedAt;
          if (fetchedAt !== undefined) setSessionSyncs((current) => ({ ...current, [change.team.id]: fetchedAt }));
        };
        return options.activate ? inTurn(`「${teamLabel(change.team.name)}」を作成しています…`, apply) : apply();
      },

      n01SessionSyncAt: (teamId) => sessionSyncs[teamId] ?? null,

      n01CacheFor: (teamId) => data.n01Cache.filter((record) => record.teamId === teamId),

      snapshot,

      storedSnapshot: async () => {
        if (!repository) throw new Error('storage is not ready');
        return repository.readSnapshot();
      },

      exportSnapshot: async () => {
        if (!repository) throw new Error('storage is not ready');
        try {
          return { snapshot: await repository.readSnapshot(), replaced: false };
        } catch (error) {
          if (!(error instanceof StorageRefusal)) throw error;
          // 別のインスタンスで読む: この画面の世代は古いままなので、保存は断られ続ける。
          return { snapshot: await repository.fork().loadAll(), replaced: true };
        }
      },
    };
  }, [data, saved, unsaved, saving, switches, setRepository, ready, connection, dataset, outdated, backendKind, repository, readSettled, replaceSaved, adopt, setUnsaved, sessionSyncs, handleRefusal, toast]);

  return <AppStoreContext.Provider value={store}>{children}</AppStoreContext.Provider>;
}

const ROW_LABELS: Record<RowKind, string> = { teams: 'チーム', players: 'メンバー', formats: 'フォーマット', pairs: 'ペア設定', orders: 'オーダー' };

/** 行がないペア設定と同じ値 (「普通・0 回」)。 */
const blankPair = (pair: PairSetting): PairSetting => ({ ...pair, affinity: 'NEUTRAL', pastTogetherCount: 0 });

/** 同じ 2 人の、保存済みの行。 */
const storedPair = (pairs: readonly PairSetting[], pair: PairSetting): PairSetting | null =>
  pairs.filter((row) => row.teamId === pair.teamId && pairKey(row.a, row.b) === pairKey(pair.a, pair.b)).at(-1) ?? null;

/** 失敗した変更 `from` → `next` を加える。同じレコードなら 1 件にまとめ、変えた項目だけを新しい値にする。 */
function withFailed(rows: readonly UnsavedRow[], kind: RowKind, from: { id: string } | null, next: { id: string }, pairs: readonly PairSetting[]): UnsavedRow[] {
  const at = rows.findIndex((row) => keyOf(row.kind, row.next) === keyOf(kind, next));
  const held = rows[at];
  const put = (row: UnsavedRow | null): UnsavedRow[] => (at < 0 ? [...rows, ...(row ? [row] : [])] : rows.flatMap((entry, index) => (index !== at ? [entry] : row ? [row] : [])));
  const before = kind === 'pairs' ? (from ?? blankPair(next as PairSetting)) : from;
  // オーダーは項目ごとに合わせず、まるごと新しい内容にする。新しいレコードも同じ。
  if (kind === 'orders' || !before) return put({ kind, base: held ? held.base : before, next });
  if (held && !held.base) return put({ ...held, next: rebase(before, next, held.next) });
  const [seen, to, stored] = [before, next, kind === 'pairs' ? (storedPair(pairs, next as PairSetting) ?? blankPair(next as PairSetting)) : before] as unknown as Fields[];
  const [base, value] = [{ ...(held?.base ?? next) }, { ...(held?.next ?? next) }] as unknown as Fields[];
  for (const key of rowChanges(kind, before, next)) {
    // 続けて押したペア設定: 画面で見ていたのは、先に見せていた (同じく保存できなかった) 値。元の値は、その前のもの。
    const previewed = held !== undefined && !sameValue(seen[key], stored[key]) && sameValue(seen[key], value[key]);
    if (!previewed) base[key] = seen[key];
    value[key] = to[key];
  }
  return put(rowChanges(kind, base, value).length > 0 ? { kind, base: base as unknown as { id: string }, next: value as unknown as { id: string } } : null);
}

/** `from` → `next` を保存できた後に、まだ保存できていない残り。同じ項目は、後の操作のほうが正しい。 */
function withoutSaved(held: UnsavedRow, from: { id: string } | null, next: { id: string }): UnsavedRow[] {
  const before = held.kind === 'pairs' ? (from ?? blankPair(next as PairSetting)) : from;
  if (!before || !held.base || held.kind === 'orders') return [];
  const kept = Object.fromEntries(rowChanges(held.kind, before, next).map((key) => [key, (next as unknown as Fields)[key]]));
  const rest = { ...held, base: { ...held.base, ...kept }, next: { ...held.next, ...kept } };
  return rowChanges(held.kind, rest.base, rest.next).length > 0 ? [rest] : [];
}

/** 変えた項目。ペア設定の行の ID は、内容ではない。 */
const rowChanges = (kind: RowKind, from: object, to: object): string[] => changedKeys(from, to).filter((key) => kind !== 'pairs' || key !== 'id');

/** 保存できなかったペア設定を、いま保存されている行 (なければ新しい行) への変更にする。 */
function pairChange(held: UnsavedRow, pairs: readonly PairSetting[]): Pick<UnsavedRow, 'base' | 'next'> {
  const [from, to] = [held.base, held.next] as unknown as Fields[];
  const keys = rowChanges('pairs', from, to);
  const pick = (values: Fields): Fields => Object.fromEntries(keys.map((key) => [key, values[key]]));
  const row = storedPair(pairs, held.next as PairSetting);
  const blank = blankPair(held.next as PairSetting);
  // 行がなくても、元の値が「普通・0 回」のままなら新しく作れる。違えば、消えた行への変更として断られる。
  const isNew = !row && sameValue(pick(from), pick(blank as unknown as Fields));
  return { base: isNew ? null : { ...(row ?? blank), ...pick(from) }, next: { ...(row ?? blank), ...pick(to) } };
}

/** 同じものへの変更か。ペアは、行の ID ではなく 2 人の組で見る (保存できなかった新しい行は、次の操作で別の ID になる)。 */
const keyOf = (kind: RowKind, row: { id: string }): string => `${kind}:${kind === 'pairs' ? pairKey((row as PairSetting).a, (row as PairSetting).b) : row.id}`;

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
