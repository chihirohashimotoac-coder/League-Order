import type { AnalyticsTarget, AppSettings, FollowedPlayer, PlayerRef, SavedCompare, SavedSelf, WatchSettings } from '../../domain/types';

const LEAGUE = /^lg_[A-Za-z0-9]{2,16}_\d{1,10}$/u;
const TOURNAMENT = /^t_[A-Za-z0-9]{2,16}_\d{1,10}$/u;

/** Reads a stored watch target; anything that is not an n01 league / tournament id is dropped. */
export function parseWatch(value: unknown): WatchSettings | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { kind, id, title } = value as Record<string, unknown>;
  if (typeof id !== 'string') return undefined;
  const checked = kind === 'tournament' ? TOURNAMENT.test(id) : LEAGUE.test(id);
  if (!checked) return undefined;
  return { kind: kind === 'tournament' ? 'tournament' : 'league', id, title: typeof title === 'string' ? title.slice(0, 200) : id };
}

/** At most this many followed players are kept. */
export const MAX_FOLLOWED = 30;

/** Reads the followed players: names of 1–60 characters, one entry per name, at most 30. */
export function parseFollowed(value: unknown): FollowedPlayer[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: FollowedPlayer[] = [];
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { name, team, ref } = entry as Record<string, unknown>;
    if (typeof name !== 'string') continue;
    const trimmed = name.trim();
    if (!trimmed || trimmed.length > 60 || out.some((held) => held.name === trimmed)) continue;
    const checked = parsePlayerRef(ref);
    out.push({ name: trimmed, team: typeof team === 'string' && team.trim() ? team.trim().slice(0, 100) : null, ...(checked ? { ref: checked } : {}) });
    if (out.length >= MAX_FOLLOWED) break;
  }
  return out;
}

const ID = /^[A-Za-z0-9_-]{1,80}$/u;
const text = (value: unknown, max: number): string | null => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null);

/** 保存された選手の ID。n01 のリーグ・シーズンの形と、公開 ID の文字だけを受け付ける。 */
export function parsePlayerRef(value: unknown): PlayerRef | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { league, season, oid, team } = value as Record<string, unknown>;
  if (typeof league !== 'string' || !LEAGUE.test(league)) return undefined;
  if (typeof season !== 'string' || !TOURNAMENT.test(season)) return undefined;
  if (typeof oid !== 'string' || !ID.test(oid)) return undefined;
  return { league, season, oid, team: typeof team === 'string' && ID.test(team) ? team : null };
}

/** 「自分として保存」。壊れた値・形の違う値は無かったことにする (閲覧はそのまま使える)。 */
export function parseSelf(value: unknown): SavedSelf | undefined {
  const ref = parsePlayerRef(value);
  if (!ref) return undefined;
  const row = value as Record<string, unknown>;
  const name = text(row.name, 60);
  if (!name) return undefined;
  return { ...ref, name, teamName: text(row.teamName, 100), leagueTitle: text(row.leagueTitle, 200) ?? ref.league, seasonTitle: text(row.seasonTitle, 200) ?? ref.season };
}

/** 閲覧の設定 (自分・注目選手・観戦の対象) を保存値から読む。設定の読み込みとバックアップの復元で共通。 */
export function parseViewerSettings(row: Record<string, unknown>): Pick<AppSettings, 'watch' | 'followed' | 'me' | 'analytics' | 'analyticsCompare'> {
  const watch = parseWatch(row.watch);
  const followed = parseFollowed(row.followed);
  const me = parseSelf(row.me);
  const analytics = parseAnalyticsTarget(row.analytics);
  const compare = parseSavedCompares(row.analyticsCompare);
  return { ...(watch ? { watch } : {}), ...(followed?.length ? { followed } : {}), ...(me ? { me } : {}), ...(analytics ? { analytics } : {}), ...(compare.length ? { analyticsCompare: compare } : {}) };
}

/** 分析の閲覧対象。リーグ ID の形でないもの・シーズン ID の形でないものは捨てる (チームはシーズンと組で)。 */
export function parseAnalyticsTarget(value: unknown): AnalyticsTarget | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const row = value as Record<string, unknown>;
  if (typeof row.leagueId !== 'string' || !LEAGUE.test(row.leagueId)) return undefined;
  const tournamentId = typeof row.tournamentId === 'string' && TOURNAMENT.test(row.tournamentId) ? row.tournamentId : undefined;
  const teamId = tournamentId && typeof row.teamId === 'string' && ID.test(row.teamId) ? row.teamId : undefined;
  const teamName = teamId ? text(row.teamName, 100) : null;
  return { leagueId: row.leagueId, leagueTitle: text(row.leagueTitle, 200) ?? row.leagueId, ...(tournamentId ? { tournamentId } : {}), ...(teamId ? { teamId, ...(teamName ? { teamName } : {}) } : {}) };
}

const MODES = new Set(['current', 'last3', 'last12', 'specified']);
const SCOPES = new Set(['all01', 'singles', 'doubles', 'others']);
const RANGES = new Set(['team', 'division', 'league']);
const PARTS = new Set(['others', 'trios', 'gallon', 'team']);
/** 保存する比較条件の上限 (リーグ・チームごとに 1 件)。 */
export const MAX_SAVED_COMPARES = 20;

export function parseSavedCompares(value: unknown): SavedCompare[] {
  if (!Array.isArray(value)) return [];
  const out: SavedCompare[] = [];
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) continue;
    const row = entry as Record<string, unknown>;
    if (typeof row.leagueId !== 'string' || !LEAGUE.test(row.leagueId)) continue;
    // リーグ・チームごとに 1 件。
    const teamKey = typeof row.teamId === 'string' && ID.test(row.teamId) ? row.teamId : '';
    if (out.some((held) => held.leagueId === row.leagueId && (held.teamId ?? '') === teamKey)) continue;
    if (typeof row.tournamentId !== 'string' || !TOURNAMENT.test(row.tournamentId)) continue;
    if (!MODES.has(row.mode as string) || !SCOPES.has(row.mainScope as string) || !RANGES.has(row.scopeKind as string)) continue;
    const key = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 && v.length <= 200 ? v : null);
    const compare = Array.isArray(row.compare)
      ? row.compare.flatMap((c) => {
          const k = typeof c === 'object' && c !== null ? key((c as Record<string, unknown>).key) : null;
          return k ? [{ key: k, name: text((c as Record<string, unknown>).name, 60) ?? '' }] : [];
        }).slice(0, 3)
      : [];
    const teamId = typeof row.teamId === 'string' && ID.test(row.teamId) ? row.teamId : undefined;
    out.push({
      leagueId: row.leagueId,
      tournamentId: row.tournamentId,
      mode: row.mode as SavedCompare['mode'],
      mainScope: row.mainScope as SavedCompare['mainScope'],
      othersPart: PARTS.has(row.othersPart as string) ? (row.othersPart as string) : 'others',
      scopeKind: row.scopeKind as SavedCompare['scopeKind'],
      ...(teamId ? { teamId, ...(text(row.teamName, 100) ? { teamName: text(row.teamName, 100)! } : {}) } : {}),
      selected: key(row.selected),
      compare,
      savedAt: typeof row.savedAt === 'number' && Number.isFinite(row.savedAt) ? row.savedAt : 0,
    });
    if (out.length >= MAX_SAVED_COMPARES) break;
  }
  return out;
}

/**
 * 選手ページから見た注目選手の登録 (2026-11-30)。注目は名前で照合する (ライブ・注目選手の試合) ので、
 * 同じ名前の登録が別人かもしれないときは `ambiguous` として所属を見せ、紐付け直し・置き換えはしない。
 * - `following`: ID が一致する、または ID のない古い登録で所属 (名前) が同じか不明。
 * - `ambiguous`: 同じ名前で、ID か所属が違う。
 * - `none`: 同じ名前の登録がない。
 */
export function followStateOf(list: readonly FollowedPlayer[], name: string, ref: PlayerRef, teamName: string | null): { state: 'following' | 'ambiguous' | 'none'; entry: FollowedPlayer | null } {
  const entry = list.find((held) => held.name === name.trim()) ?? null;
  if (!entry) return { state: 'none', entry };
  if (entry.ref) return { state: entry.ref.season === ref.season && entry.ref.oid === ref.oid ? 'following' : 'ambiguous', entry };
  return { state: entry.team === null || teamName === null || entry.team === teamName ? 'following' : 'ambiguous', entry };
}

/**
 * 分析を開いたときに使う比較条件: 同じリーグで、チーム ID が一致する保存 (同名の別の保存より優先)。
 * 名前だけが一致する保存 (別のシーズンの同名チームなど) は使わず `candidate` として返す: 画面がシーズン・
 * 所属を示し、本人が確かめてから使う。保存はどちらも消さない。
 */
export function pickSavedCompare(list: readonly SavedCompare[] | undefined, leagueId: string, teamId: string, teamName: string): { saved: SavedCompare | null; candidate: SavedCompare | null } {
  const inLeague = (list ?? []).filter((entry) => entry.leagueId === leagueId);
  const saved = inLeague.find((entry) => (entry.teamId ?? '') === teamId) ?? null;
  const candidate = saved ? null : (inLeague.find((entry) => !!entry.teamName && !!teamName && entry.teamName === teamName) ?? null);
  return { saved, candidate };
}
