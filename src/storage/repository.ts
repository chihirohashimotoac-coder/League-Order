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
import type { N01CacheRecord } from '../domain/n01/types';
import { mergeDefined } from '../utils/merge';
import { normaliseFormat, normalisePlayer, normaliseSavedOrder } from '../domain/normalise';
import { openBackend, type BackendKind, type Identified, type StorageBackend } from './db';

/**
 * Typed repository over the storage backend.
 *
 * Everything is scoped by team (spec §24): players, pairs, saved orders and
 * team-specific formats are kept apart, so switching team never mixes data.
 */

const SETTINGS_ID = 'app';

interface SettingsRecord extends AppSettings {
  id: typeof SETTINGS_ID;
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
  constructor(private readonly backend: StorageBackend) {}

  static async open(): Promise<Repository> {
    return new Repository(await openBackend());
  }

  get backendKind(): BackendKind {
    return this.backend.kind;
  }

  /** Loads everything in one go — the dataset is small and the app works offline. */
  async loadAll(): Promise<Snapshot> {
    const [teams, players, formats, pairs, orders, seasonCommits, settingsRows] = await Promise.all([
      this.backend.getAll<Team>('teams'),
      this.backend.getAll<Player>('players'),
      this.backend.getAll<LeagueFormat>('formats'),
      this.backend.getAll<PairSetting>('pairs'),
      this.backend.getAll<SavedOrder>('orders'),
      this.backend.getAll<SeasonCommit>('seasonCommits'),
      this.backend.getAll<SettingsRecord>('settings'),
    ]);

    const stored = settingsRows.find((row) => row.id === SETTINGS_ID);
    const settings: AppSettings = stored
      ? {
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
        }
      : DEFAULT_SETTINGS;

    // Records written by older builds are upgraded on read (PPR → Unknown, discipline →
    // UNSPECIFIED, …). Nothing is written back: the stored data stays exactly as it was.
    return {
      teams: teams.sort((a, b) => a.createdAt - b.createdAt),
      players: players.map(normalisePlayer),
      formats: formats.map(normaliseFormat),
      pairs,
      // Orders written by a build without versioning are read back as drafts.
      orders: orders.map(normaliseSavedOrder).sort((a, b) => b.createdAt - a.createdAt),
      seasonCommits,
      settings,
    };
  }

  saveTeam(team: Team): Promise<void> {
    return this.backend.put('teams', team);
  }

  /**
   * Deletes a team, everything scoped to it and stores `settings`, in one batch: a failure
   * never leaves a team whose orders are gone but whose players remain.
   */
  async deleteTeam(teamId: string, settings: AppSettings): Promise<void> {
    const scoped = ['players', 'formats', 'pairs', 'orders', 'seasonCommits', 'n01Cache'] as const;
    const rows = await Promise.all(scoped.map((store) => this.backend.getAll<Identified & { teamId?: string | null }>(store)));
    await this.backend.writeBatch([
      ...scoped.map((store, index) => ({
        store,
        remove: rows[index].filter((row) => row.teamId === teamId).map((row) => row.id),
      })),
      { store: 'teams', remove: [teamId] },
      { store: 'settings', put: [{ id: SETTINGS_ID, ...settings }] },
    ]);
  }

  /** A new team with its roster and format, made active, in one batch. */
  saveTeamSetup(change: { team: Team; players: readonly Player[]; format: LeagueFormat; settings: AppSettings }): Promise<void> {
    return this.backend.writeBatch([
      { store: 'teams', put: [change.team] },
      { store: 'players', put: change.players },
      { store: 'formats', put: [change.format] },
      { store: 'settings', put: [{ id: SETTINGS_ID, ...change.settings }] },
    ]);
  }

  /** Cached n01 data for every team (offline use, "last synced"). */
  loadN01Cache(): Promise<N01CacheRecord[]> {
    return this.backend.getAll<N01CacheRecord>('n01Cache');
  }

  /**
   * Stores the result of an n01 sync in one batch: the team (with its binding), the
   * changed players, the managed format and the cache records. On IndexedDB this is a
   * single transaction, so a sync is never half-applied.
   */
  applyN01Sync(change: {
    team: Team;
    players: readonly Player[];
    format: LeagueFormat | null;
    cache: readonly N01CacheRecord[];
    removeCache?: readonly string[];
    settings?: AppSettings;
  }): Promise<void> {
    return this.backend.writeBatch([
      { store: 'teams', put: [change.team] },
      { store: 'players', put: change.players },
      { store: 'formats', put: change.format ? [change.format] : [] },
      { store: 'n01Cache', put: change.cache, remove: change.removeCache ?? [] },
      ...(change.settings ? [{ store: 'settings' as const, put: [{ id: SETTINGS_ID, ...change.settings }] }] : []),
    ]);
  }

  savePlayer(player: Player): Promise<void> {
    return this.backend.put('players', player);
  }

  savePlayers(players: readonly Player[]): Promise<void> {
    return this.backend.putMany('players', players);
  }

  /** Deletes a player and the pair settings naming them, in one batch. */
  deletePlayer(playerId: string, pairIds: readonly string[]): Promise<void> {
    return this.backend.writeBatch([
      { store: 'players', remove: [playerId] },
      { store: 'pairs', remove: pairIds },
    ]);
  }

  saveFormat(format: LeagueFormat): Promise<void> {
    return this.backend.put('formats', format);
  }

  deleteFormat(formatId: string): Promise<void> {
    return this.backend.remove('formats', formatId);
  }

  savePair(pair: PairSetting): Promise<void> {
    return this.backend.put('pairs', pair);
  }

  deletePair(pairId: string): Promise<void> {
    return this.backend.remove('pairs', pairId);
  }

  saveOrder(order: SavedOrder): Promise<void> {
    return this.backend.put('orders', order);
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
   */
  async deleteOrder(orderId: string): Promise<'deleted' | 'blocked'> {
    const commit = await this.backend.get<SeasonCommit>('seasonCommits', orderId);
    if (commit) return 'blocked';
    await this.backend.remove('orders', orderId);
    return 'deleted';
  }

  /**
   * Stores a season commit in one batch: the players' new totals, the order marked as
   * reflected and the ledger entry. On IndexedDB this is a single transaction, so the
   * totals are never raised without the ledger entry that records them — a half-stored
   * commit would be added a second time by the next commit, and could not be withdrawn.
   */
  applySeasonCommit(change: { players: readonly Player[]; order: SavedOrder; commit: SeasonCommit }): Promise<void> {
    return this.backend.writeBatch([
      { store: 'players', put: change.players },
      { store: 'orders', put: [change.order] },
      { store: 'seasonCommits', put: [change.commit] },
    ]);
  }

  /**
   * Withdraws a season commit in one batch: the players' totals rolled back, the order
   * marked as not reflected (when it still exists) and the ledger entry removed — never
   * one without the others.
   */
  applySeasonWithdrawal(change: { players: readonly Player[]; order: SavedOrder | null; orderId: string }): Promise<void> {
    return this.backend.writeBatch([
      { store: 'players', put: change.players },
      { store: 'orders', put: change.order ? [change.order] : [] },
      { store: 'seasonCommits', remove: [change.orderId] },
    ]);
  }

  saveSettings(settings: AppSettings): Promise<void> {
    return this.backend.put<SettingsRecord>('settings', { id: SETTINGS_ID, ...settings });
  }

  /**
   * Replaces the whole database (JSON import, the sample, 全データ削除) in one batch: a
   * failed write leaves the previous data in place instead of an emptied database.
   */
  replaceAll(snapshot: Snapshot): Promise<void> {
    return this.backend.writeBatch([
      { store: 'teams', clear: true, put: snapshot.teams },
      { store: 'players', clear: true, put: snapshot.players },
      { store: 'formats', clear: true, put: snapshot.formats },
      { store: 'pairs', clear: true, put: snapshot.pairs },
      { store: 'orders', clear: true, put: snapshot.orders },
      { store: 'seasonCommits', clear: true, put: snapshot.seasonCommits },
      { store: 'settings', clear: true, put: [{ id: SETTINGS_ID, ...snapshot.settings }] },
      { store: 'n01Cache', clear: true },
    ]);
  }
}
