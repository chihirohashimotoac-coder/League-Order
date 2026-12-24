import { describe, expect, it } from 'vitest';
import { softReset, computeCumulative } from '../cumulative';
import type { CumulativeSeasonInput } from '../cumulative';
import { divisionBase, seasonBases } from '../divisionBase';
import { computeMoneyball } from '../eloEngine';
import type { MoneyballLeagueResult, MoneyballMatchInput } from '../types';
import { play } from './fixtures';

// 期待値はすべて仕様書の数値か手計算 (製品の関数からは作らない)。
const ATDO = 'lg_l3hI_3397';
const TDO = 'lg_3qgW_6619';
const TDA = 'lg_Ev9v_7379';
const ABC = ['Aディビジョン', 'Bディビジョン', 'Cディビジョン'];
/** n01 の TDO 2026/3rd の表記 (2026-12-24 に確認)。 */
const TDO_12 = ['Division SA (木)', 'Division SB (木)', 'Division SC (木)', 'Division AA (水)', 'Division AB (水)', 'Division AC (水)', 'Division AD (火)', 'Division AE (火)', 'Division AF (火)', 'Division BA (月)', 'Division BB (月)', 'Division BC (月)'];
const TDO_12_BASES = [1912.5, 1837.5, 1762.5, 1687.5, 1612.5, 1537.5, 1462.5, 1387.5, 1312.5, 1237.5, 1162.5, 1087.5];

const find = (r: MoneyballLeagueResult, id: string) => r.players.find((p) => p.playerId === id)!;
const games = (a: string, b: string, division: number | null, n = 1, over: Partial<MoneyballMatchInput> = {}): MoneyballMatchInput[] => Array.from({ length: n }, () => play([a], [b], 2, 0, { division, ...over }));
const season = (id: string, matches: MoneyballMatchInput[], over: Partial<CumulativeSeasonInput> = {}): CumulativeSeasonInput => ({
  leagueId: ATDO, tournamentId: id, title: id, teams: [['AAAA', 'Alpha'], ['BBBB', 'Beta']], divisions: ABC, matches, players: [], members: [], ...over,
});

describe('部門の基準レート', () => {
  it.each([
    [1, [1500]],
    [2, [1537.5, 1462.5]],
    [3, [1575, 1500, 1425]],
    [4, [1612.5, 1537.5, 1462.5, 1387.5]],
    [12, TDO_12_BASES],
  ])('%i 部門', (count, bases) => {
    expect(bases.map((_, rank) => divisionBase(count, rank))).toEqual(bases);
  });

  it('ATDO・TDA・TDO の部門名から決まる (曜日・全角・大文字小文字・前後の語の違いは同じもの)', () => {
    expect(seasonBases(ATDO, ABC)).toEqual([1575, 1500, 1425]);
    expect(seasonBases(TDA, ['A division', 'B division', 'C division', 'D division'])).toEqual([1612.5, 1537.5, 1462.5, 1387.5]);
    expect(seasonBases(TDO, TDO_12)).toEqual(TDO_12_BASES);
    expect(seasonBases(TDO, ['SA', 'Division ｓｂ （木）', 'SC Division'])).toEqual([1575, 1500, 1425]);
  });

  it('部門の並び順には依らない', () => {
    expect(seasonBases(ATDO, ['Cディビジョン', 'Aディビジョン', 'Bディビジョン'])).toEqual([1425, 1575, 1500]);
    expect(seasonBases(TDO, [...TDO_12].reverse())).toEqual([...TDO_12_BASES].reverse());
    // 文字列順 (AA, AB, …, SA) や曜日順ではない。
    expect(seasonBases(TDO, [...TDO_12].sort())[0]).toBe(1687.5);
  });

  it('部門数は季ごとに違う: ATDO の 4 部門 (2026 4th)、TDO の 13 部門 (2025/3rd)', () => {
    expect(seasonBases(ATDO, [...ABC, 'Dディビジョン'])).toEqual([1612.5, 1537.5, 1462.5, 1387.5]);
    const thirteen = seasonBases(TDO, [...TDO_12, 'Division BD (月)']);
    expect([thirteen[0], thirteen[6], thirteen[12]]).toEqual([1950, 1500, 1050]);
  });

  it.each([
    ['未知のリーグ', 'lg_Other_0001', ABC],
    ['リーグ不明', null, ABC],
    ['単一部門', ATDO, ['Aディビジョン']],
    ['部門表なし', ATDO, []],
    ['知らない部門が混ざる', ATDO, [...ABC, '入替戦']],
    ['部門名の欠け (n01 の読み取りの代わりの名前)', ATDO, ['Division 1', 'Division 2']],
    ['重複', ATDO, ['Aディビジョン', 'A division', 'Bディビジョン']],
    ['曜日だけが違う並列の部門', TDO, ['Division SA (木)', 'Division SA (水)', 'Division SB (木)']],
    ['同格の並列グループ', ATDO, ['A1', 'A2']],
    ['途中の部門の欠け', ATDO, ['Aディビジョン', 'Cディビジョン']],
    ['別のリーグの部門名', TDO, ['A', 'B', 'C']],
  ])('%s: どの部門の選手も 1500 から', (_name, leagueId, divisions) => {
    const result = computeMoneyball(divisions.length ? divisions.flatMap((_, i) => games(`w${i}`, `l${i}`, i)) : games('w0', 'l0', 0), [], seasonBases(leagueId, divisions));
    for (const p of result.players) expect(p.history[0]).toBe(1500);
  });
});

describe('単季', () => {
  it.each([
    ['シングルス', ['a'], ['b'], 1591, 1559],
    ['ダブルス', ['a', 'b'], ['c', 'd'], 1583, 1567],
    ['ガロン', ['a', 'b', 'c', 'd'], ['e', 'f', 'g', 'h'], 1579, 1571],
  ])('1575 どうしの%s', (_name, won, lost, up, down) => {
    const result = computeMoneyball([play(won, lost, 2, 0, { division: 0 })], [], seasonBases(ATDO, ABC));
    for (const id of won) expect(find(result, id)).toMatchObject({ elo: up, history: [1575, up] });
    for (const id of lost) expect(find(result, id)).toMatchObject({ elo: down, history: [1575, down] });
  });

  it('合計は各選手の基準値の和で、どのゲームも両チームの増減が打ち消し合う', () => {
    const matches = [0, 1, 2].flatMap((d) => [play([`a${d}`, `b${d}`], [`c${d}`, `e${d}`], 2, 1, { division: d }), play([`a${d}`], [`c${d}`], 0, 2, { division: d }), play([`b${d}`], [`e${d}`], 1, 1, { division: d })]);
    const at = (n: number) => computeMoneyball(matches.slice(0, n), [], seasonBases(ATDO, ABC));
    const sum = (r: MoneyballLeagueResult) => r.players.reduce((s, p) => s + p.elo, 0);
    expect(sum(at(9))).toBeCloseTo(4 * 1575 + 4 * 1500 + 4 * 1425, 9);
    for (let n = 1; n <= 9; n += 1) {
      const m = matches[n - 1];
      const delta = (ids: { playerId: string | null }[]) => ids.reduce((s, { playerId }) => s + find(at(n), playerId!).lastDelta, 0);
      expect(delta(m.teamA.players) + delta(m.teamB.players)).toBeCloseTo(0, 9);
    }
  });

  it('所属は使えるゲームだけで決める。部門の分からないゲームは所属を変えない', () => {
    const matches = [...games('a', 'b', 2, 1, { finished: false }), ...games('a', 'b', null), ...games('a', 'b', 0)];
    expect(find(computeMoneyball(matches, [], seasonBases(ATDO, ABC)), 'a').history[0]).toBe(1575);
  });

  it('1 つに決まらない所属 (同じ季に 2 部門、部門表にない部門) は 1500 から', () => {
    const result = computeMoneyball([...games('a', 'b', 0), ...games('a', 'c', 2), ...games('x', 'y', 7), ...games('n', 'm', null)], [], seasonBases(ATDO, ABC));
    expect(['a', 'b', 'c', 'x', 'n'].map((id) => find(result, id).history[0])).toEqual([1500, 1575, 1425, 1500, 1500]);
  });
});

describe('ソフトリセットの式', () => {
  it.each([
    [1516, 1500, 1515.2],
    [1484, 1500, 1484.8],
    [1520, 1575, 1522.75],
    [1650, 1575, 1646.25],
    [1550, 1500, 1547.5],
    [1500, 1425, 1496.25],
    [1700, 1575, 1693.75],
    [1700, 1500, 1690],
  ])('%d → 基準 %d → %d', (elo, base, next) => {
    expect(softReset(elo, base)).toBeCloseTo(next, 9);
  });
  it('2 回続けると 1516 → 1514.44', () => {
    expect(softReset(softReset(1516, 1500), 1500)).toBeCloseTo(1514.44, 9);
  });
});

describe('通算', () => {
  /** 2 季目の最初の点 (リセット後)。 */
  const start = (r: MoneyballLeagueResult, id: string): number => find(r, id).history[find(r, id).seasonBreaks![0]];

  it('残留・昇格・降格: 新しい季の所属の基準値へ 1 回だけ寄せてから、その季の試合を数える', () => {
    // 1 季目: a は A で 1591、u は B で 1516、d は A で 1559 (= b)。
    const s1 = season('s1', [...games('a', 'd', 0), ...games('u', 'v', 1)]);
    const s2 = season('s2', [...games('a', 'u', 0), ...games('d', 'v', 1)]);
    const r = computeCumulative([s1, s2]);
    expect(start(r, 'a')).toBeCloseTo(1575 + 0.95 * 16, 9); // 残留
    expect(start(r, 'u')).toBeCloseTo(1575 - 0.95 * 59, 9); // 昇格 (B 1516 → A)
    expect(start(r, 'd')).toBeCloseTo(1500 + 0.95 * 59, 9); // 降格 (A 1559 → B)
    for (const id of ['a', 'u', 'd', 'v']) {
      const p = find(r, id);
      expect(p).toMatchObject({ matches: 2, seasonBreaks: [2] });
      expect(p.history).toHaveLength(4);
      expect(p.history[3] - p.history[2]).toBeCloseTo(p.lastDelta, 9);
      expect(p.wins + p.losses + p.draws).toBe(2);
    }
    // 終わりの合計 = リセット後の合計 (試合は増減 0)。
    expect(r.players.reduce((s, p) => s + p.elo, 0)).toBeCloseTo(['a', 'u', 'd', 'v'].reduce((s, id) => s + start(r, id), 0), 9);
  });

  it('連続休会は最後に出た季の基準値へ毎季寄せ、復帰した季は復帰先の基準値へ寄せる', () => {
    const others = (id: string) => season(id, games('p', 'q', 0));
    const s1 = season('s1', games('c', 'e', 2)); // c: 1441、基準 1425
    const back = season('s4', games('c', 'q', 1));
    const c = find(computeCumulative([s1, others('s2'), others('s3'), back]), 'c');
    expect(c.history.slice(0, 5)).toEqual([1425, 1441, 1440.2, 1439.44, 1442.468].map((v) => expect.closeTo(v, 9)));
    expect(c.seasonBreaks).toEqual([2, 3, 4]);
    const away = find(computeCumulative([s1, others('s2'), others('s3')]), 'c');
    expect(away.elo).toBeCloseTo(1439.44, 9);
    expect(away).toMatchObject({ matches: 1, wins: 1, lastDelta: 16, lastSeasonId: 's1' });
  });

  it('初参加はリセットせず、その季の所属の基準値から始める', () => {
    const r = computeCumulative([season('s1', games('a', 'b', 0)), season('s2', games('n', 'm', 2))]);
    expect(find(r, 'n')).toMatchObject({ history: [1425, 1441], seasonBreaks: [] });
  });

  it('D と d は季ごとの部門表から: 部門数・並び順が変わっても、その季の基準値を使う', () => {
    const s1 = season('s1', games('a', 'b', 0)); // 3 部門の A: 1575
    const s2 = season('s2', [...games('a', 'b', 3), ...games('n', 'm', 0)], { divisions: ['Dディビジョン', 'Cディビジョン', 'Bディビジョン', 'Aディビジョン'] });
    const r = computeCumulative([s1, s2]);
    expect(start(r, 'a')).toBeCloseTo(1612.5 - 0.95 * 21.5, 9); // 1591 → 4 部門の A
    expect(find(r, 'n').history[0]).toBe(1387.5);
    // s1 が範囲から外れると、a は s2 の初参加として始まる。
    expect(find(computeCumulative([s2]), 'a').history[0]).toBe(1612.5);
  });

  it('対象の 4 季が 1〜4 季から 2〜5 季へ進むと、外れた季の成績は消え、残る季の最初の所属から始まる', () => {
    // a は B → A → A → A → C、相手は毎季別の人。old は 1 季目だけ。
    const five = [1, 0, 0, 0, 2].map((division, i) => season(`s${i + 1}`, [...games('a', `x${i}`, division), ...(i === 0 ? games('old', 'x9', 1) : [])]));
    const before = computeCumulative(five.slice(0, 4));
    const after = computeCumulative(five.slice(1));
    expect(find(before, 'a')).toMatchObject({ matches: 4, wins: 4, seasonBreaks: [2, 4, 6] });
    expect(find(before, 'a').history.slice(0, 3)).toEqual([1500, 1516, expect.closeTo(1518.95, 9)]); // 昇格: 1575 - 0.95 × 59
    expect(find(after, 'a')).toMatchObject({ matches: 4, wins: 4, seasonBreaks: [2, 4, 6] });
    expect(find(after, 'a').history.slice(0, 3)).toEqual([1575, 1591, expect.closeTo(1590.2, 9)]); // 残留: 1575 + 0.95 × 16
    const [end, reset] = find(after, 'a').history.slice(5, 7);
    expect(reset).toBeCloseTo(1425 + 0.95 * (end - 1425), 9); // 降格 (A → C)
    expect(find(before, 'old').elo).toBeCloseTo(1500 + 0.95 ** 3 * 16, 9);
    expect(find(after, 'old')).toBeUndefined();
  });

  it('移籍 (別のチーム・別の部門で oid も変わった同じ人): 履歴を引き継ぎ、移籍先の基準値へ 1 回だけ寄せる', () => {
    const row = (oid: string, name: string, opid: string | null, teamId: string) => ({ oid, opid, name, teamId });
    const s1 = season('s1', [...games('old', 'z', 0), ...games('p', 'q', 2)], { members: [row('old', '岩本 拓馬', '02-0123', 'AAAA'), row('z', 'Z', null, 'BBBB'), row('p', 'P', null, 'AAAA'), row('q', 'Q', null, 'BBBB')] });
    const s2 = season('s2', games('q', 'new', 2), { members: [row('new', '岩本 拓馬', '02-0123', 'BBBB'), row('q', 'Q', null, 'AAAA')] });
    const r = computeCumulative([s1, s2]);
    const moved = find(r, 'new');
    expect(find(r, 'old')).toBeUndefined();
    expect(moved).toMatchObject({ matches: 2, wins: 1, losses: 1, draws: 0, seasonBreaks: [2], teamId: 'Beta', lastSeasonId: 's2' });
    expect(moved.history.slice(0, 3)).toEqual([1575, 1591, expect.closeTo(1582.7, 9)]); // 1425 + 0.95 × 166
    expect(moved.history).toHaveLength(4);
    expect(moved.lastDelta).toBeLessThan(0);
    expect(moved.elo).toBeCloseTo(1582.7 + moved.lastDelta, 9);
    // 相手 q: C の 1409 から残留 (1425 - 0.95 × 16 = 1409.8)。増えた分は moved が減った分と同じ。
    expect(find(r, 'q').elo).toBeCloseTo(1409.8 - moved.lastDelta, 9);
  });

  it('未終了・使えないゲームは、新しい季の所属を決めない', () => {
    const s1 = season('s1', games('a', 'b', 0));
    const s2 = season('s2', [...games('a', 'b', 2, 1, { finished: false }), ...games('a', 'a', 2), ...games('p', 'q', 2)]);
    expect(find(computeCumulative([s1, s2]), 'a').elo).toBeCloseTo(1575 + 0.95 * 16, 9); // 休会と同じ
  });

  it('後の季の所属は、前の季の計算を変えない', () => {
    const s1 = season('s1', games('a', 'b', 0));
    const alone = find(computeCumulative([s1]), 'a').history;
    const moved = find(computeCumulative([s1, season('s2', games('a', 'b', 2))]), 'a').history;
    expect(moved.slice(0, 2)).toEqual(alone);
    expect(alone).toEqual([1575, 1591]);
  });

  it('所属が 1 つに決まらない・序列が分からない季は 1500 へ寄せるだけで、レートは初期化しない', () => {
    const s1 = season('s1', games('a', 'b', 0));
    const both = computeCumulative([s1, season('s2', [...games('a', 'b', 0), ...games('a', 'c', 1)])]);
    expect(start(both, 'a')).toBeCloseTo(1500 + 0.95 * 91, 9);
    expect(start(both, 'b')).toBeCloseTo(1575 - 0.95 * 16, 9);
    const unknown = computeCumulative([s1, season('s2', games('a', 'b', 0), { divisions: ['予選', '決勝'] })]);
    expect(start(unknown, 'a')).toBeCloseTo(1500 + 0.95 * 91, 9);
  });

  it('oid が変わった同じ人は、名寄せした後の所属で 1 回だけリセットする。同名の別人は混ぜない', () => {
    const row = (oid: string, name: string, opid: string | null = null, teamId = 'AAAA') => ({ oid, opid, name, teamId });
    const s1 = season('s1', games('old', 'z', 0), { members: [row('old', '岩本 拓馬', '02-0123'), row('z', 'Z', null, 'BBBB')] });
    const s2 = (opid: string, teamId: string) => season('s2', games('new', 'z', 1), { members: [row('new', '岩本 拓馬', opid, teamId), row('z', 'Z', null, 'BBBB')] });
    const same = computeCumulative([s1, s2('02-0123', 'AAAA')]);
    expect(find(same, 'old')).toBeUndefined();
    expect(find(same, 'new')).toMatchObject({ matches: 2, wins: 2, seasonBreaks: [2] });
    expect(start(same, 'new')).toBeCloseTo(1500 + 0.95 * 91, 9);
    // 会員IDもチームも違う同名の人は、別人として自分の部門から始める。
    const other = computeCumulative([s1, s2('02-9999', 'BBBB')]);
    expect(find(other, 'new').history[0]).toBe(1500);
    expect(find(other, 'old').elo).toBeCloseTo(1575 + 0.95 * 16, 9);
  });
});
