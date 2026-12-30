import { parseRuleAnswers } from '../domain/orders/ruleResolution';
import { parseViewerSettings } from '../features/matches/watchSettings';
import { DEFAULT_N01_SETTINGS, asPresetKey } from '../domain/types';
import type {
  AppSettings,
  LeagueFormat,
  PairSetting,
  Player,
  SavedOrder,
  SeasonCommit,
  Team,
} from '../domain/types';
import { DEFAULT_OPTIMIZER_SETTINGS, DEFAULT_WEIGHTS } from '../domain/orders/presets';
import { distinctPairs, isBlankPair, pairKey } from '../domain/games/pairKey';
import { latestVersion } from '../domain/orders/lifecycle';
import { planSeasonCommit, planSeasonWithdrawal, type SeasonApplication } from '../domain/orders/seasonLedger';
import type { N01CacheRecord } from '../domain/n01/types';
import { clashes, mergeDefined, rebase, sameValue } from '../utils/merge';
import { createId } from '../utils/id';
import { normaliseFormat, normalisePlayer, normaliseSavedOrder } from '../domain/normalise';
import {
  STORE_NAMES,
  StorageRefusal,
  applyBatch,
  openBackend,
  type BackendKind,
  type Identified,
  type StorageBackend,
  type StorageTransaction,
  type StoreName,
  type TransactOptions,
} from './db';

/**
 * Typed repository over the storage backend.
 *
 * Everything is scoped by team (spec §24): players, pairs, saved orders and
 * team-specific formats are kept apart, so switching team never mixes data.
 *
 * ## 複数のタブ
 *
 * 書き込みはどれも、最新の保存内容を読むことから確定までを 1 つのトランザクションで行う。画面が渡すのは
 * 「画面が見ていた値 (`base`)」と「変えた後の値」で、差分だけを最新のレコードに当てる。両立しない変更は
 * `StorageRefusal` で断り、何も書かない。
 *
 * データ全体の置き換え (復元・全データ削除) は世代 (`epoch`) を新しくする。置き換え前に読んだ画面からの
 * 書き込みは、同じトランザクションの中の照合で断られる。
 */

const SETTINGS_ID = 'app';

interface SettingsRecord extends AppSettings {
  id: typeof SETTINGS_ID;
}

/** settings ストアの、設定とは別の行。旧版のアプリが全置換すると消えるので、それも世代の変化として分かる。 */
const EPOCH_ID = 'epoch';

interface EpochRecord {
  id: typeof EPOCH_ID;
  value: string;
}

/** An n01 sync as planned from what the screen saw (`base`). */
export interface N01SyncChange {
  team: Team;
  players: readonly Player[];
  format: LeagueFormat | null;
  cache: readonly N01CacheRecord[];
  removeCache?: readonly string[];
  /** 計画したときに画面が見ていたもの。新しいチームなら null。 */
  base: { team: Team; players: readonly Player[]; syncedAt: number | null } | null;
  activate?: boolean;
}

export interface SeasonChange extends SeasonApplication {
  order: SavedOrder | null;
}

const conflict = (message: string): StorageRefusal => new StorageRefusal('conflict', message);
/** 削除は、ほかのタブを締め出せる保存先でだけ行う: 同時の書き込みで、消したと知らせたものが戻らないように。 */
const DELETION: TransactOptions = { exclusive: true };
const CHANGED_SINCE = '同じ項目が、その後に別の値で保存されています。最新の内容を表示したので、必要なら編集し直してください。';
const STALE_MESSAGE =
  '別の操作またはタブで、データ全体が置き換えられました (復元・削除など)。この画面の内容は保存していません。再読み込みしてください。';

function readSettings(stored: SettingsRecord | undefined): AppSettings {
  if (!stored) return DEFAULT_SETTINGS;
  return {
    activeTeamId: stored.activeTeamId ?? null,
    // Merge rather than replace so a stored settings object written by an older
    // build still gains any newly introduced optimizer option. `mergeDefined`
    // skips undefined values, which a plain spread would copy over the default.
    optimizer: mergeDefined(DEFAULT_OPTIMIZER_SETTINGS, stored.optimizer),
    lastPreset: asPresetKey(stored.lastPreset),
    customWeights: mergeDefined(DEFAULT_WEIGHTS, stored.customWeights),
    n01: mergeDefined(DEFAULT_N01_SETTINGS, stored.n01),
    ...(stored.ruleAnswers ? { ruleAnswers: parseRuleAnswers(stored.ruleAnswers) } : {}),
    ...parseViewerSettings(stored as unknown as Record<string, unknown>),
  };
}

export const DEFAULT_SETTINGS: AppSettings = {
  activeTeamId: null,
  optimizer: DEFAULT_OPTIMIZER_SETTINGS,
  lastPreset: 'BALANCED',
  customWeights: DEFAULT_WEIGHTS,
  n01: DEFAULT_N01_SETTINGS,
};

export interface Snapshot {
  teams: Team[];
  players: Player[];
  formats: LeagueFormat[];
  pairs: PairSetting[];
  orders: SavedOrder[];
  /** Season-commit ledger: what each order has already contributed to season totals. */
  seasonCommits: SeasonCommit[];
  settings: AppSettings;
}

export class Repository {
  /** 読んだデータの世代。まだ読んでいなければ undefined (照合しない)。 */
  private epoch: string | null | undefined;
  /** 置き換えられたと分かった世代。世代は戻らないので、一度分かれば確定。 */
  private replacedEpoch: string | null | undefined;

  constructor(private readonly backend: StorageBackend) {}

  static async open(): Promise<Repository> {
    return new Repository(await openBackend());
  }

  get backendKind(): BackendKind {
    return this.backend.kind;
  }

  /**
   * 同じ保存先を使う、別の世代を持てるインスタンス。置き換えた後の画面はこちらを使い、置き換え前から
   * 続く処理は元のインスタンス (古い世代) のまま断られる。
   */
  fork(): Repository {
    const next = new Repository(this.backend);
    next.epoch = this.epoch;
    return next;
  }

  /** 同じ世代のデータを読んだインスタンスか (読み直しただけなら同じ、データ全体を置き換えたら別)。 */
  sharesDataWith(other: Repository): boolean {
    return this.epoch === other.epoch;
  }

  /** 新しい版のタブに保存先を譲る。以後、このページからは読み書きできない。 */
  close(): void {
    this.backend.close();
  }

  /** 保存先のデータが、このインスタンスが読んだ世代のままか。 */
  async isCurrent(): Promise<boolean> {
    const epoch = this.epoch;
    if (epoch === undefined) return true;
    if ((await this.backend.get<EpochRecord>('settings', EPOCH_ID))?.value !== (epoch ?? undefined)) this.replacedEpoch = epoch;
    return !this.isReplaced;
  }

  /** データ全体が置き換えられたと、もう分かっているか (保存先は読まない)。 */
  get isReplaced(): boolean {
    return this.epoch !== undefined && this.epoch === this.replacedEpoch;
  }

  /**
   * 書き込みの応答を画面に入れる直前の照合: 書けた後、応答が届くまでにデータ全体が置き換えられていれば断る。
   * 読めないだけなら、書き込みのときの照合と、すでに分かっていることに従う。
   */
  async requireCurrent(): Promise<void> {
    await this.isCurrent().catch(() => undefined);
    if (this.isReplaced) throw new StorageRefusal('stale', STALE_MESSAGE);
  }

  /** 世代のないデータ (旧版のアプリが書いたもの) に世代を付ける。以後の旧版による全置換も分かるようになる。 */
  async claimEpoch(): Promise<void> {
    await this.backend.transact(['settings'], async (tx) => {
      if (!(await tx.get('settings', EPOCH_ID))) tx.put('settings', { id: EPOCH_ID, value: createId('epoch') } as EpochRecord);
    });
  }

  /**
   * 世代の照合と `run` の読み書きを、1 つのトランザクションで行う。世代が違えば、`run` の書き込みごと取り消す。
   * 照合を待たずに `run` を始め、`run` も読み取りをまとめて送る: 確定までが短いほど、保存を押してすぐに
   * ページを閉じても残る。
   */
  private mutate<T>(stores: readonly StoreName[], run: (tx: StorageTransaction) => Promise<T>, options?: TransactOptions): Promise<T> {
    return this.backend.transact(
      ['settings', ...stores],
      async (tx) => {
        const stored = this.epoch === undefined ? undefined : tx.get<EpochRecord>('settings', EPOCH_ID);
        const result = run(tx);
        // 世代が違うときは、`run` の失敗ではなく、置き換えられたことを理由にする。
        result.catch(() => undefined);
        if (stored && ((await stored)?.value ?? null) !== this.epoch) {
          this.replacedEpoch = this.epoch;
          throw new StorageRefusal('stale', STALE_MESSAGE);
        }
        return result;
      },
      options,
    );
  }

  /** Loads everything in one go — the dataset is small and the app works offline. */
  async loadAll(): Promise<Snapshot> {
    const { epoch, snapshot } = await this.backend.read(STORE_NAMES, (tx) => this.snapshotIn(tx));
    this.epoch = epoch;
    return snapshot;
  }

  /**
   * 保存先の今の内容 (書き出し・置き換え前の確認用)。画面の世代は変えない。この画面が読んだ後に
   * データ全体が置き換えられていれば断る。
   */
  async readSnapshot(): Promise<Snapshot> {
    const { epoch, snapshot } = await this.backend.read(STORE_NAMES, (tx) => this.snapshotIn(tx));
    if (this.epoch !== undefined && this.epoch !== epoch) throw new StorageRefusal('stale', STALE_MESSAGE);
    return snapshot;
  }

  private async snapshotIn(tx: Pick<StorageTransaction, 'getAll'>): Promise<{ epoch: string | null; snapshot: Snapshot }> {
    const [teams, players, formats, pairs, orders, seasonCommits, settingsRows] = await Promise.all([
      tx.getAll<Team>('teams'),
      tx.getAll<Player>('players'),
      tx.getAll<LeagueFormat>('formats'),
      tx.getAll<PairSetting>('pairs'),
      tx.getAll<SavedOrder>('orders'),
      tx.getAll<SeasonCommit>('seasonCommits'),
      tx.getAll<SettingsRecord | EpochRecord>('settings'),
    ]);
    const epoch = settingsRows.find((row): row is EpochRecord => row.id === EPOCH_ID)?.value ?? null;
    const settings = readSettings(settingsRows.find((row): row is SettingsRecord => row.id === SETTINGS_ID));

    // Records written by older builds are upgraded on read (PPR → Unknown, discipline →
    // UNSPECIFIED, …). Nothing is written back: the stored data stays exactly as it was.
    const snapshot: Snapshot = {
      teams: teams.sort((a, b) => a.createdAt - b.createdAt),
      players: players.map(normalisePlayer),
      formats: formats.map(normaliseFormat),
      pairs: distinctPairs(pairs),
      // Orders written by a build without versioning are read back as drafts.
      orders: orders.map(normaliseSavedOrder).sort((a, b) => b.createdAt - a.createdAt),
      seasonCommits,
      settings,
    };
    return { epoch, snapshot };
  }

  /**
   * 1 件を保存する。`base` (画面が見ていた値) があれば、変えた項目だけを最新のレコードに当てる。
   * 別のタブで消されたレコードは復活させない。`base` が null なら新しいレコード、undefined なら照合しない。
   * `strict` (保存できなかった変更の再試行): 変えた項目が、その間に別の値になっていれば断る。
   */
  private async merged<T extends Identified>(
    tx: StorageTransaction,
    store: StoreName,
    next: T,
    base: T | null | undefined,
    normalise: (row: T) => T = (row) => row,
    strict = false,
  ): Promise<T> {
    if (!base && !strict) return next;
    const current = await tx.get<T>(store, next.id);
    if (!base) {
      if (current && !sameValue(current, next)) throw conflict(CHANGED_SINCE);
      return next;
    }
    if (!current) throw conflict('別のタブで削除されているため、保存していません。');
    if (strict && clashes(base, next, normalise(current))) {
      throw conflict(CHANGED_SINCE);
    }
    return rebase(base, next, normalise(current));
  }

  /** 画面の変更をチームのレコードに保存する前の確認: 消えたチームに中身だけを残さない。 */
  private async requireTeam(tx: StorageTransaction, teamId: string | null): Promise<void> {
    if (teamId && !(await tx.get('teams', teamId))) throw conflict('このチームは別のタブで削除されているため、保存していません。');
  }

  private async put<T extends Identified & { teamId: string | null }>(store: StoreName, next: T, base: T | null | undefined, strict?: boolean): Promise<T> {
    return this.mutate(['teams', store], async (tx) => {
      const [merged] = await Promise.all([this.merged(tx, store, next, base, undefined, strict), base !== undefined && this.requireTeam(tx, next.teamId)]);
      tx.put(store, merged);
      return merged;
    });
  }

  /** チームを保存する。使用中のチームがなければ、これを使用中にする。 */
  saveTeam(team: Team, base?: Team | null, strict?: boolean): Promise<Team> {
    return this.mutate(['teams'], async (tx) => {
      const [merged] = await Promise.all([
        this.merged(tx, 'teams', team, base, undefined, strict),
        base !== undefined && this.settingsIn(tx, (latest) => (latest.activeTeamId ? latest : { ...latest, activeTeamId: team.id })),
      ]);
      tx.put('teams', merged);
      return merged;
    });
  }

  /**
   * チームと、そのチームに属するものをすべて消し、使用中のチームを選び直す。対象は同じトランザクションの中で
   * 選ぶので、別のタブが加えたものだけが残ることはない。`seen` (画面が見ていた選手とオーダーの ID) が
   * あれば、画面にないものが増えていたときは消さずに断る。
   */
  async deleteTeam(teamId: string, seen?: ReadonlySet<string>): Promise<AppSettings> {
    const scoped = ['players', 'formats', 'pairs', 'orders', 'seasonCommits', 'n01Cache'] as const;
    return this.mutate(['teams', ...scoped], async (tx) => {
      const remaining = (await tx.getAll<Team>('teams')).filter((team) => team.id !== teamId).sort((a, b) => a.createdAt - b.createdAt);
      for (const store of scoped) {
        const rows = (await tx.getAll<Identified & { teamId?: string | null }>(store)).filter((row) => row.teamId === teamId);
        if (seen && (store === 'players' || store === 'orders') && rows.some((row) => !seen.has(row.id))) {
          throw conflict('別のタブで、このチームに選手またはオーダーが追加されています。最新の内容を表示したので、確認してからもう一度削除してください。');
        }
        for (const row of rows) tx.remove(store, row.id);
      }
      tx.remove('teams', teamId);
      return this.settingsIn(tx, (latest) => (latest.activeTeamId === teamId ? { ...latest, activeTeamId: remaining[0]?.id ?? null } : latest));
    }, DELETION);
  }

  /** 新しいチームを、メンバー・フォーマットと一緒に作って有効にする (1 回のまとめ書き)。 */
  saveTeamSetup(change: { team: Team; players: readonly Player[]; format: LeagueFormat }): Promise<AppSettings> {
    return this.mutate(['teams', 'players', 'formats'], async (tx) => {
      applyBatch(tx, [
        { store: 'teams', put: [change.team] },
        { store: 'players', put: change.players },
        { store: 'formats', put: [change.format] },
      ]);
      return this.settingsIn(tx, (latest) => ({ ...latest, activeTeamId: change.team.id }));
    });
  }

  /** Cached n01 data for every team (offline use, "last synced"). */
  loadN01Cache(): Promise<N01CacheRecord[]> {
    return this.backend.getAll<N01CacheRecord>('n01Cache');
  }

  /**
   * Stores the result of an n01 sync in one batch: the team (with its binding), the
   * changed players, the managed format and the cache records. On IndexedDB this is a
   * single transaction, so a sync is never half-applied.
   *
   * 同期が変えた項目だけを最新のレコードに当てる: 同期の間に反映された累計や、別のタブの編集は残る。
   */
  applyN01Sync(change: N01SyncChange): Promise<{ team: Team; players: Player[]; settings: AppSettings }> {
    return this.mutate(['teams', 'players', 'formats', 'n01Cache'], async (tx) => {
      const { base } = change;
      const known = new Map((base?.players ?? []).map((player) => [player.id, player]));
      if (base) {
        const current = await tx.get<Team>('teams', change.team.id);
        const syncedAt = current?.n01?.lastSuccessfulSyncAt ?? null;
        // 後から計画した同期の結果を、遅れて終わった古い計画で戻さない。先の同期が加えた選手を、別の ID で
        // もう一度加えない。
        // 取得済みの結果を後から計画し直すこともあるので、取得した時刻どうしも比べる。
        const read = change.cache.find((record) => record.kind === 'sync');
        const held = read && (await tx.get<N01CacheRecord>('n01Cache', read.id));
        const older = (syncedAt !== null && syncedAt > (change.team.n01?.lastSuccessfulSyncAt ?? 0)) || (read !== undefined && held?.kind === 'sync' && held.fetchedAt > read.fetchedAt);
        if (older || (current && syncedAt !== base.syncedAt && change.players.some((player) => !known.has(player.id)))) {
          throw conflict('別のタブで n01 との同期が先に終わりました。最新の内容を表示したので、もう一度同期してください。');
        }
      }
      const team = await this.merged(tx, 'teams', change.team, base?.team ?? null);
      const players: Player[] = [];
      for (const player of change.players) {
        players.push(await this.merged(tx, 'players', player, known.get(player.id) ?? null, normalisePlayer));
      }
      applyBatch(tx, [
        { store: 'teams', put: [team] },
        { store: 'players', put: players },
        { store: 'formats', put: change.format ? [change.format] : [] },
        { store: 'n01Cache', put: change.cache, remove: change.removeCache ?? [] },
      ]);
      const settings = await this.settingsIn(tx, (latest) => (change.activate ? { ...latest, activeTeamId: team.id } : latest));
      return { team, players, settings };
    });
  }

  /**
   * 選手を保存する (`merged`)。シーズン累計は、画面が見ていた値から変えたときだけ書く。保存済みの累計も
   * 別に変わっていれば、どちらが正しいかは決められないので断る。
   */
  savePlayer(player: Player, base?: Player | null, strict?: boolean): Promise<Player> {
    return this.mutate(['teams', 'players'], async (tx) => {
      const [merged, current] = await Promise.all([
        this.merged(tx, 'players', player, base, normalisePlayer, strict),
        tx.get<Player>('players', player.id),
        base !== undefined && this.requireTeam(tx, player.teamId),
      ]);
      if (base) {
        for (const key of ['seasonAppearances', 'seasonAppearancesByKind'] as const) {
          if (current && !sameValue(base[key], player[key]) && !sameValue(base[key], current[key]) && !sameValue(player[key], current[key])) {
            throw conflict(
              `${player.name} のシーズン累計は、編集中に変わっています (現在 ${current.seasonAppearances} 回)。保存していません。最新の値を確認して、もう一度編集してください。`,
            );
          }
        }
      }
      tx.put('players', merged);
      return merged;
    });
  }

  savePlayers(players: readonly Player[]): Promise<void> {
    return this.mutate(['players'], async (tx) => applyBatch(tx, [{ store: 'players', put: players }]));
  }

  /** 選手と、その選手を含むペア設定を消す (1 回のまとめ書き)。 */
  deletePlayer(playerId: string): Promise<void> {
    return this.mutate(['players', 'pairs'], async (tx) => {
      const pairs = (await tx.getAll<PairSetting>('pairs')).filter((pair) => pair.a === playerId || pair.b === playerId);
      applyBatch(tx, [
        { store: 'players', remove: [playerId] },
        { store: 'pairs', remove: pairs.map((pair) => pair.id) },
      ]);
    }, DELETION);
  }

  saveFormat(format: LeagueFormat, base?: LeagueFormat | null, strict?: boolean): Promise<LeagueFormat> {
    return this.put('formats', format, base, strict);
  }

  deleteFormat(formatId: string): Promise<void> {
    return this.mutate(['formats'], async (tx) => tx.remove('formats', formatId), DELETION);
  }

  /** 同じ 2 人の、`pair` 以外の行。 */
  private async otherRowsOf(tx: StorageTransaction, pair: PairSetting): Promise<PairSetting[]> {
    const key = pairKey(pair.a, pair.b);
    return (await tx.getAll<PairSetting>('pairs')).filter((row) => row.id !== pair.id && row.teamId === pair.teamId && pairKey(row.a, row.b) === key);
  }

  /**
   * ペア設定を保存する。同じ 2 人の設定は 1 件だけにする: 新しい行を作る前に別のタブが作っていれば断り、
   * 既存の行を変えるときは、以前の版で重なった行を片付ける。相性 (禁止を含む) を別のタブも変えていれば断る。
   * 何も設定していない状態に戻す編集なら、最新の行に合わせた後も何も残らないときだけ行を消す。
   */
  savePair(pair: PairSetting, base?: PairSetting | null, strict?: boolean): Promise<PairSetting> {
    return this.mutate(['teams', 'players', 'pairs'], async (tx) => {
      const [others, merged, current, a, b] = await Promise.all([
        this.otherRowsOf(tx, pair),
        this.merged(tx, 'pairs', pair, base, undefined, strict),
        tx.get<PairSetting>('pairs', pair.id),
        tx.get<Player>('players', pair.a),
        tx.get<Player>('players', pair.b),
        base !== undefined && this.requireTeam(tx, pair.teamId),
      ]);
      if (base !== undefined && [a, b].some((member) => member?.teamId !== pair.teamId)) throw conflict('このペアの選手は別のタブで削除されているため、保存していません。');
      if (base === null && others.length > 0) throw conflict('この 2 人のペア設定は、別のタブで先に作られています。最新の内容を表示したので、確認してからもう一度設定してください。');
      if (base && current && ![base.affinity, pair.affinity].includes(current.affinity) && base.affinity !== pair.affinity) {
        throw conflict('この 2 人の相性は、別のタブで変更されています。最新の内容を表示したので、確認してからもう一度設定してください。');
      }
      const cleared = isBlankPair(pair) && isBlankPair(merged);
      applyBatch(tx, [{ store: 'pairs', remove: [...others.map((row) => row.id), ...(cleared ? [pair.id] : [])], put: cleared ? [] : [merged] }]);
      return merged;
    }, isBlankPair(pair) ? DELETION : undefined);
  }

  /** 画面が見ていたオーダー (`base`) が、保存済みのものと同じ版・同じ保存回か。 */
  private requireSameOrder(base: SavedOrder, current: SavedOrder): void {
    const keyOf = (order: SavedOrder): unknown => [order.updatedAt, order.versions.map((version) => [version.version, version.fingerprint])];
    if (!sameValue(keyOf(base), keyOf(normaliseSavedOrder(current)))) {
      throw conflict('このオーダーは、別のタブで保存または確定されています。上書きしていません。');
    }
  }

  /**
   * オーダーを保存する。`base` があれば、保存済みのオーダーがそれと同じときだけ上書きする (古い画面で
   * 新しい版を消さない)。`seasonApplied` は画面の値ではなく台帳に合わせる。
   */
  saveOrder(order: SavedOrder, base?: SavedOrder | null): Promise<SavedOrder> {
    return this.mutate(['teams', 'orders', 'seasonCommits'], async (tx) => {
      const [current, commit] = await Promise.all([
        tx.get<SavedOrder>('orders', order.id),
        tx.get('seasonCommits', order.id),
        base !== undefined && this.requireTeam(tx, order.teamId),
      ]);
      if (base) {
        if (!current) throw conflict('このオーダーは、別のタブで削除されています。');
        this.requireSameOrder(base, current);
      } else if (base === null && current) this.requireSameOrder(order, current);
      const stored = { ...order, seasonApplied: commit !== undefined };
      tx.put('orders', stored);
      return stored;
    });
  }

  /**
   * Deletes a saved order — unless its season contribution is still counted.
   *
   * Removing the order while a ledger entry exists would strand the appearances it
   * added to the players' season totals: the amounts would stay in the totals with no
   * record of where they came from and no way left to withdraw them. The ledger entry
   * is therefore treated as a lock, and the refusal is enforced here rather than only
   * in the UI, so no caller can corrupt the totals by skipping the check.
   *
   * Withdrawing the contribution is a separate, explicit user action (`withdrawSeason`);
   * deleting must never roll season totals back on its own.
   *
   * 台帳の確認と削除は同じトランザクションで行う: その間に別のタブが反映することはない。
   */
  deleteOrder(orderId: string, base?: SavedOrder): Promise<'deleted' | 'blocked'> {
    return this.mutate(['orders', 'seasonCommits'], async (tx) => {
      if (await tx.get('seasonCommits', orderId)) return 'blocked';
      const current = await tx.get<SavedOrder>('orders', orderId);
      if (base && current) this.requireSameOrder(base, current);
      tx.remove('orders', orderId);
      return 'deleted';
    }, DELETION);
  }

  /**
   * 確定版の出場をシーズン累計に反映する。画面から受け取るのは「どのオーダーの、どの版か」だけで、
   * 計算は**保存済みの**オーダー・台帳・選手から行い、累計・台帳・反映済みの印を 1 つのトランザクションで
   * 確定する。画面が見ていた版が保存済みの最新版でなければ断る。
   */
  commitSeason(orderId: string, seen: { version: number; fingerprint: string }, now: number): Promise<SeasonChange> {
    return this.mutate(
      ['teams', 'players', 'orders', 'seasonCommits'],
      async (tx) => {
        const raw = await tx.get<SavedOrder>('orders', orderId);
        if (!raw) throw conflict('このオーダーは保存されていないため、シーズン累計へ反映していません。');
        const order = normaliseSavedOrder(raw);
        await this.requireTeam(tx, order.teamId);
        if (order.input.teamId !== order.teamId) throw conflict('保存済みのオーダーのチーム情報が一致しないため、シーズン累計へ反映していません。');
        const version = latestVersion(order.versions);
        if (!version || version.version !== seen.version || version.fingerprint !== seen.fingerprint) {
          throw conflict('保存済みの確定版が、この画面の版と異なるため、シーズン累計へ反映していません。履歴から開き直して確認してください。');
        }
        const existing = (await tx.get<SeasonCommit>('seasonCommits', orderId)) ?? null;
        const players = (await tx.getAll<Player>('players')).map(normalisePlayer);
        const plan = planSeasonCommit(orderId, order.teamId, version, existing, players, now);
        if (plan.updatedPlayers.some((player) => player.teamId !== order.teamId)) {
          throw conflict('このオーダーには別のチームの選手が含まれるため、シーズン累計へ反映していません。');
        }
        const applied: SavedOrder = { ...order, seasonApplied: true };
        applyBatch(tx, [
          { store: 'players', put: plan.updatedPlayers },
          { store: 'orders', put: order.seasonApplied ? [] : [applied] },
          { store: 'seasonCommits', put: plan.noop ? [] : [plan.commit!] },
        ]);
        return { ...plan, commit: plan.noop ? existing : plan.commit, order: applied };
      },
      { exclusive: true },
    );
  }

  /**
   * オーダーの反映分をすべて差し戻す (累計・反映済みの印・台帳を 1 つのトランザクションで)。台帳に
   * なければ null (印だけが残っていれば、台帳に合わせて外す)。
   */
  withdrawSeason(orderId: string): Promise<SeasonChange | null> {
    return this.mutate(
      ['players', 'orders', 'seasonCommits'],
      async (tx) => {
        const existing = await tx.get<SeasonCommit>('seasonCommits', orderId);
        const raw = await tx.get<SavedOrder>('orders', orderId);
        const order = raw ? { ...normaliseSavedOrder(raw), seasonApplied: false } : null;
        if (order && raw?.seasonApplied) tx.put('orders', order);
        if (!existing) return null;
        const plan = planSeasonWithdrawal(existing, (await tx.getAll<Player>('players')).map(normalisePlayer));
        if (plan.updatedPlayers.some((player) => player.teamId !== existing.teamId)) {
          throw conflict('反映した選手が、いまは別のチームの名簿にいるため、取り消していません。累計はメンバーの編集で確認してください。');
        }
        applyBatch(tx, [
          { store: 'players', put: plan.updatedPlayers },
          { store: 'seasonCommits', remove: [orderId] },
        ]);
        return { ...plan, order };
      },
      { exclusive: true },
    );
  }

  private async settingsIn(tx: StorageTransaction, change: (latest: AppSettings) => AppSettings): Promise<AppSettings> {
    const latest = readSettings(await tx.get<SettingsRecord>('settings', SETTINGS_ID));
    const next = change(latest);
    if (next !== latest) tx.put('settings', { id: SETTINGS_ID, ...next } as SettingsRecord);
    return next;
  }

  /** 保存済みの最新の設定に `change` を当てる (画面の古い設定で、ほかの項目を戻さない)。消えたチームには切り替えない。 */
  updateSettings(change: (latest: AppSettings) => AppSettings): Promise<AppSettings> {
    return this.mutate(['teams'], async (tx) => {
      let chosen: string | null = null;
      const [teams, stored] = await Promise.all([
        tx.getAll<Team>('teams'),
        this.settingsIn(tx, (latest) => {
          const next = change(latest);
          if (next.activeTeamId !== latest.activeTeamId) chosen = next.activeTeamId;
          return next;
        }),
      ]);
      if (chosen !== null && !teams.some((team) => team.id === chosen)) {
        throw conflict('切り替え先のチームは別のタブで削除されているため、保存していません。');
      }
      return stored;
    });
  }

  /** データ全体の置き換えを始められるか (世代と、ほかのタブの締め出し) だけを確かめる。できなければ断る。 */
  checkReplaceable(): Promise<void> {
    return this.mutate([], async () => undefined, { exclusive: true });
  }

  /**
   * データベース全体を置き換える (JSON の取り込み・サンプル・全データ削除)。1 回のまとめ書きなので、
   * 書き込みに失敗しても空にはならず、元のデータが残る。`seen` (確認画面に示した内容) があれば、
   * それから何か変わっていたときは置き換えずに断る。`onlyIfEmpty` (サンプル) は、使用中のチーム以外の
   * 保存済みの設定 (観戦・自分・注目など) と、チームに属さない共有フォーマットを残す。
   * 保存した設定とフォーマットを返す。
   */
  async replaceAll(snapshot: Snapshot, options: { onlyIfEmpty?: boolean; seen?: Snapshot } = {}): Promise<Pick<Snapshot, 'settings' | 'formats'>> {
    const epoch: EpochRecord = { id: EPOCH_ID, value: createId('epoch') };
    const saved = await this.mutate(
      STORE_NAMES,
      async (tx) => {
        const settings = options.onlyIfEmpty
          ? { ...readSettings(await tx.get<SettingsRecord>('settings', SETTINGS_ID)), activeTeamId: snapshot.settings.activeTeamId }
          : snapshot.settings;
        if (options.onlyIfEmpty && (await tx.getAll('teams')).length > 0) {
          throw conflict('別のタブでチームが作成されています。最新の内容を表示しました。');
        }
        if (options.seen && !sameValue((await this.snapshotIn(tx)).snapshot, options.seen)) {
          throw conflict('確認を開いた後に、別のタブでこの端末のデータが変わりました。まだ置き換えていません。示し直した件数を確認してください。');
        }
        const kept = options.onlyIfEmpty ? (await tx.getAll<LeagueFormat>('formats')).filter((format) => format.teamId === null).map(normaliseFormat) : [];
        const formats = [...snapshot.formats, ...kept];
        applyBatch(tx, [
          { store: 'teams', clear: true, put: snapshot.teams },
          { store: 'players', clear: true, put: snapshot.players },
          { store: 'formats', clear: true, put: formats },
          { store: 'pairs', clear: true, put: snapshot.pairs },
          { store: 'orders', clear: true, put: snapshot.orders },
          { store: 'seasonCommits', clear: true, put: snapshot.seasonCommits },
          { store: 'settings', clear: true, put: [{ id: SETTINGS_ID, ...settings } as SettingsRecord, epoch] },
          { store: 'n01Cache', clear: true },
        ]);
        return { settings, formats };
      },
      // 空の保存先への書き込み (サンプル) は、失うものがないので排他を求めない。
      { exclusive: !options.onlyIfEmpty },
    );
    this.epoch = epoch.value;
    return saved;
  }
}
