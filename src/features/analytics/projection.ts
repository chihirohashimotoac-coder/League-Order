import type { Composition, SlotEvidence } from './gameKind';
import { seasonComposition } from './gameKind';
import { classifyGames, linesFromGames, tallyGames } from './roleGames';
import type { ClassifiedGame, GameScope, GameTally, PerPlayerScores, SeasonGames, TeamContributions } from './roleGames';
import type { PlayerSeason, SeasonData, TeamSeason } from './seasonData';
import type { StatCounter, StatLine } from './types';
import { n01Avg3, n01First9 } from './n01Figures';

/**
 * Seasons as the chosen game kind sees them (P0 合算 + P2 役割別).
 *
 * The rest of analytics (pooling, rankings, views) works on `SeasonData` lines and pools
 * Σ numerator / Σ denominator. This module only decides **which counters each season
 * contributes** for a game kind, and records why, so the existing — correct — maths is reused
 * unchanged and a season is never dropped just because its format differs from another's.
 *
 * Rules (verified against n01's own totals, see `realData.roles.test.ts`):
 *  - A season whose slots are all 01: n01's season stats are used as they are.
 *  - A season with Cricket slots: n01 keeps Cricket in separate counters, so score, darts,
 *    First 9, ton counts, High Finish and Best Leg are 01-only and are used; legs and sets
 *    include the Cricket games (ATDO 2024 2nd: +18 legs, +8 sets for one team), so they are
 *    recounted from the 01 games; Keep/Break is withheld.
 *  - A season with a slot of unknown type: n01's counters may include it, so only what the
 *    01 games themselves show is used.
 *  - A game-kind view (singles, doubles …): only the game rows of that kind.
 * Unknown stays `null`, never 0, and a partial game list is never passed off as a season.
 */

export type MetricGroup = 'ppr' | 'first9' | 'legSet' | 'keepBreak' | 'records' | 'match';

export const METRIC_GROUP_LABEL: Record<MetricGroup, string> = {
  ppr: '3DA',
  first9: 'First 9',
  legSet: 'Leg / Set（ゲーム）勝率',
  keepBreak: 'Keep / Break',
  records: '100+〜180・High Finish・Best Leg',
  match: 'Match勝敗（公式）',
};

/**
 * - `official`: n01's season stats, as reported;
 * - `recomputed`: counted from the season's played 01 games;
 * - `players`: only for the players whose legs were rebuilt and matched n01's totals (the shown
 *   player's read); teams and the other players have no figure;
 * - `excluded`: this season cannot supply it (reason given);
 * - `unavailable`: this game kind cannot supply it at all (needs leg-by-leg data).
 */
export type AdoptionState = 'official' | 'recomputed' | 'players' | 'excluded' | 'unavailable';

export interface MetricAdoption {
  state: AdoptionState;
  reason?: string;
}

/** `loading`: asked for and still being read (never counted until it is read to the end). */
export type GamesState = 'not-needed' | 'loaded' | 'partial' | 'missing' | 'loading';

export interface SeasonAdoption {
  tournamentId: string;
  title: string;
  /** Schedule make-up, upgraded by what the games show. */
  composition: Composition;
  gamesState: GamesState;
  tally: GameTally | null;
  /** 01 games counted for this view. */
  gamesCounted: number;
  /** Rows of the season's game list n01 sent but that could not be read (any → the list is partial). */
  unreadableGames: number;
  metrics: Record<MetricGroup, MetricAdoption>;
  /** Per-player 3DA for multi-thrower games in this view. */
  playerPpr: 'exact' | 'partly-verified' | 'not-applicable' | 'unavailable';
  notes: string[];
  /**
   * Teams of this season held out of the view because of game rows whose throwing order n01 left
   * out: `players` — the team's results count, its players' figures do not (who threw is not
   * known); `team` — the game's kind cannot be told either, so the team's figures are held too.
   * Every other team and player of the season is counted as usual.
   */
  held?: { teamId: string; players: boolean; team: boolean; games: number; reason: string }[];
  /** Counted 01 games with a thrower n01 sent without `oid` (`GameLines.unresolved`), by team. */
  unresolved?: { teamId: string; gameId: string; oids: string[] }[];
}

export interface GamesSource {
  /** Loaded game lists by tournament id. */
  games: ReadonlyMap<string, SeasonGames>;
  /** Seasons whose game list was asked for but could not be read. */
  failed: ReadonlySet<string>;
  /** Seasons whose game list is still being read. */
  pending?: ReadonlySet<string>;
}

export interface Projection {
  scope: GameScope;
  seasons: SeasonData[];
  adoption: SeasonAdoption[];
}

/** Seasons whose game rows a view needs. `all01` needs them only for non-pure-01 seasons. */
export function seasonsNeedingGames(seasons: readonly SeasonData[], scope: GameScope): string[] {
  return seasons.filter((s) => scope !== 'all01' || s.composition.composition !== 'pure01').map((s) => s.tournamentId);
}

const ALL_OFFICIAL: Record<MetricGroup, MetricAdoption> = {
  ppr: { state: 'official' },
  first9: { state: 'official' },
  legSet: { state: 'official' },
  keepBreak: { state: 'official' },
  records: { state: 'official' },
  match: { state: 'official' },
};

const NO_GAMES = 'ゲーム別データを取得できませんでした';
const PARTIAL_GAMES = 'ゲーム一覧を最後まで取得できなかったため、この季は使いません';
const LOADING_GAMES = 'ゲーム一覧を取得中（取得を終えると反映します）';
const unreadableGames = (n: number): string => `読めない試合記録が${n}件あり、欠けたゲームを含めずに集計すると不正確になるため、この季は使いません`;
const NEEDS_LEGS = 'Leg明細が必要です（ゲーム記録に含まれません）。選手を表示すると、その選手の分だけLeg明細から復元・照合します';

function effectiveComposition(season: SeasonData, classified: readonly ClassifiedGame[] | null): Composition {
  let composition = season.composition.composition;
  if (!classified) return composition;
  if (classified.some((g) => g.family.family === 'unknown')) composition = 'unknown';
  else if (composition === 'pure01' && classified.some((g) => g.family.family === 'cricket')) composition = 'mixed';
  return composition;
}

function emptied(line: StatLine | null): StatLine | null {
  if (!line) return null;
  const out: StatLine = { ...line };
  delete out.n01;
  for (const key of Object.keys(out) as StatCounter[]) out[key] = null;
  return out;
}

/** A subject with no 01 game in a fully read list: 0 legs played (so every rate is "no data"). */
function zeroGames(): StatLine {
  return {
    score: null, darts: null, f9Score: null, f9Darts: null, leg: 0, winLeg: 0, set: 0, winSet: 0, breakLegs: null, breakWins: null,
    match: null, winMatch: null, ton00: null, ton40: null, ton70: null, ton80: null, highOut: null, bestLeg: null,
  };
}

/** n01's 01-only counters of a mixed season, with legs/sets replaced by the 01 games' count. */
function mixedLine(official: StatLine, games: StatLine | null): StatLine {
  return {
    ...official,
    leg: games?.leg ?? null,
    winLeg: games?.winLeg ?? null,
    set: games?.set ?? null,
    winSet: games?.winSet ?? null,
    breakLegs: null,
    breakWins: null,
  };
}

function withLines(season: SeasonData, team: (t: TeamSeason) => StatLine | null, player: (p: PlayerSeason) => StatLine): SeasonData {
  return {
    ...season,
    teams: season.teams.map((t) => ({ ...t, line: team(t) })),
    players: season.players.map((p) => ({ ...p, line: player(p) })),
  };
}

export function projectSeasons(seasons: readonly SeasonData[], scope: GameScope, source: GamesSource, perPlayer: PerPlayerScores = new Map(), perTeam: TeamContributions = new Map()): Projection {
  const projected: SeasonData[] = [];
  const adoption: SeasonAdoption[] = [];
  for (const season of seasons) {
    const raw = source.games.get(season.tournamentId) ?? null;
    const classified = raw ? classifyGames(season, raw.games) : null;
    const composition = effectiveComposition(season, classified);
    const gamesState: GamesState =
      raw && (raw.complete || !source.pending?.has(season.tournamentId))
        ? raw.complete
          ? 'loaded'
          : 'partial'
        : source.pending?.has(season.tournamentId)
          ? 'loading'
          : source.failed.has(season.tournamentId)
            ? 'missing'
            : 'not-needed';
    const usable = raw?.complete ? classified : null;
    const partialReason = raw?.heldReason ?? (raw && raw.dropped.unreadable > 0 ? unreadableGames(raw.dropped.unreadable) : PARTIAL_GAMES);
    const lines = usable ? linesFromGames(usable, scope, perPlayer, perTeam) : null;
    const notes: string[] = [];
    const teamName = (id: string): string => season.teams.find((t) => t.teamId === id)?.name ?? id;
    const held = new Map<string, NonNullable<SeasonAdoption['held']>[number]>();
    for (const [teamId, ids] of lines?.orderMissing ?? []) {
      held.set(teamId, { teamId, players: true, team: false, games: ids.length, reason: `${teamName(teamId)}：投順が記録されていないゲームが${ids.length}件あり、誰が投げたか分からないため、この季のこのチームの選手の成績は集計していません（チームの勝敗・得点は集計）` });
    }
    for (const [teamId, ids] of lines?.kindUnknown ?? []) {
      held.set(teamId, { teamId, players: true, team: true, games: ids.length, reason: `${teamName(teamId)}：投順が記録されていないためゲーム種別を判定できないゲームが${ids.length}件あり、この季のこのチームと選手の成績は集計していません` });
    }
    const heldPlayer = (p: PlayerSeason): boolean => held.get(p.teamId)?.players === true;
    const heldTeam = (t: TeamSeason): boolean => held.get(t.teamId)?.team === true;
    if (held.size > 0) notes.push(...[...held.values()].map((h) => h.reason));
    if (raw && (raw.dropped.unfinished > 0 || raw.dropped.unreadable > 0)) {
      notes.push(`未終了 ${raw.dropped.unfinished} ゲーム・読めない記録 ${raw.dropped.unreadable} 件は集計していません`);
    }
    const base = {
      tournamentId: season.tournamentId,
      title: season.title,
      composition,
      gamesState,
      tally: classified ? tallyGames(classified) : null,
      gamesCounted: lines?.games ?? 0,
      unreadableGames: raw?.dropped.unreadable ?? 0,
      notes,
      ...(held.size > 0 ? { held: [...held.values()] } : {}),
      ...(lines && lines.unresolved.size > 0 ? { unresolved: [...lines.unresolved].flatMap(([teamId, list]) => list.map((entry) => ({ teamId, ...entry }))) } : {}),
    };

    if (scope === 'all01' && composition === 'pure01') {
      projected.push(season);
      adoption.push({ ...base, metrics: { ...ALL_OFFICIAL }, playerPpr: 'exact' });
      continue;
    }

    if (scope === 'all01' && composition === 'mixed') {
      const legSet: MetricAdoption = lines ? { state: 'recomputed', reason: '公式のLeg/SetにはCricketが含まれるため、01のゲームから数え直しました' } : { state: 'excluded', reason: gamesState === 'partial' ? partialReason : gamesState === 'loading' ? LOADING_GAMES : NO_GAMES };
      // Only rows of a division whose schedule has a Cricket slot are corrected; the season's
      // games must also show no Cricket there (a row's division is the team's).
      const cricketDivisions = new Set(classified?.filter((g) => g.family.family === 'cricket').map((g) => g.division) ?? []);
      const pureDivision = (division: number | null): boolean =>
        division !== null && season.divisionComposition[division] === 'pure01' && !cricketDivisions.has(division) && !cricketDivisions.has(null);
      projected.push(
        withLines(
          season,
          (t) => (!t.line || pureDivision(t.divisionIndex) ? t.line : mixedLine(t.line, lines && !heldTeam(t) ? (lines.teams.get(t.teamId) ?? zeroGames()) : null)),
          (p) => (pureDivision(p.divisionIndex) ? p.line : mixedLine(p.line, lines && !heldPlayer(p) ? (lines.players.get(p.oid) ?? zeroGames()) : null)),
        ),
      );
      adoption.push({
        ...base,
        metrics: {
          ppr: { state: 'official', reason: 'n01はCricketを別の項目で集計するため、得点・投数は01のみ' },
          first9: { state: 'official' },
          legSet,
          keepBreak: { state: 'excluded', reason: 'Cricketを含むディビジョンの成績は01のみと確認できないため使いません（Cricketのないディビジョンは公式値）' },
          records: { state: 'official' },
          match: { state: 'official', reason: 'Match勝敗はCricketのゲームを含む公式の試合結果です' },
        },
        playerPpr: 'exact',
      });
      continue;
    }

    // `all01` with an unknown slot, or a game-kind view: the 01 game rows are the only source.
    const roleView = scope !== 'all01';
    const missingReason = gamesState === 'partial' ? partialReason : gamesState === 'loading' ? LOADING_GAMES : NO_GAMES;
    const multi = scope !== 'singles';
    const anyMulti = multi && lines !== null && [...lines.players.values()].length > 0;
    const verifiedAll = anyMulti && [...lines!.players.values()].every((l) => l.darts !== null);
    const verifiedSome = anyMulti && [...lines!.players.values()].some((l) => l.darts !== null);
    projected.push(
      withLines(
        season,
        (t) => (lines && !heldTeam(t) ? (lines.teams.get(t.teamId) ?? null) : emptied(t.line)),
        (p) => (lines && !heldPlayer(p) ? (lines.players.get(p.oid) ?? zeroGames()) : (emptied(p.line) as StatLine)),
      ),
    );
    const unknownReason = '種別不明のゲーム枠を含むため、公式の通算値を採用できません';
    // A figure of the game rows' players that only verified reconstructions supply.
    const rebuiltPlayers = (fields: readonly StatCounter[]): number => (lines ? [...lines.players.values()].filter((l) => fields.some((f) => l[f] !== null)).length : 0);
    const rebuiltTeams = (fields: readonly StatCounter[]): number => (lines ? [...lines.teams.values()].filter((l) => fields.some((f) => l[f] !== null)).length : 0);
    const legsOnly = (fields: readonly StatCounter[], fallback: MetricAdoption, teamsToo = false): MetricAdoption => {
      const n = rebuiltPlayers(fields);
      const t = teamsToo ? rebuiltTeams(fields) : 0;
      if (n === 0 && t === 0) return fallback;
      const who = [n > 0 ? `選手${n}名` : '', t > 0 ? `チーム${t}` : ''].filter(Boolean).join('・');
      return { state: 'players', reason: `Leg明細を取得・照合できた${who}のみ（シングルスは本人のLeg明細、複数人のゲームの個人値はn01公式の通算値と一致した場合、チームはチーム側のLeg明細）。その他はゲーム記録に含まれないため対象外` };
    };
    adoption.push({
      ...base,
      metrics: {
        ppr: lines ? { state: 'recomputed', reason: multi ? 'チームの3DAはゲーム記録から。選手個人の3DAはLeg明細から復元・検証できた場合のみ' : undefined } : { state: 'excluded', reason: missingReason },
        first9: roleView ? legsOnly(['f9Score'], { state: 'unavailable', reason: NEEDS_LEGS }, true) : { state: 'excluded', reason: unknownReason },
        legSet: lines ? { state: 'recomputed' } : { state: 'excluded', reason: missingReason },
        keepBreak: roleView ? legsOnly(['breakLegs'], { state: 'unavailable', reason: NEEDS_LEGS }, true) : { state: 'excluded', reason: unknownReason },
        records: roleView ? legsOnly(['ton00', 'highOut'], { state: 'unavailable', reason: NEEDS_LEGS }) : { state: 'excluded', reason: unknownReason },
        match: roleView ? { state: 'unavailable', reason: '公式のMatch勝敗は試合単位のため、ゲーム種別ごとには分けません' } : { state: 'official' },
      },
      playerPpr: scope === 'singles' ? 'exact' : verifiedAll ? 'exact' : verifiedSome ? 'partly-verified' : 'unavailable',
    });
  }
  return { scope, seasons: projected, adoption };
}

/** Seasons that supply at least one figure for this view. */
export function contributingSeasons(adoption: readonly SeasonAdoption[]): number {
  return adoption.filter((a) => a.metrics.ppr.state === 'official' || a.metrics.ppr.state === 'recomputed' || a.metrics.legSet.state !== 'excluded').length;
}

/**
 * 選手ページの「今季の成績」(2026-11-30): 分析の「01全体」と同じ投影 (`projectSeasons(…, 'all01')`) から、
 * 1 季・1 選手の 3DA・First 9・Leg を、指標ごとの採用の状態 (公式値 / ゲーム記録から数え直し / 除外) つきで。
 * Cricket を含む季の公式の Leg は使わない (01 の Leg を数え直せなければ値なし)。欠けた勝数を 0 にしない。
 */
export interface PlayerFigure {
  value: number | null;
  /** 3DA・First 9 は投数、Leg は勝ち Leg / Leg。 */
  darts?: number | null;
  won?: number;
  played?: number;
  adoption: MetricAdoption | null;
  /** 保留の理由として本文に出すもの (本人と照合できない投順)。 */
  heldReason?: string;
}

export function playerSeasonFigures(projection: Projection, tournamentId: string, oid: string, original?: readonly SeasonData[]): { avg: PlayerFigure; first9: PlayerFigure; leg: PlayerFigure } {
  const seasonAdoption = projection.adoption.find((entry) => entry.tournamentId === tournamentId) ?? null;
  const line = projection.seasons.find((entry) => entry.tournamentId === tournamentId)?.players.find((entry) => entry.oid === oid)?.line ?? null;
  // Cricket を含む季でも、01 だけのディビジョンの選手の行は公式値のまま残る (投影が行を置き換えない):
  // その選手には季全体の「数え直し / 除外」ではなく、公式値として採用の状態を揃える。
  const untouched = seasonAdoption?.composition === 'mixed' && line !== null && line === original?.find((entry) => entry.tournamentId === tournamentId)?.players.find((entry) => entry.oid === oid)?.line;
  const adoption: SeasonAdoption | null = seasonAdoption && untouched ? { ...seasonAdoption, metrics: { ...seasonAdoption.metrics, legSet: { state: 'official', reason: 'Cricket のないディビジョンのため公式値' } } } : seasonAdoption;
  const used = (group: MetricGroup): boolean => adoption?.metrics[group].state === 'official' || adoption?.metrics[group].state === 'recomputed';
  // 数え直した Leg: 所属側に選手 ID のない投順が残る 01 のゲームがあれば、本人の出場を確認できないので保留 (名前では照合しない)。
  const teamId = projection.seasons.find((entry) => entry.tournamentId === tournamentId)?.players.find((entry) => entry.oid === oid)?.teamId ?? null;
  const unresolved = adoption?.metrics.legSet.state === 'recomputed' && teamId !== null ? (adoption.unresolved?.filter((entry) => entry.teamId === teamId && !entry.oids.includes(oid)).length ?? 0) : 0;
  const legAdoption: MetricAdoption | null = unresolved > 0 ? { state: 'excluded', reason: `投順の選手 ID が欠けていて、出場を確認できない 01 のゲームが${unresolved}件あるため` } : (adoption?.metrics.legSet ?? null);
  const legKnown = unresolved === 0 && used('legSet') && line !== null && line.leg !== null && line.leg > 0 && line.winLeg !== null;
  return {
    avg: { value: used('ppr') && line ? n01Avg3(line) : null, darts: line?.darts ?? null, adoption: adoption?.metrics.ppr ?? null },
    first9: { value: used('first9') && line ? n01First9(line) : null, darts: line?.f9Darts ?? null, adoption: adoption?.metrics.first9 ?? null },
    leg: legKnown ? { value: (line!.winLeg! / line!.leg!) * 100, won: line!.winLeg!, played: line!.leg!, adoption: adoption!.metrics.legSet } : { value: null, adoption: legAdoption, ...(unresolved > 0 ? { heldReason: legAdoption!.reason } : {}) },
  };
}

/**
 * 分析の読み込みを使えない季 (分析の対象外のシーズン・チーム集計の取得失敗など) の公式値: シーズンのゲーム枠の
 * 構成 (`seasonComposition`、分析と同じ判定) で採否を決め、観戦で取得済みの n01 公式の選手行を使う。
 * 01 だけ → すべて公式値。Cricket を含む → 3DA・First 9 は公式値 (n01 は Cricket を別に集計)、Leg は 01 の
 * ゲーム記録で数え直せないので値なし。種別不明 → 値なし。
 */
export function officialPlayerFigures(line: StatLine | null, slots: readonly SlotEvidence[], divisions: readonly number[], division: number | null, cricketPlayed = false): { avg: PlayerFigure; first9: PlayerFigure; leg: PlayerFigure } {
  const bySlots = seasonComposition(slots, division !== null ? [division] : divisions).composition;
  // 枠がすべて 01 でも、実際に Cricket のゲームがあれば (分析の effectiveComposition と同じく) 混在として扱う。
  const composition = bySlots === 'pure01' && cricketPlayed ? 'mixed' : bySlots;
  const official: MetricAdoption = { state: 'official', reason: composition === 'pure01' ? '01 だけのシーズン (ディビジョン)' : 'n01 は Cricket を別の項目で集計するため、得点・投数は 01 のみ' };
  const excluded = (reason: string): MetricAdoption => ({ state: 'excluded', reason });
  if (composition === 'unknown' || !line) {
    const none = excluded(line ? '種別不明のゲーム枠を含むため、公式の通算値を 01 として採用できません' : '公式の選手行がありません');
    return { avg: { value: null, adoption: none }, first9: { value: null, adoption: none }, leg: { value: null, adoption: none } };
  }
  const legKnown = composition === 'pure01' && line.leg !== null && line.leg > 0 && line.winLeg !== null;
  return {
    avg: { value: n01Avg3(line), darts: line.darts, adoption: official },
    first9: { value: n01First9(line), darts: line.f9Darts, adoption: official },
    leg: legKnown ? { value: (line.winLeg! / line.leg!) * 100, won: line.winLeg!, played: line.leg!, adoption: official } : { value: null, adoption: composition === 'pure01' ? official : excluded('公式の Leg には Cricket が含まれ、01 のゲーム記録から数え直せませんでした') },
  };
}
