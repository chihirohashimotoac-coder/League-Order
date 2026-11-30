import type { AppSettings, FollowedPlayer, PlayerRef, SavedSelf, WatchSettings } from '../../domain/types';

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
export function parseViewerSettings(row: Record<string, unknown>): Pick<AppSettings, 'watch' | 'followed' | 'me'> {
  const watch = parseWatch(row.watch);
  const followed = parseFollowed(row.followed);
  const me = parseSelf(row.me);
  return { ...(watch ? { watch } : {}), ...(followed?.length ? { followed } : {}), ...(me ? { me } : {}) };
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
