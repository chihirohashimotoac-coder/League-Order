import { describe, expect, it } from 'vitest';
import { softReset, computeCumulative } from '../cumulative';
import type { CumulativeSeasonInput } from '../cumulative';
import type { MoneyballMatchInput, PlayerBaseStats } from '../types';
import { play } from './fixtures';

const season = (id: string, matches: MoneyballMatchInput[], over: Partial<CumulativeSeasonInput> = {}): CumulativeSeasonInput => ({
  leagueId: 'lg', // 序列の分からないリーグ: 全部門が基準 1500
  tournamentId: id,
  title: `2026 ATDO DARTS LEAGUE ${id}`,
  teams: [['AAAA', 'Alpha'], ['BBBB', 'Beta']],
  divisions: ['Aディビジョン', 'Bディビジョン'],
  matches,
  players: [],
  members: [],
  ...over,
});
/** 同じ 2 人が n ゲーム (勝者は交互にせず a 側)。 */
const games = (a: string, b: string, n: number, division = 0, legs: [number, number] = [2, 0]): MoneyballMatchInput[] =>
  Array.from({ length: n }, () => play([a], [b], legs[0], legs[1], { division }));
const stat = (id: string, value: number): PlayerBaseStats => ({ playerId: id, name: id.toUpperCase(), compositeStatsValue: value });
const total = (r: ReturnType<typeof computeCumulative>): number => r.players.reduce((sum, p) => sum + p.elo, 0);
const find = (r: ReturnType<typeof computeCumulative>, id: string) => r.players.find((p) => p.playerId === id)!;

describe('選手の同一性と最終所属', () => {
  it('oid のない参加者がいるゲームは通算に使わない (別シーズンの同名の別人を混ぜない)', () => {
    const anonymous = (n: number, division: number): MoneyballMatchInput[] => games('', 'b', n, division).map((m) => ({ ...m, teamA: { ...m.teamA, players: [{ playerId: null, name: '同名 太郎' }] } }));
    const result = computeCumulative([season('s1', anonymous(3, 0)), season('s2', anonymous(3, 1))]);
    expect(result.players.some((p) => p.name === '同名 太郎')).toBe(false);
    expect(result.skipped.unidentified_player).toBe(6);
    expect(result.cumulative?.bridgePlayers).toBe(0);
  });

  it('最後に出たゲームの部門が分からないときは、以前の部門を残さず不明にする', () => {
    const result = computeCumulative([season('s1', games('a', 'b', 1, 0)), season('s2', games('a', 'b', 1, 0).map((m) => ({ ...m, division: null })))]);
    expect(find(result, 'a').division).toBeNull();
    expect(find(result, 'a').lastSeasonId).toBe('s2');
  });
});

describe('最終所属が不明な選手', () => {
  it('非連結のときも、部門が不明な選手を以前の部門の百分位に入れない', () => {
    const only = computeCumulative([season('s1', [...games('a', 'b', 6, 0), ...games('c', 'd', 6, 0)]), season('s2', games('a', 'b', 6, 0).map((m) => ({ ...m, division: null })))]);
    expect(find(only, 'a').division).toBeNull();
    expect(find(only, 'c').division).toBe(0);
  });
});

describe('ソフトリセット', () => {
  it('1500 との差を 95 % にする', () => {
    expect(softReset(1516, 1500)).toBeCloseTo(1515.2, 9);
    expect(softReset(1484, 1500)).toBeCloseTo(1484.8, 9);
    expect(softReset(1500, 1500)).toBe(1500);
  });

  it('休会した選手にも毎シーズンの切れ目で適用し、全員の合計は選手数×1500のまま', () => {
    const result = computeCumulative([season('s1', games('a', 'b', 1)), season('s2', games('c', 'd', 1)), season('s3', games('c', 'd', 1))]);
    // a は s2・s3 を休んだので、2 回リセットされる: 16 → 15.2 → 14.44。
    expect(find(result, 'a').elo).toBeCloseTo(1514.44, 9);
    expect(find(result, 'b').elo).toBeCloseTo(1485.56, 9);
    expect(find(result, 'a').matches).toBe(1);
    expect(result.players).toHaveLength(4);
    expect(Math.abs(total(result) - result.players.length * 1500)).toBeLessThan(1e-9);
  });

  it('シングルス・ダブルス・ガロンが混ざり、4 シーズン続いても合計が崩れない', () => {
    let seed = 7;
    const next = (n: number): number => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    const ids = Array.from({ length: 16 }, (_, i) => `p${i}`);
    const seasons = ['s1', 's2', 's3', 's4'].map((id, s) => {
      const pool = ids.slice(s * 2, s * 2 + 12);
      const matches = Array.from({ length: 60 }, () => {
        const size = [1, 2, 4][next(3)];
        const picked = [...pool].sort(() => next(3) - 1).slice(0, size * 2);
        return play(picked.slice(0, size), picked.slice(size), next(3), next(3));
      });
      return season(id, matches);
    });
    const result = computeCumulative(seasons);
    expect(Math.abs(total(result) - result.players.length * 1500)).toBeLessThan(1e-9);
  });
});

describe('シーズンをまたぐ選手の識別と並び', () => {
  it('oid が同じなら名前が変わっても同じ選手 (表記の違う別人にしない)', () => {
    const renamed = play(['a'], ['b'], 2, 0);
    renamed.teamA.players[0].name = '鈴木 啓太郎(助っ人)';
    const result = computeCumulative([season('s1', games('a', 'b', 1)), season('s2', [renamed])]);
    expect(result.players.filter((p) => p.playerId === 'a')).toHaveLength(1);
    expect(find(result, 'a').matches).toBe(2);
    expect(find(result, 'a').name).toBe('鈴木 啓太郎(助っ人)');
  });

  it('oid が違えば同姓同名でも別人として数える', () => {
    const other = play(['z'], ['b'], 2, 0);
    other.teamA.players[0].name = 'A';
    const result = computeCumulative([season('s1', games('a', 'b', 1)), season('s2', [other])]);
    expect(result.players.filter((p) => p.name === 'A')).toHaveLength(2);
  });

  it('同じ開始時刻でも matchId 順で決まり、入力の順序に依らない', () => {
    const base = games('a', 'b', 3);
    const tied = base.map((m, i) => ({ ...m, startTimeMs: 1_800_000_000_000, matchId: `x${3 - i}` }));
    const flip = [...tied].reverse();
    const one = computeCumulative([season('s1', tied)]);
    const two = computeCumulative([season('s1', flip)]);
    expect(two.players.map((p) => [p.key, p.elo, p.history])).toEqual(one.players.map((p) => [p.key, p.elo, p.history]));
  });

  it('休会した選手は最後に出たシーズン・チーム・ディビジョンと、境界の位置を持つ', () => {
    const result = computeCumulative([season('s1', games('a', 'b', 1)), season('s2', games('c', 'd', 1, 1))]);
    const a = find(result, 'a');
    expect(a.lastSeasonId).toBe('s1');
    expect(a.lastSeasonTitle).toContain('s1');
    expect(a.teamId).toBe('Alpha');
    expect(a.lastTeamId).toBe('AAAA');
    expect(result.cumulative!.divisions[a.division!]).toBe('Aディビジョン');
    // 履歴: 初期値、1 ゲーム後、2 季目に入るときのリセット後。
    expect(a.history).toHaveLength(3);
    expect(a.seasonBreaks).toEqual([2]);
    expect(find(result, 'c').lastSeasonId).toBe('s2');
    expect(find(result, 'c').seasonBreaks).toEqual([]);
  });
});

describe('ディビジョンの連結', () => {
  const base = (): CumulativeSeasonInput => season('s1', [...games('a1', 'a2', 6, 0), ...games('b1', 'b2', 6, 1)]);

  it('橋渡しの選手 (両方で規定のゲーム数) がいれば 1 つの連結成分', () => {
    const moved = season('s2', [...games('a1', 'a2', 1, 0), ...games('a1', 'b1', 3, 1)]);
    const result = computeCumulative([base(), moved]);
    expect(result.cumulative).toMatchObject({ connected: true, components: 1, bridgePlayers: 1 });
  });

  it('橋渡しが規定のゲーム数に満たなければ、つながっていない', () => {
    const thin = season('s2', [...games('a1', 'a2', 1, 0), ...games('a1', 'b1', 2, 1)]);
    const result = computeCumulative([base(), thin]);
    expect(result.cumulative).toMatchObject({ connected: false, components: 2, bridgePlayers: 0 });
  });

  it('孤立したディビジョンがあるうちは別ディビジョンどうしが比べられない: 3 つのうち 2 つだけつながる', () => {
    const three = season('s1', [...games('a1', 'a2', 3, 0), ...games('b1', 'b2', 3, 1), ...games('c1', 'c2', 3, 2), ...games('a1', 'b1', 3, 1)], { divisions: ['A', 'B', 'C'] });
    expect(computeCumulative([three]).cumulative).toMatchObject({ connected: false, components: 2 });
  });

  it('どのシーズンも部門が 1 つなら、部門名が季ごとに違っても 1 つの部門として扱う (名前は新しい季のもの)', () => {
    const s1 = season('s1', games('a1', 'a2', 3, 0), { divisions: ['2025 リーグ'] });
    const s2 = season('s2', games('a1', 'a2', 3, 0), { divisions: ['2026 リーグ'] });
    expect(computeCumulative([s1, s2]).cumulative).toMatchObject({ divisions: ['2026 リーグ'], connected: true, components: 1 });
  });

  it.each([
    ['一部', ['Aディビジョン']],
    ['全部', []],
  ])('ディビジョン表の%sが欠けたシーズンがあれば、つながっているとはみなさない', (_name, divisions) => {
    const result = computeCumulative([season('s1', [...games('a', 'b', 3, 0), ...games('c', 'd', 3, 1)], { divisions })]);
    expect(result.cumulative?.connected).toBe(false);
  });

  it('ディビジョンの表記は全角・前後の空白の違いを同じものとして扱う', () => {
    const s1 = season('s1', games('a1', 'a2', 3, 0), { divisions: ['Ａディビジョン'] });
    const s2 = season('s2', games('a1', 'a2', 3, 0), { divisions: [' Aディビジョン '] });
    expect(computeCumulative([s1, s2]).cumulative!.divisions).toHaveLength(1);
  });

  it('連結のとき、勝負強さの母集団はリーグ全体 (連結でなければ各ディビジョン)', () => {
    const stats = (ids: string[]): PlayerBaseStats[] => ids.map((id, i) => stat(id, 60 + i));
    const s1 = (): CumulativeSeasonInput => season('s1', [...games('a1', 'a2', 6, 0), ...games('b1', 'b2', 6, 1)], { players: stats(['a1', 'a2', 'b1', 'b2']) });
    // 各ディビジョンの規定試合数以上の選手が 2 人: どちらの母集団でも勝負強さは出る。
    expect(find(computeCumulative([s1()]), 'a1').overperformance).not.toBeNull();
    // a1・b1 だけが規定試合数以上 (相手は毎回別の選手): 連結していなければ母集団が 1 人で出ない。
    const alone = (id: string, division: number): MoneyballMatchInput[] => ['1', '2', '3'].flatMap((n) => games(id, `${id}-${n}`, 2, division));
    const sparse = [...alone('a1', 0), ...alone('b1', 1)];
    const apart = computeCumulative([season('s1', sparse, { players: stats(['a1', 'b1']) })]);
    expect(apart.cumulative!.connected).toBe(false);
    expect(find(apart, 'a1').overperformance).toBeNull();
    // x が両方のディビジョンで 3 ゲームずつ: つながる → 母集団はリーグ全体になり、a1 にも値が付く。
    const bridged = season('s1', [...sparse, ...games('x', 'a1', 3, 0, [0, 2]), ...games('x', 'b1', 3, 1, [0, 2])], { players: stats(['a1', 'b1', 'x']) });
    const wide = computeCumulative([bridged]);
    expect(wide.cumulative!.connected).toBe(true);
    expect(find(wide, 'a1').overperformance).not.toBeNull();
  });

  it('ディビジョン別の平均 Elo は、最新シーズンに出た規定試合数以上の選手の、最後のディビジョンごと', () => {
    const s2 = season('s2', [...games('a1', 'a2', 6, 0), ...games('b1', 'b2', 6, 1), ...games('a1', 'b1', 3, 1)]);
    const result = computeCumulative([base(), s2]);
    const info = result.cumulative!;
    expect(info.connected).toBe(true);
    for (const { division, average, players } of info.divisionAverages) {
      const members = result.players.filter((p) => p.lastSeasonId === 's2' && p.division === division && p.matches >= 5);
      expect(players).toBe(members.length);
      expect(average).toBeCloseTo(members.reduce((sum, p) => sum + p.elo, 0) / members.length, 9);
    }
  });
});

describe('勝負強さの基準 3DA', () => {
  const seasons = (): CumulativeSeasonInput[] => [
    season('s1', [...games('p', 'q', 4), ...games('r', 'q', 1)], { players: [stat('p', 60), stat('q', 50), stat('r', 70)] }),
    season('s2', games('p', 'q', 1), { players: [stat('p', 80), stat('q', 50)] }),
  ];
  it('既定は、シーズンの出場ゲーム数での加重平均 (最新シーズンに出ていない選手にも値がある)', () => {
    const result = computeCumulative(seasons(), 'weighted');
    expect(find(result, 'p').statsValue).toBeCloseTo((60 * 4 + 80) / 5, 9);
    expect(find(result, 'r').statsValue).toBe(70);
    expect(result.cumulative!.baseline).toBe('weighted');
  });
  it('最新シーズンだけにすると、出ていない選手は値なし', () => {
    const result = computeCumulative(seasons(), 'latest');
    expect(find(result, 'p').statsValue).toBe(80);
    expect(find(result, 'r').statsValue).toBeNull();
  });
});

describe('シーズンで oid が変わった同じ人 (分析画面と同じ照合)', () => {
  const row = (oid: string, name: string, opid: string | null = null, teamId = 'AAAA') => ({ oid, opid, name, teamId });
  const two = (first: ReturnType<typeof row>, second: ReturnType<typeof row>, over: Partial<CumulativeSeasonInput> = {}) =>
    computeCumulative([
      season('s1', games(first.oid, 'z', 1), { members: [first, row('z', 'Z', null, 'BBBB')] }),
      season('s2', games(second.oid, 'z', 1), { members: [second, row('z', 'Z', null, 'BBBB')], ...over }),
    ]);
  const ids = (r: ReturnType<typeof computeCumulative>) => r.players.map((p) => p.playerId).filter((id) => id !== 'z').sort();

  it('会員ID (opid) が同じなら 1 人にまとめ、oid は新しいほう', () => {
    const r = two(row('old', '岩本 拓馬', '02-0123'), row('new', '岩本　拓馬', '02-0123'));
    expect(ids(r)).toEqual(['new']);
    expect(find(r, 'new').matches).toBe(2);
    expect(find(r, 'new').history).toHaveLength(4);
  });

  it('会員IDがなければ、同じチーム・同じ氏名・隣り合う季で 1 人 (助っ人の表記は見ない)', () => {
    expect(ids(two(row('old', '堤　由貴雄【助っ人】'), row('new', '堤由貴雄')))).toEqual(['new']);
    expect(ids(two(row('old', '駒田 寛'), row('new', '駒田　寛（助っ人）')))).toEqual(['new']);
  });

  it('氏名・チームが違う、または名簿を読めていない季は、まとめない', () => {
    expect(ids(two(row('old', '篠原 和寿', '02-0107'), row('new', '大重 久', '02-0107')))).toEqual(['new', 'old']);
    // 付記だけの名前は、付記を除くと空になるので一致させない。
    expect(ids(two(row('old', '【助っ人】'), row('new', '（助っ人）')))).toEqual(['new', 'old']);
    expect(ids(two(row('old', '重里 恵一郎'), row('new', '重里 恵一郎', null, 'BBBB')))).toEqual(['new', 'old']);
    expect(ids(two(row('old', '岩本 拓馬', '02-0123'), row('new', '岩本 拓馬', '02-0123'), { members: null }))).toEqual(['new', 'old']);
  });

  it('同じ季に両方の oid が出場していれば、まとめない', () => {
    const r = two(row('old', '福本 剛', '02-0056'), row('new', '福本 剛', '02-0056'), { matches: [...games('new', 'z', 1), ...games('old', 'z', 1)] });
    expect(ids(r)).toEqual(['new', 'old']);
  });

  it('姓が違えば、会員IDが同じでもまとめない (使い回しと区別できない)', () => {
    expect(ids(two(row('old', '田中 健', '02-0001'), row('new', '佐藤 健', '02-0001')))).toEqual(['new', 'old']);
    expect(ids(two(row('old', '【助っ人】'), row('new', '【助っ人】')))).toEqual(['new', 'old']);
  });

  it('同じ季の成績と名簿で付記の有無だけが違っても、会員IDは 1 人のもの', () => {
    const r = computeCumulative([
      season('s1', games('old', 'z', 1), { members: [row('old', '堤由貴雄【助っ人】', '02-0167'), row('old', '堤由貴雄', '02-0167')] }),
      season('s2', games('new', 'z', 1), { members: [row('new', '堤由貴雄', '02-0167', 'BBBB')] }),
    ]);
    expect(ids(r)).toEqual(['new']);
  });

  it('代表の oid は、最新の季に出場したほう (名簿に残るだけの古い oid にしない)', () => {
    const me = (oid: string) => row(oid, '岩本 拓馬', '02-0123');
    const r = computeCumulative([
      season('s1', games('old', 'z', 1), { members: [me('old')] }),
      season('s2', games('new', 'z', 1), { members: [me('new')] }),
      season('s3', games('new', 'z', 1), { members: [me('old'), me('new')] }),
    ]);
    expect(ids(r)).toEqual(['new']);
  });

  it('全角の角括弧の付記も無視し、未終了のゲームに名前があるだけの oid は出場に数えない', () => {
    expect(ids(two(row('old', '堤由貴雄［助っ人］'), row('new', '堤由貴雄')))).toEqual(['new']);
    const r = two(row('old', '岩本 拓馬', '02-0123'), row('new', '岩本 拓馬', '02-0123'), { matches: [...games('new', 'z', 1), ...games('old', 'z', 1).map((m) => ({ ...m, finished: false }))] });
    expect(ids(r)).toEqual(['new']);
  });
});
