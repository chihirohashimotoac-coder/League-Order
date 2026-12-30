import { describe, expect, it } from 'vitest';
import type { SeasonCommit } from '../domain/types';
import { finalizedOrder, revised } from '../test/seasonFixtures';
import { parseBackup, serialiseBackup } from './backup';
import { DEFAULT_SETTINGS, type Snapshot } from './repository';
import { FORMAT_TEMPLATES, buildSeed, formatFromTemplate } from './seed';
import { createVersion } from '../domain/orders/lifecycle';
import { generateOrder } from '../optimizer/generateOrder';
import { previewScenarios } from '../preview/scenarios';

/**
 * 復元は全置換なので、読み落としたものは無言で消える。欠落・壊れた要素・矛盾は置き換える前に断り、旧版や
 * 観戦だけの正規のファイルはそのまま読む。
 */

type Json = Record<string, unknown>;

/** 書き出したファイルの `data` を `change` で直したもの。 */
function edited(change: (data: Record<string, Json[]> & { settings: Json }) => void, from: Snapshot = buildSeed()): string {
  const file = JSON.parse(serialiseBackup(from));
  change(file.data);
  return JSON.stringify(file);
}

function errorsOf(raw: string): string {
  const result = parseBackup(raw);
  expect(result.ok).toBe(false);
  return result.ok ? '' : result.errors.join('\n');
}

const OPPONENT = { version: 2, generatedAt: 1, matchId: null, matchDate: null, opponentName: '相手', leagueMeanPpr: 50, players: {}, games: {}, orderConfidence: 'LOW', confidence: 'LOW' };

function committed(): Snapshot {
  const seed = buildSeed();
  const player = seed.players[0];
  const order = { ...finalizedOrder(seed, 'ord_1', player.id), seasonApplied: true };
  const commit: SeasonCommit = { id: order.id, teamId: order.teamId, committedVersion: 1, committedAt: 1, appearances: order.versions[0].appearances };
  return {
    ...seed,
    players: seed.players.map((entry) => (entry.id === player.id ? { ...entry, seasonAppearances: 5, seasonAppearancesByKind: { SINGLES: 5 } } : entry)),
    orders: [order],
    seasonCommits: [commit],
  };
}

describe('不完全・破損したファイルは、置き換える前に断る', () => {
  it.each(['teams', 'players', 'formats', 'pairs', 'seasonCommits'])('%s の中の null', (key) => {
    expect(errorsOf(edited((data) => void data[key].push(null as never)))).toContain('壊れ');
  });

  it('チームの配列しかない', () => {
    const raw = edited((data) => {
      for (const key of Object.keys(data)) if (key !== 'teams') delete (data as Json)[key];
    });
    const errors = errorsOf(raw);
    for (const label of ['メンバー', 'フォーマット', 'ペア設定', 'オーダー', '設定']) expect(errors).toContain(label);
  });

  it.each([
    ['選手の ID がない', (data: Record<string, Json[]>) => void delete data.players[0].id],
    ['選手の Rating が文字列', (data: Record<string, Json[]>) => void (data.players[0].rating = '14')],
    ['累計が負', (data: Record<string, Json[]>) => void (data.players[0].seasonAppearances = -1)],
    ['累計が文字列', (data: Record<string, Json[]>) => void (data.players[0].seasonAppearances = '3')],
    ['フォーマットにゲームの配列がない', (data: Record<string, Json[]>) => void delete data.formats[0].games],
    ['ゲームの中の null', (data: Record<string, Json[]>) => void (data.formats[0].games as unknown[]).push(null)],
  ])('%s', (_label, change) => {
    expect(errorsOf(edited(change as never))).not.toBe('');
  });

  it('ID の重複 (後のほうだけが残る)', () => {
    expect(errorsOf(edited((data) => void data.players.push({ ...data.players[0] })))).toContain('重複');
  });

  it.each([
    ['台帳のオーダーがない', (data: Record<string, Json[]>) => void (data.orders = [])],
    ['台帳のオーダーが壊れている', (data: Record<string, Json[]>) => void delete (data.orders[0].input as Json).players],
    ['台帳の版がオーダーにない', (data: Record<string, Json[]>) => void (data.seasonCommits[0].committedVersion = 2)],
    ['台帳とオーダーのチームが違う', (data: Record<string, Json[]>) => void (data.seasonCommits[0].teamId = 'other')],
    ['台帳の回数が版と違う', (data: Record<string, Json[]>) => void ((data.seasonCommits[0].appearances as Json[])[0].count = 9)],
    ['台帳の回数が文字列', (data: Record<string, Json[]>) => void ((data.seasonCommits[0].appearances as Json[])[0].count = '2')],
  ])('%s', (_label, change) => {
    expect(parseBackup(serialiseBackup(committed())).ok).toBe(true);
    expect(errorsOf(edited(change as never, committed()))).toContain('台帳');
  });

  it('版のある (台帳ができた後の) ファイルに、台帳がない', () => {
    expect(errorsOf(edited((data) => void delete (data as Json).seasonCommits, committed()))).toContain('台帳');
  });
});

describe('ゲームのない確定版・必要人数が正しくない確定版', () => {
  /** v1 (10 回) を反映済みで、v2 も確定したオーダー。 */
  function twoVersions(): Snapshot {
    const seed = buildSeed();
    const player = seed.players[0];
    const order = { ...revised(finalizedOrder(seed, 'ord_1', player.id, 10), player.id, 3), seasonApplied: true };
    const commit: SeasonCommit = { id: order.id, teamId: order.teamId, committedVersion: 1, committedAt: 1, appearances: order.versions[0].appearances };
    return {
      ...seed,
      players: seed.players.map((entry) => (entry.id === player.id ? { ...entry, seasonAppearances: 10, seasonAppearancesByKind: { SINGLES: 10 } } : entry)),
      orders: [order],
      seasonCommits: [commit],
    };
  }
  const v2 = (data: Record<string, Json[]>): Json => (data.orders[0].versions as Json[])[1];

  it('そのままなら読める', () => {
    expect(parseBackup(serialiseBackup(twoVersions())).ok).toBe(true);
  });

  it.each([
    ['ゲーム・割り当て・出場記録がすべて空', (data: Record<string, Json[]>) => void Object.assign(v2(data), { games: [], assignments: [], appearances: [] })],
    ['必要人数が 0 (割り当ても空)', (data: Record<string, Json[]>) => {
      for (const game of v2(data).games as Json[]) game.playerCount = 0;
      for (const entry of v2(data).assignments as Json[]) entry.playerIds = [];
      v2(data).appearances = [];
    }],
    ['必要人数が負数', (data: Record<string, Json[]>) => void ((v2(data).games as Json[])[0].playerCount = -1)],
    ['必要人数が小数', (data: Record<string, Json[]>) => void ((v2(data).games as Json[])[0].playerCount = 1.5)],
  ])('%s: 反映済みの累計を減らしうるので、置き換える前に理由を示して断る', (_label, change) => {
    expect(errorsOf(edited(change as never, twoVersions()))).toContain('確定版 v2');
  });

  it('版のない正規の下書き (割り当て前を含む) は、そのまま読む', () => {
    const snapshot = twoVersions();
    const draft = { ...snapshot.orders[0], versions: [], seasonApplied: false };
    const result = parseBackup(serialiseBackup({ ...snapshot, orders: [draft], seasonCommits: [] }));
    expect(result.ok && result.snapshot.orders).toHaveLength(1);
  });

  it.each([
    ['ゲーム・割り当て・出場記録がすべて空', (data: Record<string, Json[]>) => void Object.assign(v2(data), { games: [], assignments: [], appearances: [] }), 'ゲームがありません'],
    ['必要人数が 0', (data: Record<string, Json[]>) => {
      for (const game of v2(data).games as Json[]) game.playerCount = 0;
      for (const entry of v2(data).assignments as Json[]) entry.playerIds = [];
      v2(data).appearances = [];
    }, '必要人数'],
    ['必要人数が小数', (data: Record<string, Json[]>) => void ((v2(data).games as Json[])[0].playerCount = 1.5), '必要人数'],
    ['版が null', (data: Record<string, Json[]>) => void (data.orders[0].versions = [(data.orders[0].versions as Json[])[0], null]), '確定版'],
    ['版の一覧が配列でない', (data: Record<string, Json[]>) => void (data.orders[0].versions = {}), '確定版'],
  ])('台帳が空 (未反映) でも、%sなら、正常な v1 ごとオーダーを落とさず、理由を示して断る', (_label, change, reason) => {
    const errors = errorsOf(edited((data) => {
      (change as (rows: Record<string, Json[]>) => void)(data);
      data.orders[0].seasonApplied = false;
      data.seasonCommits = [];
    }, twoVersions()));
    expect(errors).toContain('確定版');
    expect(errors).toContain(reason);
    expect(errors).toContain(twoVersions().orders[0].title);
  });
});

describe('正規のファイルは読める', () => {
  it('観戦だけ (チーム 0 件) の書き出しが往復する', () => {
    const settings: Snapshot['settings'] = {
      ...DEFAULT_SETTINGS,
      watch: { kind: 'league', id: 'lg_abcd_1234', title: 'リーグ' },
      followed: [{ name: '選手', team: null }],
      me: { league: 'lg_abcd_1234', season: 't_abcd_5678', oid: 'o1', team: null, name: '本人', teamName: null, leagueTitle: 'リーグ', seasonTitle: '春' },
    };
    const only: Snapshot = { teams: [], players: [], formats: [], pairs: [], orders: [], seasonCommits: [], settings };
    const result = parseBackup(serialiseBackup(only));
    expect(result).toEqual({ ok: true, snapshot: only, warnings: [] });
  });

  it('台帳ができる前のファイル (版も台帳もない) は、台帳なしで読む', () => {
    const result = parseBackup(
      edited((data) => {
        delete (data as Json).seasonCommits;
        delete data.orders[0].versions;
      }, committed()),
    );
    expect(result.ok && result.snapshot.seasonCommits).toEqual([]);
    expect(result.ok && result.snapshot.orders[0].versions).toEqual([]);
  });

  it('台帳にある選手が名簿から削除されていても読める', () => {
    const snapshot = committed();
    snapshot.players = snapshot.players.slice(1);
    expect(parseBackup(serialiseBackup(snapshot)).ok).toBe(true);
  });

  it('反映済みの印は台帳に合わせ、件数を知らせる', () => {
    const result = parseBackup(edited((data) => void (data.orders[0].seasonApplied = false), committed()));
    expect(result.ok && result.snapshot.orders[0].seasonApplied).toBe(true);
    expect(result.ok && result.warnings.join()).toContain('1 件');
  });

  it('累計が台帳の合計より少ないときは、直さずに知らせる (手で直した累計かもしれない)', () => {
    const result = parseBackup(edited((data) => void (data.players[0].seasonAppearances = 1), committed()));
    expect(result.ok && result.snapshot.players[0].seasonAppearances).toBe(1);
    expect(result.ok && result.warnings.join()).toContain('累計');
  });
});

describe('設定は、許可した項目を型と範囲を確かめて戻す', () => {
  it('不正な値は既定値にし、知らせる', () => {
    const result = parseBackup(
      edited((data) => {
        data.settings.optimizer = { ...(data.settings.optimizer as Json), timeLimitMs: 'long', beamWidth: -3, fairnessScope: 'forever', nodeLimit: 1e12, unknown: 1 };
        data.settings.customWeights = { ...(data.settings.customWeights as Json), strength: 'x', fairness: 99, unknown: 1 };
        data.settings.extra = { a: 1 };
      }),
    );
    if (!result.ok) throw new Error(result.errors.join());
    expect(result.snapshot.settings.optimizer).toEqual(DEFAULT_SETTINGS.optimizer);
    expect(result.snapshot.settings.customWeights).toEqual({ ...buildSeed().settings.customWeights, strength: DEFAULT_SETTINGS.customWeights.strength, fairness: DEFAULT_SETTINGS.customWeights.fairness });
    expect(result.snapshot.settings).not.toHaveProperty('extra');
    expect(result.warnings.join()).toContain('設定');
  });

  it.each([
    ['フォーマットのゲーム ID の重複', (data: Record<string, Json[]>) => void ((data.formats[0].games as Json[])[1].id = (data.formats[0].games as Json[])[0].id)],
    ['選手の累計がない', (data: Record<string, Json[]>) => void delete data.players[0].seasonAppearances],
    ['選手の累計の内訳がない', (data: Record<string, Json[]>) => void delete data.players[0].seasonAppearancesByKind],
  ])('%s', (_label, change) => {
    expect(errorsOf(edited(change as never))).not.toBe('');
  });

  it('台帳の選手が、名簿では別のチームにいる', () => {
    const raw = edited((data) => {
      data.teams.push({ id: 'team_x', name: 'X', createdAt: 9 });
      data.players[0].teamId = 'team_x';
    }, committed());
    expect(errorsOf(raw)).toContain('台帳');
  });

  const uncommitted = (): Snapshot => ({ ...committed(), seasonCommits: [], orders: committed().orders.map((order) => ({ ...order, seasonApplied: false })) });
  const input = (data: Record<string, Json[]>): Json => data.orders[0].input as Json;
  const solution = (data: Record<string, Json[]>): Json => data.orders[0].solution as Json;
  it.each([
    ['生成の情報 (meta)', (data: Record<string, Json[]>) => void delete solution(data).meta],
    ['生成の情報の名前', (data: Record<string, Json[]>) => void delete (solution(data).meta as Json).label],
    ['評価 (score)', (data: Record<string, Json[]>) => void delete solution(data).score],
    ['指標 (metrics)', (data: Record<string, Json[]>) => void delete solution(data).metrics],
    ['説明 (explanation)', (data: Record<string, Json[]>) => void delete (solution(data).explanation as Json).games],
    ['集計 (tallies)', (data: Record<string, Json[]>) => void delete solution(data).tallies],
    ['警告 (warnings)', (data: Record<string, Json[]>) => void delete solution(data).warnings],
    ['固定 (locks)', (data: Record<string, Json[]>) => void delete input(data).locks],
    ['ペア (pairs)', (data: Record<string, Json[]>) => void delete input(data).pairs],
    ['生成の設定 (settings)', (data: Record<string, Json[]>) => void delete input(data).settings],
    ['ゲーム ID が重複', (data: Record<string, Json[]>) => void (input(data).games as Json[]).push({ ...(input(data).games as Json[])[0] })],
    ['選手 ID が重複', (data: Record<string, Json[]>) => void (input(data).players as Json[]).push({ ...(input(data).players as Json[])[0] })],
    ['対戦情報の中身', (data: Record<string, Json[]>) => void (data.orders[0].match = {})],
    ['警告の中の null', (data: Record<string, Json[]>) => void (solution(data).warnings = [null])],
    ['固定の中の null', (data: Record<string, Json[]>) => void (input(data).locks = [null])],
    ['ペアの中の null', (data: Record<string, Json[]>) => void (input(data).pairs = [null])],
    ['説明の中の null', (data: Record<string, Json[]>) => void ((solution(data).explanation as Json).games = [null])],
    ['出場条件の中身', (data: Record<string, Json[]>) => void delete (input(data).participants as Json[])[0].excludedGameIds],
    ['評価の値', (data: Record<string, Json[]>) => void (solution(data).score = {})],
    ['指標の値', (data: Record<string, Json[]>) => void (solution(data).metrics = {})],
    ['投順の記録の中身', (data: Record<string, Json[]>) => void (solution(data).throwOrder = [{ gameId: 'g1' }])],
    ['勝率の予測の中身', (data: Record<string, Json[]>) => void (solution(data).prediction = {})],
    ['タイトル', (data: Record<string, Json[]>) => void (data.orders[0].title = {})],
    ['ゲームの名前', (data: Record<string, Json[]>) => void ((input(data).games as Json[])[0].name = {})],
    ['集計の回数 (割り当てと合わない)', (data: Record<string, Json[]>) => void (solution(data).tallies = [{ playerId: data.players[0].id, count: 9999, countByKind: {} }])],
    ['集計の、割り当てにいない選手の種目別の回数', (data: Record<string, Json[]>) => void (solution(data).tallies as Json[]).push({ playerId: data.players[3].id, count: 0, countByKind: { SINGLES: 999 }, seasonBefore: 0, seasonTotal: 0, maxConsecutive: 0 })],
    ['選手の適性 (skills)', (data: Record<string, Json[]>) => void delete (input(data).players as Json[])[0].skills],
    ['選手の累計', (data: Record<string, Json[]>) => void delete (input(data).players as Json[])[0].seasonAppearancesByKind],
    ['相手の情報の中身', (data: Record<string, Json[]>) => void (input(data).opponent = {})],
    ['相手のゲームの分布', (data: Record<string, Json[]>) => void (input(data).opponent = { ...OPPONENT, games: { g1: { sides: [] } } })],
    ['相手の情報の選手の中の null', (data: Record<string, Json[]>) => void (input(data).opponent = { ...OPPONENT, players: { x: null } })],
    ['戦力の根拠の中身', (data: Record<string, Json[]>) => void (input(data).strengthBasis = {})],
    ['役割ごとの実績の中身', (data: Record<string, Json[]>) => void (input(data).roleStrength = {})],
    ['結果の割り当て (存在しないゲーム)', (data: Record<string, Json[]>) => void (solution(data).assignments = [{ gameId: 'none', playerIds: [data.players[0].id] }])],
  ])('オーダーに「%s」の欠けや誤りがあれば、開けないものとして除き、件数を知らせる', (_label, change) => {
    const intact = parseBackup(serialiseBackup(uncommitted()));
    expect(intact.ok && intact.snapshot.orders).toHaveLength(1);
    const result = parseBackup(edited(change as never, uncommitted()));
    if (!result.ok) throw new Error(result.errors.join());
    expect(result.snapshot.orders).toEqual([]);
    expect(result.warnings.join()).toContain('オーダー 1 件を読み込みません');
  });

  it.each([
    ['版の対戦情報の中身', (data: Record<string, Json[]>) => void ((data.orders[0].versions as Json[])[0].match = {})],
    ['版の出場回数 (割り当てと合わない)', (data: Record<string, Json[]>) => void (((data.orders[0].versions as Json[])[0].appearances as Json[])[0].count = 9999)],
    ['版の種目別の回数 (割り当てと合わない)', (data: Record<string, Json[]>) => void (((data.orders[0].versions as Json[])[0].appearances as Json[])[0].byKind = { SINGLES: 9999 })],
    ['版の出場者 (割り当てにいない)', (data: Record<string, Json[]>) => void (((data.orders[0].versions as Json[])[0].appearances as Json[]) .push({ playerId: 'x', count: 1, byKind: {} }))],
    ['版の 0 回の出場', (data: Record<string, Json[]>) => void ((data.orders[0].versions as Json[])[0].appearances as Json[]).push({ playerId: data.players[3].id, count: 0, byKind: { SINGLES: 999 } })],
    ['版の対戦情報 (match)', (data: Record<string, Json[]>) => void delete ((data.orders[0].versions as Json[])[0]).match],
    ['版のゲーム (割り当てだけが残る)', (data: Record<string, Json[]>) => {
      const [version] = data.orders[0].versions as Json[];
      version.games = [];
      version.appearances = (version.appearances as Json[]).map((row) => ({ ...row, byKind: {} }));
    }],
    ['版の割り当て (一部のゲームにない)', (data: Record<string, Json[]>) => {
      const [version] = data.orders[0].versions as Json[];
      (version.assignments as Json[]).pop();
      version.appearances = (version.appearances as Json[]).map((row) => ({ ...row, count: 1, byKind: { SINGLES: 1 } }));
    }],
    ['版の割り当ての人数', (data: Record<string, Json[]>) => {
      const [version] = data.orders[0].versions as Json[];
      const extra = data.players[1].id;
      for (const entry of version.assignments as Json[]) (entry.playerIds as unknown[]).push(extra);
      version.appearances = [...(version.appearances as Json[]), { ...(version.appearances as Json[])[0], playerId: extra }];
    }],
    ['版の割り当ての選手 (同じ選手が 2 枠)', (data: Record<string, Json[]>) => {
      const [version] = data.orders[0].versions as Json[];
      for (const game of version.games as Json[]) game.playerCount = 2;
      for (const entry of version.assignments as Json[]) entry.playerIds = [(entry.playerIds as unknown[])[0], (entry.playerIds as unknown[])[0]];
    }],
    ['版の割り当ての選手 (その版の選手にいない)', (data: Record<string, Json[]>) => {
      const [version] = data.orders[0].versions as Json[];
      const [fielded] = (version.assignments as Json[])[0].playerIds as unknown[];
      version.players = (version.players as Json[]).filter((row) => row.id !== fielded);
    }],
    ['版の集計 (tallies)', (data: Record<string, Json[]>) => void delete ((data.orders[0].versions as Json[])[0]).tallies],
  ])('「%s」の欠けや誤りがあれば、確定した履歴を落とさないように、置き換える前に断る', (_label, change) => {
    expect(errorsOf(edited(change as never, uncommitted()))).toContain('確定版 v1');
  });

  it.each(FORMAT_TEMPLATES.map((template) => [template.name, template] as const))('アプリが作って確定したオーダーは、そのまま戻る (%s)', (_name, template) => {
    const seed = buildSeed();
    const team = seed.teams[0];
    const { input: base, ...rest } = finalizedOrder(seed, 'ord_1', seed.players[0].id);
    const input = { ...base, games: formatFromTemplate(template, team.id, 1, 'SOFT').games };
    const result = generateOrder(input, { candidateCount: 1, timeLimitMs: 100 });
    if (!result.ok) throw new Error('生成できません');
    const [solution] = result.candidates;
    const match = { leagueName: '', teamName: team.name, opponentName: '', matchDate: '' };
    const order = { ...rest, input, solution, match, versions: [createVersion(input, solution, match, [], 1)] };
    const parsed = parseBackup(serialiseBackup({ ...seed, orders: [order] }));
    if (!parsed.ok) throw new Error(parsed.errors.join());
    expect(parsed.warnings).toEqual([]);
    expect(parsed.snapshot.orders[0].versions[0].appearances).toEqual(order.versions[0].appearances);
  });

  it('相手の情報があるオーダーと、出場しない選手の 0 回の集計は、そのまま読む', () => {
    const result = parseBackup(edited((data) => {
      input(data).opponent = OPPONENT;
      (solution(data).tallies as Json[]).push({ playerId: data.players[3].id, count: 0, countByKind: { SINGLES: 0 }, seasonBefore: 0, seasonTotal: 0, maxConsecutive: 0 });
    }, uncommitted()));
    if (!result.ok) throw new Error(result.errors.join());
    expect(result.snapshot.orders[0].input.opponent).toEqual(OPPONENT);
  });

  it.each(previewScenarios().map((scenario) => [scenario.id, scenario.input] as const))('相手の情報と投順モデルを使ったオーダーは、そのまま戻る (%s)', (_id, input) => {
    const seed = buildSeed();
    const teamId = seed.teams[0].id;
    const result = generateOrder({ ...input, teamId }, { candidateCount: 1, timeLimitMs: 100 });
    if (!result.ok) throw new Error('生成できません');
    const [solution] = result.candidates;
    const base = finalizedOrder(seed, 'ord_1', seed.players[0].id);
    const parsed = parseBackup(serialiseBackup({ ...seed, orders: [{ ...base, input: { ...input, teamId }, solution, versions: [] }] }));
    if (!parsed.ok) throw new Error(parsed.errors.join());
    expect(parsed.warnings).toEqual([]);
    expect(parsed.snapshot.orders).toHaveLength(1);
  });

  it('対戦情報ができる前のオーダーは、そのまま読む', () => {
    const result = parseBackup(edited((data) => void delete data.orders[0].match, uncommitted()));
    expect(result.ok && result.snapshot.orders).toHaveLength(1);
  });

  it('確定した後に名簿から消した選手と、その日だけの助っ人がいる版は、そのまま読む', () => {
    const seed = buildSeed();
    const guest = { ...seed.players[1], id: 'pl_guest', guest: true };
    const order = finalizedOrder({ ...seed, players: [...seed.players, guest] }, 'ord_1', guest.id);
    const parsed = parseBackup(serialiseBackup({ ...seed, players: seed.players.slice(2), orders: [order] }));
    if (!parsed.ok) throw new Error(parsed.errors.join());
    expect(parsed.snapshot.orders[0].versions).toHaveLength(1);
  });

  it('同じ 2 人のペア設定の重なりは、禁止を優先して 1 件にまとめ、知らせる', () => {
    const seed = buildSeed();
    const [a, b] = seed.players;
    const row = { teamId: a.teamId, pastTogetherCount: 0 };
    const pairs = [
      { ...row, id: 'pr_1', a: a.id, b: b.id, affinity: 'FORBIDDEN' as const },
      { ...row, id: 'pr_2', a: b.id, b: a.id, affinity: 'GOOD' as const },
    ];
    const result = parseBackup(serialiseBackup({ ...seed, pairs }));
    if (!result.ok) throw new Error(result.errors.join());
    expect(result.snapshot.pairs.map((pair) => pair.affinity)).toEqual(['FORBIDDEN']);
    expect(result.warnings.join()).toContain('ペア設定');
  });
});
