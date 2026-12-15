import type { CompetitionMatch } from './competition';

/**
 * 大会の対戦表 (n01 の `tournament/get` の `<ttype>_table` / `<ttype>_result` / `rr_table` / `rr_result`)。
 *
 * 正本は n01 の大会文書で、ここでは読むだけ:
 * - 勝ち上がり (勝者) は、次のラウンドの枠に入っているエントリーだけで決める。スコアから推定しない。
 * - スコアは `_result` の両側の `r` がそろうときだけ。欠けていれば表示しない (0 で埋めない)。
 * - 数値キーのオブジェクト (`{"0": …, "2": …}`) は元の位置のまま読む (詰めない)。
 * - 次のラウンドの枠に、その枠へ進む 2 枠のどちらでもないエントリーがあるなど、構造を読み切れない
 *   表は返さない (呼び出し側は従来の試合一覧を使う)。
 *
 * 対応する形式: シングルエリミネーション (`t`・`s2`、3 位決定戦 `t3`・`s2_3`) と予選ラウンドロビン (`rr`)。
 * ダブルエリミネーション (`dw`・`dl`) は勝ち上がりの位置関係が単純でないため扱わない。
 */

type Rec = Record<string, unknown>;
const isRec = (value: unknown): value is Rec => typeof value === 'object' && value !== null && !Array.isArray(value);

/** 配列、または数値キーだけのオブジェクトを「位置 → 値」に。それ以外は `null`。 */
function indexed(value: unknown): Map<number, unknown> | null {
  if (Array.isArray(value)) return new Map(value.map((entry, index) => [index, entry]));
  if (!isRec(value)) return null;
  const out = new Map<number, unknown>();
  for (const [key, entry] of Object.entries(value)) {
    if (!/^\d{1,6}$/u.test(key)) return null;
    out.set(Number(key), entry);
  }
  return out;
}

/** 枠のエントリー ID。空文字・`null`・欠損は空き (未確定または空き枠)。 */
const slotOf = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

/** `_result` の 1 ラウンド (グループ) から、a 対 b の公式スコア。両側そろうときだけ。 */
function scoreOf(results: unknown, a: string, b: string): [number, number] | null {
  if (!isRec(results)) return null;
  const read = (from: string, to: string): number | null => {
    const row = results[from];
    const cell = isRec(row) ? row[to] : undefined;
    const value = isRec(cell) ? cell.r : undefined;
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  };
  const [x, y] = [read(a, b), read(b, a)];
  return x !== null && y !== null ? [x, y] : null;
}

export interface DrawMatch {
  ttype: string;
  /** 0 始まりのラウンド (n01 の `tmid` と同じ数え方)。 */
  round: number;
  /** ラウンド内の位置 (0 始まり)。 */
  index: number;
  /** 2 つの枠のエントリー ID。`null` = まだ入っていない (`vacant` なら空き枠、でなければ未定)。 */
  sides: [string | null, string | null];
  /** 誰も入らない空き枠 (1 回戦の空欄、またはそこへ進む枠がすべて空き枠)。 */
  vacant: [boolean, boolean];
  /** 公式スコア (`_result`、sides の順)。 */
  score: [number, number] | null;
  /** 次のラウンドの枠に入った側 (公式の勝ち上がり)。未確定は `null`。 */
  winner: 0 | 1 | null;
  /** 相手が空き枠で、結果なしに次のラウンドへ進んだ (公式の表のとおりの不戦勝)。 */
  bye: boolean;
}

export interface DrawBracket {
  ttype: string;
  /** ラウンドごとの対戦。`rounds[r]` の枠数は 1 回戦の半分ずつ。 */
  rounds: DrawMatch[][];
  /** 最後の枠 (優勝)。未確定は `null`。 */
  champion: string | null;
}

export interface DrawGroupMatch {
  sides: [string, string];
  score: [number, number] | null;
}

export interface DrawGroup {
  /** 0 始まりのグループ番号 (`tmid` の `rr_<g>` と同じ)。 */
  index: number;
  members: string[];
  matches: DrawGroupMatch[];
}

export interface TournamentDraw {
  groups: DrawGroup[];
  /** 本戦 (`t`)・トーナメント2 (`s2`)。読み切れたものだけ。 */
  brackets: DrawBracket[];
  /** 3 位決定戦 (`t3`・`s2_3`)。 */
  thirds: DrawBracket[];
  /** 表はあるが表示しない形式 (構造を読み切れない、またはダブルエリミネーション)。 */
  skipped: string[];
}

const MAX_SLOTS = 4096;

/** 1 つのシングルエリミネーション表。表がなければ `null`、読み切れなければ `'unreadable'`。 */
export function parseBracket(t: Rec, ttype: string): DrawBracket | null | 'unreadable' {
  const table = indexed(t[`${ttype}_table`]);
  if (!table || table.size === 0) return null;
  const first = indexed(table.get(0));
  if (!first || first.size === 0) return 'unreadable';
  const used = Math.max(...first.keys()) + 1;
  if (used > MAX_SLOTS) return 'unreadable';
  // 1 回戦の枠数は 2 の累乗 (末尾の空き枠が省かれて 255 要素で返ることがある)。
  let width = 2;
  while (width < used) width *= 2;
  const levels: Map<number, unknown>[] = [];
  for (let level = 0, size = width; size >= 1; level += 1, size /= 2) {
    const raw = table.get(level);
    const slots = raw === undefined || raw === null ? new Map<number, unknown>() : indexed(raw);
    if (!slots || [...slots.keys()].some((key) => key >= size)) return 'unreadable';
    levels.push(slots);
  }
  if ([...table.keys()].some((key) => key >= levels.length)) return 'unreadable';
  const results = indexed(t[`${ttype}_result`]) ?? new Map<number, unknown>();
  const rounds: DrawMatch[][] = [];
  // 空き枠: 1 回戦の空欄。以降は、そこへ進む 2 枠がどちらも空き枠の枠だけ (でなければ未定)。
  let vacant = Array.from({ length: width }, (_, index) => slotOf(levels[0].get(index)) === null);
  for (let round = 0; round < levels.length - 1; round += 1) {
    const list: DrawMatch[] = [];
    const nextVacant: boolean[] = [];
    for (let index = 0; index < width >> (round + 1); index += 1) {
      const a = slotOf(levels[round].get(index * 2));
      const b = slotOf(levels[round].get(index * 2 + 1));
      const next = slotOf(levels[round + 1].get(index));
      // 次の枠に、この 2 枠以外のエントリー: 位置の読み方が違う。線は引かない。
      if (next !== null && next !== a && next !== b) return 'unreadable';
      const winner: 0 | 1 | null = next === null ? null : next === a ? 0 : 1;
      const score = a !== null && b !== null && a !== b ? scoreOf(results.get(round), a, b) : null;
      const empty: [boolean, boolean] = [a === null && vacant[index * 2], b === null && vacant[index * 2 + 1]];
      const bye = winner !== null && score === null && empty[1 - winner];
      list.push({ ttype, round, index, sides: [a, b], vacant: empty, score, winner, bye });
      nextVacant.push(next === null && empty[0] && empty[1]);
    }
    rounds.push(list);
    vacant = nextVacant;
  }
  return { ttype, rounds, champion: slotOf(levels[levels.length - 1].get(0)) };
}

/** 予選ラウンドロビンのグループ。各グループの全組み合わせを、表の順に。 */
export function parseGroups(t: Rec): DrawGroup[] | 'unreadable' {
  const table = indexed(t.rr_table);
  if (!table || table.size === 0) return [];
  const results = indexed(t.rr_result) ?? new Map<number, unknown>();
  const groups: DrawGroup[] = [];
  for (const [index, raw] of [...table.entries()].sort((x, y) => x[0] - y[0])) {
    const slots = indexed(raw);
    if (!slots) return 'unreadable';
    const members = [...slots.entries()].sort((x, y) => x[0] - y[0]).map(([, value]) => slotOf(value)).filter((value): value is string => value !== null);
    if (new Set(members).size !== members.length) return 'unreadable';
    const matches: DrawGroupMatch[] = [];
    for (let i = 0; i < members.length; i += 1) {
      for (let j = i + 1; j < members.length; j += 1) matches.push({ sides: [members[i], members[j]], score: scoreOf(results.get(index), members[i], members[j]) });
    }
    if (members.length > 0) groups.push({ index, members, matches });
  }
  return groups;
}

/** 大会文書 (`tournament`) から、表示できる対戦表だけ。 */
export function parseDraw(t: Rec): TournamentDraw {
  const draw: TournamentDraw = { groups: [], brackets: [], thirds: [], skipped: [] };
  const groups = parseGroups(t);
  if (groups === 'unreadable') draw.skipped.push('rr');
  else draw.groups = groups;
  for (const [ttype, into] of [
    ['t', draw.brackets],
    ['s2', draw.brackets],
    ['t3', draw.thirds],
    ['s2_3', draw.thirds],
  ] as const) {
    // 3 位決定戦なしの設定 (`t_setting.t3` が 0) でも `t3_table` が残ることがある: 表示しない。
    if (ttype === 't3' && isRec(t.t_setting) && t.t_setting.t3 === 0) continue;
    const bracket = parseBracket(t, ttype);
    if (bracket === 'unreadable') draw.skipped.push(ttype);
    else if (bracket) into.push(bracket);
  }
  if ((indexed(t.dw_table)?.size ?? 0) > 0) draw.skipped.push('dw');
  return draw;
}

/** 表示できる対戦表があるか (なければ従来の試合一覧)。 */
export const hasDraw = (draw: TournamentDraw | null | undefined): draw is TournamentDraw => !!draw && (draw.groups.length > 0 || draw.brackets.length > 0);

/**
 * 対戦表の 1 試合に対応する、記録された試合 (`match/list` の行をまとめたもの)。
 * 同じ大会 (`tmid` の大会 ID)・同じ形式・同じラウンド (グループ)・同じ 2 エントリー ID の試合が
 * ちょうど 1 つのときだけ。名前では照合しない。
 */
export function drawIndex(matches: readonly CompetitionMatch[]): (ttype: string, stage: number, a: string | null, b: string | null) => CompetitionMatch | null {
  const byKey = new Map<string, CompetitionMatch[]>();
  const keyOf = (ttype: string, stage: number, a: string, b: string): string => `${ttype}|${stage}|${[a, b].sort().join('|')}`;
  for (const match of matches) {
    if (!match.place || match.place.lsid !== null) continue;
    const key = keyOf(match.place.ttype, match.place.stage, ...match.place.teamIds);
    byKey.set(key, [...(byKey.get(key) ?? []), match]);
  }
  return (ttype, stage, a, b) => {
    if (!a || !b || a === b) return null;
    const hits = byKey.get(keyOf(ttype, stage, a, b));
    return hits?.length === 1 ? hits[0] : null;
  };
}

/** 記録された試合の、進行中の対戦全体 (セット・チーム戦のゲーム間も含む) か。 */
export const matchLive = (match: CompetitionMatch | null): boolean => !!match && !match.finished;

/**
 * 記録された試合のスコアを、対戦表の a・b の順に (エントリー ID で対応させる。`tmid` の並びは
 * 対戦表と逆のことがある)。a・b のどちらでもない行は `null`。
 */
export function rowScore(match: CompetitionMatch, a: string, b: string): [number, number] | null {
  // 取ったレッグが欠けた行がある: 集計 (欠けを 0 と数える) は使わず、スコアを出さない。
  if (match.games.some((game) => game.sides.some((side) => side.legsWon === null))) return null;
  const left = match.games[0]?.sides[0].teamId;
  const right = match.games[0]?.sides[1].teamId;
  if (left === a && right === b) return match.score;
  if (left === b && right === a) return [match.score[1], match.score[0]];
  return null;
}
