import { describe, expect, it, vi } from 'vitest';
import { MatchesApi } from './api';
import type { AnalyticsOperation, AnalyticsTransport } from '../analytics/api/readApi';
import { RequestGovernor } from './governor';
import { LIGHT_LEAGUE_LIST_PARAMS, LIGHT_LEAGUE_STALE_MS, ONLINE_LIST_PARAMS, appendPage, isLightLeagueRow, isLiveLightLeague, isStandaloneRow, lastActivity, mayHaveMore, mergeLightLeague, onlineCards, parseLeaguePage, parseLightLeaguePage, parseOnlinePage, parseTournamentPage } from './browse';
import { parseGameRows } from './parse';
import { BROWSE_NOW_MS, LIGHT_A_ID, LIGHT_B_ID, LIGHT_C_ID, LIGHT_LONG_ID, LIGHT_LONG_MID, LIGHT_STALE_ID, LIGHT_STALE_MID, ONLINE_MID, RELAY_LOOKALIKE_MID, browseLeagueRows, browseOnlineRows, browseReply, browseTournamentRows, lightMid } from '../../test/n01/browse';

/**
 * 観戦の「n01オンライン・n01トーナメント・n01リーグ」: 取得条件 (公式の初期表示と同じ対象・順)、
 * 応答の読み取り、単独の試合の分類、ページを重ねたときの順序と重複。
 */

function apiOf(reply: (operation: string, params: Record<string, string>) => unknown) {
  const calls: { operation: AnalyticsOperation; params: Record<string, string> }[] = [];
  const transport: AnalyticsTransport = {
    request: async (operation, params) => {
      calls.push({ operation, params });
      return reply(operation, params);
    },
  };
  return { api: new MatchesApi({ transport, governor: new RequestGovernor(100_000), pollPerMinute: 100_000 }), calls };
}

describe('取得条件', () => {
  it('n01トーナメント: 更新の新しい順・リーグ配下を除く・準備中〜終了、30 件ずつ。検索語は前後の空白を除いて足す', async () => {
    const { api, calls } = apiOf((operation, params) => browseReply(operation, params));
    await api.browseTournaments();
    await api.browseTournaments({ keyword: '  Weekly  ', skip: 30 });
    expect(calls[0]).toEqual({
      operation: 'tournament/list',
      params: { sort: 'updateTime', order: 'desc', count: '30', league__ne: '1', status__in: '10,20,25,30,40', fields: 'tdid,title,status,lgid,t_date,updateTime' },
    });
    expect(calls[1].params).toMatchObject({ keyword: 'Weekly', skip: '30', sort: 'updateTime', league__ne: '1' });
  });

  it('n01リーグ: 更新の新しい順に 30 件ずつ', async () => {
    const { api, calls } = apiOf((operation, params) => browseReply(operation, params));
    await api.browseLeagues();
    expect(calls[0]).toEqual({ operation: 'league/list', params: { sort: 'updateTime', order: 'desc', count: '30', fields: 'lgid,title,updateTime' } });
  });

  it('n01オンライン: 進行中のうち tdid・relayMode の無い試合 (__exists=0。false は n01 で効かない)、開始の新しい順', async () => {
    const { api, calls } = apiOf((operation, params) => browseReply(operation, params));
    await api.browseOnline({ skip: 100 });
    expect(calls[0].operation).toBe('match/list');
    expect(calls[0].params).toMatchObject({ live: '1', endMatch: '0', tdid__exists: '0', relayMode__exists: '0', sort: 'startTime', order: 'desc', count: '100', skip: '100' });
    // 応答の行を確かめるため、識別子と relayMode を返させる。
    expect(calls[0].params.fields.split(',')).toEqual(expect.arrayContaining(['tdid', 'tmid', 'schid', 'relayMode']));
  });

  it('n01 のエラー (result < 0) は取得失敗として伝わる (0 件にしない)', async () => {
    const { api } = apiOf((operation, params) => browseReply(operation, params, { fail: { tournament: true, league: true, online: true } }));
    await expect(api.browseTournaments()).rejects.toMatchObject({ kind: 'schema' });
    await expect(api.browseLeagues()).rejects.toMatchObject({ kind: 'schema' });
    await expect(api.browseOnline()).rejects.toMatchObject({ kind: 'schema' });
  });
});

describe('応答の読み取り', () => {
  it('トーナメント: n01 の並びのまま。開催日時 0 は未登録、lgid のある大会も残す、名前は元の title', () => {
    const raw = browseTournamentRows(12);
    const page = parseTournamentPage({ result: 0, list: [...raw, { title: 'no id' }, 'x'] });
    expect(page.items.map((item) => item.tdid)).toEqual(raw.map((row) => row.tdid));
    expect(page.rows).toBe(14);
    expect(page.unreadable).toBe(2);
    expect(page.items[0]).toMatchObject({ title: 'Sample Open メンズシングルス', leagueId: 'lg_Jdo0_0001', status: 30 });
    expect(page.items[2].date).toBeNull();
    expect(page.items[1].date).toBe(raw[1].t_date);
    expect(page.items[3].leagueId).toBe('lg_Brw0_0003');
    // 同じ名前でも ID が違えば別の行。
    expect(page.items.filter((item) => item.title === 'Weekly Cup').map((item) => item.tdid)).toHaveLength(2);
  });

  it('リーグ: 団体単位の lgid と名前、更新時刻', () => {
    const page = parseLeaguePage({ result: 0, list: browseLeagueRows(6) });
    expect(page.items.map((item) => item.title)).toEqual(['ATDO', 'Žemberovce 2026', '新潟DOリーグ', '東京ダーツオーガニゼイション【TDO / Tokyo Darts Organization】', 'ONLINE BATTLE', 'ЗАДХ, ОНЧ ДАРТС клуб, Анхдугаар ДАРТС ЛИГ I тэмцээн']);
  });

  it('オンライン: 大会・リーグ・カード・中継の識別子がある行は掲載しない', () => {
    const page = parseOnlinePage({ result: 0, list: browseOnlineRows() });
    expect(page.items.map((row) => row.mid)).toEqual(['Onl0Demo_1799999990000', 'Onl1Demo_1799999900000', 'Onl2Demo_1799999600000', 'Onl3Demo_1799999500000']);
    expect(page.excluded).toBe(2);
    expect(page.rows).toBe(6);
    expect(page.items[1].matchType).toBe('cricket');
  });

  it('単独の試合の判定: 空の識別子は無いのと同じ、relayMode は値にかかわらず中継', () => {
    expect(isStandaloneRow({ mid: 'a', schid: '', tmid: null })).toBe(true);
    expect(isStandaloneRow({ mid: 'a', relayMode: 0 })).toBe(false);
    // セット戦 (scid だけ) は単独の試合。中継は relayMode で除く。
    expect(isStandaloneRow({ mid: 'a', scid: 'scid_x' })).toBe(true);
    expect(isStandaloneRow({ mid: 'a', scid: 'scid_x', relayMode: 1 })).toBe(false);
    expect(isStandaloneRow({ mid: 'a', tmid: 't_x_1_t_0_a_b' })).toBe(false);
    expect(isStandaloneRow({ mid: 'a', lgid: 'lg_x_1' })).toBe(false);
    expect(isStandaloneRow({ mid: 'a', tdid: 't_x_1' })).toBe(false);
    expect(isStandaloneRow(null)).toBe(false);
  });
});

describe('ページの結合', () => {
  it('n01 の並びを保ち、ページの間に動いた行 (同じ ID) は最初の位置に残す', () => {
    const rows = browseTournamentRows();
    const first = parseTournamentPage(browseReply('tournament/list', { sort: 'updateTime', order: 'desc', count: '30', league__ne: '1' })).items;
    const second = parseTournamentPage(browseReply('tournament/list', { sort: 'updateTime', order: 'desc', count: '30', league__ne: '1', skip: '30' })).items;
    expect(second[0].tdid).toBe(first[29].tdid);
    const merged = appendPage(first, second, (item) => item.tdid);
    expect(merged.duplicates).toBe(1);
    expect(merged.items.map((item) => item.tdid)).toEqual(rows.map((row) => row.tdid));
  });

  it('次ページの有無は 1 ページを満たしたかで判断する (全体の件数は n01 から取れない)', () => {
    expect(mayHaveMore(30, 30)).toBe(true);
    expect(mayHaveMore(16, 30)).toBe(false);
    expect(mayHaveMore(0, 30)).toBe(false);
  });
});

describe('オンラインのカード (Light League・セット戦)', () => {
  const online = () => parseOnlinePage(browseReply('match/list', { ...ONLINE_LIST_PARAMS })).items;
  const relay = (game?: number) => parseLightLeaguePage(browseReply('match/list', { ...LIGHT_LEAGUE_LIST_PARAMS }, { lightLeague: game }), BROWSE_NOW_MS);
  const cardsOf = (game?: number) => onlineCards(mergeLightLeague(online(), relay(game).items, false));

  it('取得条件: 進行中・中継・大会なしを開始の新しい順に 100 件、1 ページだけ。llgid・currentSet を読む', async () => {
    const { api, calls } = apiOf((operation, params) => browseReply(operation, params, { lightLeague: 2 }));
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(BROWSE_NOW_MS);
    const page = await api.browseLightLeague().finally(() => vi.useRealTimers());
    expect(calls[0].params).toMatchObject({ live: '1', endMatch: '0', relayMode: '1', tdid__exists: '0', sort: 'startTime', order: 'desc', count: '100' });
    expect(calls[0].params.fields.split(',')).toEqual(expect.arrayContaining(['scid', 'relayMode', 'currentSet', 'llgid', 'title']));
    expect(calls[0].params).not.toHaveProperty('skip');
    expect(page.full).toBe(false);
    // llgid の無い中継 (タイトルだけ Light League のものを含む) は除く。
    expect(page.items.map((row) => row.mid)).not.toContain(RELAY_LOOKALIKE_MID);
    expect(page.items.every((row) => row.llgid && row.scid)).toBe(true);
    // 更新の止まった行は、取得した時点で除く (結合・集約より前)。
    expect(page.items.map((row) => row.mid)).not.toContain(LIGHT_STALE_MID);
    expect(page.items.map((row) => row.mid)).toContain(LIGHT_LONG_MID);
  });

  it('同じ llgid は最初の位置の 1 枚にまとめ、currentSet の最も進んだゲームを出す。通常の試合との相対順は開始の新しい順', () => {
    const cards = cardsOf(2);
    expect(cards.map((card) => card.key)).toEqual([ONLINE_MID, `llgid:${LIGHT_A_ID}`, 'Onl1Demo_1799999900000', `llgid:${LIGHT_B_ID}`, 'Onl2Demo_1799999600000', 'Onl3Demo_1799999500000', `llgid:${LIGHT_C_ID}`, `llgid:${LIGHT_LONG_ID}`]);
    expect(cards[1]).toMatchObject({ lightLeague: true, gameName: 'ダブルス2' });
    expect(cards[1].row.mid).toBe(lightMid('A', 2));
    expect(cards[0]).toMatchObject({ lightLeague: false, gameName: '' });
  });

  it('表示名が同じでも llgid が違えば別のカード', () => {
    const cards = cardsOf(2).filter((card) => card.row.sides[0].name === 'Alpha Darts');
    expect(cards.map((card) => card.key)).toEqual([`llgid:${LIGHT_A_ID}`, `llgid:${LIGHT_C_ID}`]);
  });

  it('ゲームが切り替わってもカードは同じキーの 1 枚で、ゲーム名と開く mid が変わる', () => {
    const cards = cardsOf(3);
    const a = cards.filter((card) => card.key === `llgid:${LIGHT_A_ID}`);
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ gameName: 'ダブルス3' });
    expect(a[0].row.mid).toBe(lightMid('A', 3));
    expect(cards).toHaveLength(8);
  });

  it('Light League は llgid と scid の両方がある行だけ。タイトルの接頭辞では決めない。終了した行は進行中として出さない', () => {
    const sides = [{ name: 'A' }, { name: 'B' }];
    const rows = parseGameRows({
      result: 0,
      list: [
        { mid: 'x1', scid: 's1', llgid: 'L1', currentSet: 1, title: '【Light League】R1 A vs B ダブルス1', startTime: 20, statsData: sides },
        { mid: 'x2', scid: 's1', llgid: 'L1', currentSet: 2, title: '【Light League】R1 A vs B ダブルス2', startTime: 10, statsData: sides },
        { mid: 'x3', scid: 's1', llgid: 'L1', currentSet: 3, title: '【Light League】R1 A vs B ダブルス3', startTime: 30, endMatch: 1, statsData: sides },
        { mid: 'y1', scid: 's2', title: '【Light League】R1 C vs D シングルス1', startTime: 5, statsData: sides },
        { mid: 'z1', llgid: 'L9', title: 'no scid', startTime: 1, statsData: sides },
      ],
    }).games;
    expect(onlineCards(rows).map((card) => [card.key, card.row.mid, card.lightLeague, card.gameName])).toEqual([
      ['llgid:L1', 'x2', true, 'ダブルス2'],
      ['scid:s2', 'y1', false, 'シングルス1'],
      ['z1', 'z1', false, ''],
    ]);
    expect(rows.map(isLightLeagueRow)).toEqual([true, true, true, false, false]);
    // 空白だけの llgid・scid は ID が無いものとして扱う。
    const blank = parseGameRows({ result: 0, list: [{ mid: 'b1', scid: 's', llgid: ' ', title: 't', statsData: sides }, { mid: 'b2', scid: ' ', llgid: 'L', title: 't', statsData: sides }] }).games;
    expect(blank.map(isLightLeagueRow)).toEqual([false, false]);
    // 空白だけの scid を持つ別々の試合は、まとめない。
    const spaced = parseGameRows({ result: 0, list: [{ mid: 'w1', scid: ' ', title: 't', statsData: sides }, { mid: 'w2', scid: ' ', title: 't', statsData: sides }] }).games;
    expect(onlineCards(spaced).map((card) => card.key)).toEqual(['w1', 'w2']);
  });

  it('通常の一覧に続きがある間は、読み込んだ範囲より前に始まった Light League を足さない。同じ mid は二重にしない', () => {
    const normal = online();
    const light = relay(2).items;
    const merged = mergeLightLeague(normal, light, true).map((row) => row.mid);
    expect(merged).not.toContain(lightMid('C', 0)); // 開始が通常の一覧の最後より前
    expect(merged).toContain(lightMid('B', 1));
    expect(mergeLightLeague(normal, [...light, normal[0]], false).filter((row) => row.mid === normal[0].mid)).toHaveLength(1);
  });

  it('1 ページを満たしたら、確認した範囲 (最も古い開始) を返す', () => {
    const list = Array.from({ length: 100 }, (_, index) => ({ mid: `r${index}`, relayMode: 1, scid: '', startTime: 1_000 + index, statsData: [{ name: 'A' }, { name: 'B' }] }));
    expect(parseLightLeaguePage({ result: 0, list })).toMatchObject({ full: true, oldest: 1_000, items: [] });
    expect(() => parseLightLeaguePage({ result: -54, error: 'slow' })).toThrow();
  });

  it('実例 (11/26 R3 第 1 ゲーム、endMatch=0 のまま開始時刻から更新なし) は、通常の一覧を最後まで読んでも、取得し直しても出さない', () => {
    const normal = online();
    // 通常の一覧を最後まで読んだ (続きなし) = 開始時刻の範囲の制限が無くなった状態。
    for (const now of [BROWSE_NOW_MS, BROWSE_NOW_MS + 60_000]) {
      const light = parseLightLeaguePage(browseReply('match/list', { ...LIGHT_LEAGUE_LIST_PARAMS }, { lightLeague: 2 }), now).items;
      const merged = onlineCards(mergeLightLeague(normal, light, false));
      expect(merged.map((card) => card.key)).not.toContain(`llgid:${LIGHT_STALE_ID}`);
      expect(merged.map((card) => card.key)).toContain(`llgid:${LIGHT_LONG_ID}`);
    }
  });

  it('鮮度: updateTime (ミリ秒) を優先し、無い・ミリ秒と読めないときは startTime (秒)。どちらも無ければ出さない。終了の印のある行は出さない', () => {
    const now = BROWSE_NOW_MS;
    const at = (fields: Record<string, unknown>) =>
      parseGameRows({ result: 0, list: [{ mid: 'm', scid: 's', llgid: 'L', title: 't', statsData: [{ name: 'A' }, { name: 'B' }], ...fields }] }).games[0];
    const hour = LIGHT_LEAGUE_STALE_MS;
    // 5 時間前に始まっても、更新が新しければ出す。開始が新しくても、更新が古ければ出さない。
    expect(isLiveLightLeague(at({ startTime: (now - 5 * hour) / 1000, updateTime: now - 30_000 }), now)).toBe(true);
    expect(isLiveLightLeague(at({ startTime: now / 1000 - 60, updateTime: now - hour - 1 }), now)).toBe(false);
    expect(isLiveLightLeague(at({ updateTime: now - hour }), now)).toBe(true);
    // updateTime が無い・0・秒の値 (10^12 未満)・数でない: startTime で代える。
    for (const updateTime of [undefined, 0, now / 1000, 'x', null]) {
      expect(isLiveLightLeague(at({ startTime: now / 1000 - 60, updateTime }), now)).toBe(true);
      expect(isLiveLightLeague(at({ startTime: (now - 2 * hour) / 1000, updateTime }), now)).toBe(false);
    }
    // どちらも無い・不正 (startTime がミリ秒の値など): 公開ライブと確かめられない。
    expect(lastActivity(at({}))).toBeNull();
    expect(isLiveLightLeague(at({ startTime: now }), now)).toBe(false);
    expect(isLiveLightLeague(at({ startTime: -1, updateTime: -1 }), now)).toBe(false);
    // 日時として読めない updateTime (10^13 以上) は使わず、startTime で代える。
    expect(isLiveLightLeague(at({ startTime: (now - 2 * hour) / 1000, updateTime: 1e20 }), now)).toBe(false);
    expect(lastActivity(at({ startTime: now / 1000, updateTime: 1e20 }))).toBe(now);
    // 端末の時計より先の時刻は、時計のずれとして新しいものとみなす。
    expect(isLiveLightLeague(at({ updateTime: now + 10 * hour }), now)).toBe(true);
    // 終了の印 (endMatch・endSchedule) のある行は、新しくても出さない。
    expect(isLiveLightLeague(at({ updateTime: now, endMatch: 1 }), now)).toBe(false);
    expect(isLiveLightLeague(at({ updateTime: now, endSchedule: 1 }), now)).toBe(false);
  });
});
