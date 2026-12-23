import type { MoneyballMatchInput, PlayerRef, SkipReason } from './types';

export function normalizePlayerKey(player: PlayerRef): string | null {
  const id = player.playerId?.trim();
  if (id) return `id:${id}`;
  const name = player.name.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
  return name ? `name:${name}` : null;
}

const FORMATS = ['singles', 'doubles', 'trios', 'gallon'] as const;

export function resolveFormatAndWeight(teamSize: number): { format: (typeof FORMATS)[number]; weight: number } | null {
  const format = FORMATS[teamSize - 1];
  return format ? { format, weight: 1 / teamSize } : null;
}

/** 勝ちレッグ数として読めない値 (欠け・負数・小数)。 */
export const badLegs = (n: number | null): boolean => n === null || !Number.isInteger(n) || n < 0;

/** 計算に使えない理由。使えるなら `null`。 */
export function validateMatch(match: MoneyballMatchInput): SkipReason | null {
  const { teamA, teamB, startTimeMs, expectedTeamSize } = match;
  if (!match.finished) return 'unfinished';
  if (startTimeMs === null || !Number.isFinite(startTimeMs) || startTimeMs <= 0) return 'invalid_time';
  const size = teamA.players.length;
  if (size === 0 || teamB.players.length === 0) return 'empty_team';
  if (size !== teamB.players.length || (expectedTeamSize !== null && size !== expectedTeamSize)) return 'size_mismatch';
  if (!resolveFormatAndWeight(size)) return 'unsupported_size';
  const keys = [...teamA.players, ...teamB.players].map(normalizePlayerKey);
  if (keys.includes(null)) return 'unidentified_player';
  if (new Set(keys).size !== keys.length) return 'duplicate_player';
  const legs = [teamA.legs, teamB.legs];
  if (legs.some(badLegs) || (teamA.legs === 0 && teamB.legs === 0)) return 'no_result';
  return null;
}
