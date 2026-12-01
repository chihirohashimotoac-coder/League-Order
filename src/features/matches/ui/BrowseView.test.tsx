import { afterEach, describe, expect, it, vi } from 'vitest';
import { useEffect } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MatchesApi } from '../api';
import type { AnalyticsTransport } from '../../analytics/api/readApi';
import { RequestGovernor } from '../governor';
import type { MatchesApiFactory } from '../environment';
import type { BrowseCategory } from '../browse';
import { AppStoreProvider, useAppStore } from '../../../state/appStore';
import { BrowseView, resetBrowseMemory } from './BrowseView';
import { WatchShown } from './useScreenWake';
import { BROWSE_NOW_MS, LIGHT_A_ID, LIGHT_B_ID, LIGHT_C_ID, LIGHT_LONG_ID, LIGHT_STALE_ID, ONLINE_MID, browseReply, lightMid } from '../../../test/n01/browse';

/**
 * 一覧の非同期の競合: 後から送った検索・カテゴリ切替の応答を、先に送った古い応答で上書きしない。
 * 次ページは n01 の並びのまま足し、取得失敗・0 件・検索結果 0 件を区別する。
 */

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  cleanup();
  resetBrowseMemory();
});

interface Pending {
  operation: string;
  params: Record<string, string>;
  resolve: () => void;
  fail: () => void;
}

/** 応答を手で返す n01: 送られた順に `pending` に並ぶ。 */
function manual(options: { ignoreAbort?: boolean; lightLeague?: number } = {}) {
  const pending: Pending[] = [];
  const transport: AnalyticsTransport = {
    request: (operation, params, signal) =>
      new Promise((resolve, reject) => {
        if (!options.ignoreAbort) signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        pending.push({ operation, params, resolve: () => resolve(browseReply(operation, params, { lightLeague: options.lightLeague })), fail: () => resolve({ result: -54, error: 'slow' }) });
      }),
  };
  const api = new MatchesApi({ transport, governor: new RequestGovernor(100_000), pollPerMinute: 100_000 });
  const factory: MatchesApiFactory = () => api;
  return { pending, factory };
}

const flush = async (): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < 12; i += 1) await Promise.resolve();
  });
};

/** 注目選手を登録してから中身を描く (ストアの読み込みを待つ)。 */
function Followed({ names, children }: { names: string[]; children: React.ReactNode }): React.JSX.Element | null {
  const store = useAppStore();
  useEffect(() => {
    if (store.ready && names.length && (store.settings.followed?.length ?? 0) !== names.length) store.updateSettings({ followed: names.map((name) => ({ name, team: null })) });
  }, [store, names]);
  return store.ready ? <>{children}</> : null;
}

function view(factory: MatchesApiFactory, category: BrowseCategory, onCategory = vi.fn(), followed: string[] = []) {
  const props = { factory, backLabel: '戻る', onBack: vi.fn(), onCategory, onTournament: vi.fn(), onLeague: vi.fn(), onGame: vi.fn() };
  const result = render(
    <AppStoreProvider>
      <Followed names={followed}>
        <BrowseView category={category} {...props} />
      </Followed>
    </AppStoreProvider>,
  );
  return {
    ...result,
    props,
    show: (next: BrowseCategory) =>
      result.rerender(
        <AppStoreProvider>
          <Followed names={followed}>
            <BrowseView category={next} {...props} />
          </Followed>
        </AppStoreProvider>,
      ),
  };
}

const titles = (): string[] => screen.queryAllByTestId('browse-tournament').map((row) => row.querySelector('.n01-row-title')!.textContent ?? '');

describe('BrowseView', () => {
  it('先に送った検索の応答が後から届いても、新しい検索の一覧を上書きしない', async () => {
    const { pending, factory } = manual();
    view(factory, 'tournament');
    await flush();
    pending[0].resolve();
    await flush();
    expect(screen.getAllByTestId('browse-tournament')).toHaveLength(30);
    const box = screen.getByRole('searchbox', { name: '大会名で検索' });
    fireEvent.change(box, { target: { value: 'Самбар' } });
    fireEvent.submit(box.closest('form')!);
    await flush(); // 1 つ目の検索は送信済み (応答待ち)
    fireEvent.change(box, { target: { value: 'Weekly' } });
    fireEvent.submit(box.closest('form')!);
    await flush();
    expect(pending.map((entry) => entry.params.keyword)).toEqual([undefined, 'Самбар', 'Weekly']);
    pending[2].resolve();
    await flush();
    pending[1].resolve(); // 古い応答 (中止済み)
    await flush();
    expect(titles()).toEqual(['Weekly Cup', 'Weekly Cup']);
    expect(screen.getByTestId('browse-meta').textContent).toContain('「Weekly」の検索結果');
  });

  it('中止に応じない通信でも、古い応答は送った順の番号で捨てる', async () => {
    const { pending, factory } = manual({ ignoreAbort: true });
    view(factory, 'tournament');
    await flush();
    const box = screen.getByRole('searchbox', { name: '大会名で検索' });
    fireEvent.change(box, { target: { value: 'Weekly' } });
    fireEvent.submit(box.closest('form')!);
    await flush();
    expect(pending.map((entry) => entry.params.keyword)).toEqual([undefined, 'Weekly']);
    pending[1].resolve();
    await flush();
    pending[0].resolve(); // 最初の (検索語なしの) 一覧が遅れて届く
    await flush();
    expect(titles()).toEqual(['Weekly Cup', 'Weekly Cup']);
  });

  it('カテゴリを切り替えたあとに前のカテゴリの応答が届いても、表示中の一覧は変わらない', async () => {
    const { pending, factory } = manual();
    const screenView = view(factory, 'tournament');
    await flush();
    screenView.show('league');
    await flush();
    expect(pending.map((entry) => entry.operation)).toEqual(['tournament/list', 'league/list']);
    pending[1].resolve();
    await flush();
    pending[0].resolve();
    await flush();
    expect(screen.getAllByTestId('browse-league')).toHaveLength(30);
    expect(screen.queryAllByTestId('browse-tournament')).toHaveLength(0);
  });

  it('次ページは n01 の並びのまま後ろに足し、重なった行は 1 つにする。読み込み中の二重送信はしない', async () => {
    const { pending, factory } = manual();
    view(factory, 'tournament');
    await flush();
    pending[0].resolve();
    await flush();
    fireEvent.click(screen.getByTestId('browse-more'));
    await flush();
    expect((screen.getByTestId('browse-more') as HTMLButtonElement).disabled).toBe(true);
    expect(pending[1].params.skip).toBe('30');
    pending[1].resolve();
    await flush();
    expect(screen.getAllByTestId('browse-tournament')).toHaveLength(45);
    expect(screen.getByTestId('browse-count').textContent).toBe('読み込み済み 45 件');
    expect(screen.queryByTestId('browse-more')).toBeNull();
  });

  it('取得失敗・0 件・検索結果 0 件を区別する。次ページの失敗では読み込んだ一覧を残す', async () => {
    const { pending, factory } = manual();
    view(factory, 'league');
    await flush();
    pending[0].fail();
    await flush();
    expect(screen.getByTestId('browse-error').textContent).toContain('一覧を取得できませんでした');
    expect(screen.queryByTestId('browse-empty')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '再試行' }));
    await flush();
    pending[1].resolve();
    await flush();
    expect(screen.getAllByTestId('browse-league')).toHaveLength(30);
    fireEvent.click(screen.getByTestId('browse-more'));
    await flush();
    pending[2].fail();
    await flush();
    expect(screen.getAllByTestId('browse-league')).toHaveLength(30);
    expect(screen.getByTestId('browse-more-error').textContent).toContain('続きを取得できませんでした');
    const box = screen.getByRole('searchbox', { name: 'リーグ名で検索' });
    fireEvent.change(box, { target: { value: 'zzz' } });
    fireEvent.submit(box.closest('form')!);
    await flush();
    pending[3].resolve();
    await flush();
    expect(screen.getByTestId('browse-empty').textContent).toBe('「zzz」に一致するリーグは見つかりませんでした。');
  });

  it('オンライン: 応答に紛れた大会の試合・中継は掲載せず、件数に数えない', async () => {
    const { pending, factory } = manual();
    view(factory, 'online');
    await flush();
    pending[0].resolve();
    await flush();
    expect(screen.getAllByTestId('browse-online')).toHaveLength(4);
    expect(screen.getByTestId('browse-count').textContent).toBe('読み込み済み 4 試合');
    expect(screen.getByTestId('browse-notes').textContent).toContain('2 行は掲載していません');
    expect(screen.getByTestId('official-lobby').getAttribute('href')).toBe('https://n01darts.com/n01/online/');
  });

  it('オンライン: 「Light League」は押すたびに絞り込みを切り替え、残ったカードの順を保ち、検索とは AND。注目選手の欄にも効く', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(BROWSE_NOW_MS);
    const { pending, factory } = manual({ lightLeague: 2 });
    const { props, unmount } = view(factory, 'online', vi.fn(), ['Alpha Darts', 'LL', 'Thancoeur&Sammystone', 'Golf Club']);
    await flush();
    const relay = pending.find((entry) => entry.params.relayMode === '1')!;
    expect(relay.params).toMatchObject({ live: '1', endMatch: '0', tdid__exists: '0' });
    pending.find((entry) => entry.params.relayMode__exists === '0')!.resolve();
    relay.resolve();
    await flush();
    const keys = (): (string | null)[] => screen.queryAllByTestId('browse-online').map((row) => row.getAttribute('data-browse-key'));
    const starred = (): string[] => screen.queryAllByTestId('followed-row').map((row) => row.getAttribute('data-browse-key') ?? '');
    const toggle = screen.getByRole('button', { name: 'Light League' });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    // OFF: 通常の試合と Light League (中継) が開始の新しい順で混在し、同じ対戦は 1 枚。llgid の無い中継は出さない。
    // 更新の止まった Light League (11/26 の実例を模した行) は、一覧にも注目選手の欄にも出さない。
    expect(keys()).toEqual([ONLINE_MID, `llgid:${LIGHT_A_ID}`, 'Onl1Demo_1799999900000', `llgid:${LIGHT_B_ID}`, 'Onl2Demo_1799999600000', 'Onl3Demo_1799999500000', `llgid:${LIGHT_C_ID}`, `llgid:${LIGHT_LONG_ID}`]);
    expect(starred()).toEqual([`followed:${ONLINE_MID}`, `followed:llgid:${LIGHT_A_ID}`, `followed:llgid:${LIGHT_C_ID}`, `followed:llgid:${LIGHT_LONG_ID}`]);
    expect(keys()).not.toContain(`llgid:${LIGHT_STALE_ID}`);
    const a = screen.getAllByTestId('browse-online')[1];
    expect(a.textContent).toContain('Alpha Darts');
    expect(a.textContent).toContain('Bravo Arrows');
    expect(a.querySelector('[data-testid="online-game"]')!.textContent).toContain('ダブルス2');
    expect(a.querySelector('[data-testid="light-league-tag"]')).not.toBeNull();
    expect(screen.getAllByTestId('browse-online')[0].querySelector('[data-testid="light-league-tag"]')).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(keys()).toEqual([`llgid:${LIGHT_A_ID}`, `llgid:${LIGHT_B_ID}`, `llgid:${LIGHT_C_ID}`, `llgid:${LIGHT_LONG_ID}`]);
    expect(starred()).toEqual([`followed:llgid:${LIGHT_A_ID}`, `followed:llgid:${LIGHT_C_ID}`, `followed:llgid:${LIGHT_LONG_ID}`]);
    const box = screen.getByRole('searchbox', { name: '選手名で絞り込み (読み込んだ範囲)' });
    fireEvent.change(box, { target: { value: 'delta' } });
    expect(keys()).toEqual([`llgid:${LIGHT_B_ID}`]);
    expect(screen.queryByTestId('followed-now')).toBeNull();
    fireEvent.change(box, { target: { value: 'Чернышов' } });
    expect(keys()).toEqual([]);
    expect(screen.getByTestId('browse-empty').textContent).toBe('「Чернышов」に一致するLight League の試合は、読み込んだ範囲にありません。');
    // 再度押すと通常の一覧へ。検索語は保つ。
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect((box as HTMLInputElement).value).toBe('Чернышов');
    expect(keys()).toEqual(['Onl1Demo_1799999900000']);
    fireEvent.change(box, { target: { value: '' } });
    fireEvent.click(toggle);
    // カードを押すと、いま進行中のゲームの mid で既存の観戦を開く。
    fireEvent.click(screen.getAllByTestId('browse-online')[0]);
    expect(props.onGame).toHaveBeenCalledWith(lightMid('A', 2), 'Alpha Darts vs Bravo Arrows');
    // 観戦から戻る: 読み直さずに戻すが、その間に更新の止まった行は判定し直して出さない。
    unmount();
    // jsdom に無い、復元 (スクロール位置・フォーカス) で使う API。
    vi.stubGlobal('CSS', { escape: (value: string) => value });
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    vi.setSystemTime(BROWSE_NOW_MS + 61 * 60_000);
    view(factory, 'online', vi.fn(), ['Alpha Darts']);
    await flush();
    const sent = pending.length;
    expect(screen.getByRole('button', { name: 'Light League' }).getAttribute('aria-pressed')).toBe('true');
    expect(keys()).toEqual([]);
    expect(screen.getByTestId('browse-empty').textContent).toBe('Light League の試合は、読み込んだ範囲にありません。');
    expect(pending).toHaveLength(sent);
    vi.useRealTimers();
  });

  it('オンライン: Light League の中継が無ければ ON で「該当なし」、取得できなければ「該当なし」と言わずに失敗を伝え、通常の一覧は使える', async () => {
    const { pending, factory } = manual();
    view(factory, 'online');
    await flush();
    pending.find((entry) => entry.params.relayMode__exists === '0')!.resolve();
    await flush();
    // 中継の読み込み中は、通常の試合だけで「該当なし」と言わない (ここでは通常の試合があるので空表示は出ない)。
    expect(screen.getByTestId('light-league-status').textContent).toContain('読み込み中');
    pending.find((entry) => entry.params.relayMode === '1')!.fail();
    await flush();
    expect(screen.getAllByTestId('browse-online')).toHaveLength(4);
    expect(screen.getByTestId('light-league-error').textContent).toContain('Light League の中継を取得できませんでした');
    fireEvent.click(screen.getByRole('button', { name: 'Light League' }));
    expect(screen.queryAllByTestId('browse-online')).toHaveLength(0);
    expect(screen.queryByTestId('browse-empty')).toBeNull();
    // 再試行: Light League の中継だけを読み直す (今度は無い)。
    fireEvent.click(screen.getByTestId('light-league-error').querySelector('button')!);
    await flush();
    pending.filter((entry) => entry.params.relayMode === '1').at(-1)!.resolve();
    await flush();
    expect(screen.queryByTestId('light-league-error')).toBeNull();
    expect(screen.getByTestId('browse-empty').textContent).toBe('Light League の試合は、読み込んだ範囲にありません。');
  });

  it('オンライン: 中継の 1 ページが通常の一覧の範囲を覆いきれないときは、Light League を確認した範囲を伝える', async () => {
    const full = Array.from({ length: 100 }, (_, index) => ({ mid: `Rly${index}`, relayMode: 1, scid: '', match_type: '01', startTime: 1_799_999_990 - index, endMatch: 0, statsData: [{ name: 'L' }, { name: 'R' }] }));
    const transport: AnalyticsTransport = { request: async (operation, params) => (params.relayMode === '1' ? { result: 0, list: full } : browseReply(operation, params)) };
    const api = new MatchesApi({ transport, governor: new RequestGovernor(100_000), pollPerMinute: 100_000 });
    view(() => api, 'online');
    await flush();
    expect(screen.getAllByTestId('browse-online')).toHaveLength(4);
    expect(screen.getByTestId('light-league-range').textContent).toContain('以降のものだけを確認しています');
  });

  it('オンライン: 続きを読んで組み直すときも、その時点の時刻で Light League を判定し直す (取得時 59 分 → 61 分で範囲に入った行は出さない)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const t0 = BROWSE_NOW_MS;
    vi.setSystemTime(t0);
    const base = Math.floor(t0 / 1000) - 60;
    const player = (name: string) => ({ name, winLegs: 0 });
    // 通常の一覧: 1 ページ目 100 件 (10 秒おき)、2 ページ目 20 件 (その続き)。
    const normal = Array.from({ length: 120 }, (_, index) => ({ mid: `Nrm${index}`, match_type: '01', startTime: base - index * 10, endMatch: 0, updateTime: t0 - 5_000, statsData: [player(`N${index} 左`), player(`N${index} 右`)] }));
    const light = (mid: string, llgid: string, teams: [string, string], startTime: number, updateTime: number) => ({
      mid,
      scid: `scid_${mid}`,
      llgid,
      relayMode: 1,
      currentSet: 2,
      match_type: '01',
      title: `【Light League】R8 ${teams[0]} vs ${teams[1]} ダブルス2`,
      startTime,
      endMatch: 0,
      updateTime,
      statsData: [player(teams[0]), player(teams[1])],
    });
    // どちらも開始は 1 ページ目の最後 (base - 990) より前、2 ページ目の範囲 (base - 1000 〜 base - 1190) の中。
    const relay = [
      light('LgtAging_1', 'LLaging', ['Aging Arrows', 'Quiet Club'], base - 1_045, t0 - 59 * 60_000),
      light('LgtFresh_1', 'LLfresh', ['Fresh Flights', 'Busy Bulls'], base - 1_105, t0 - 30 * 60_000),
    ];
    const transport: AnalyticsTransport = {
      request: async (operation, params) => {
        if (params.relayMode === '1') return { result: 0, list: relay };
        if (params.relayMode__exists === '0') {
          const skip = Number(params.skip ?? 0);
          return { result: 0, list: normal.slice(skip, skip + Number(params.count)) };
        }
        return browseReply(operation, params);
      },
    };
    const api = new MatchesApi({ transport, governor: new RequestGovernor(100_000), pollPerMinute: 100_000 });
    const { props } = view(() => api, 'online', vi.fn(), ['Aging Arrows', 'Fresh Flights', 'N5 左']);
    await flush();
    const keys = (): (string | null)[] => screen.queryAllByTestId('browse-online').map((row) => row.getAttribute('data-browse-key'));
    const starred = (): string[] => screen.queryAllByTestId('followed-row').map((row) => row.getAttribute('data-browse-key') ?? '');
    // 取得時: 2 行とも新しい (59 分・30 分) が、開始が 1 ページ目の範囲より前なので、まだ出ない。
    expect(keys()).toHaveLength(100);
    expect(keys()).not.toContain('llgid:LLaging');
    expect(keys()).not.toContain('llgid:LLfresh');
    expect(starred()).toEqual(['followed:Nrm5']);

    // 一覧を開いたまま 2 分進む (最終更新から 61 分と 32 分)。続きを読むと、2 行とも開始時刻の範囲に入る。
    vi.setSystemTime(t0 + 2 * 60_000);
    fireEvent.click(screen.getByTestId('browse-more'));
    await flush();
    const after = keys();
    expect(after).toHaveLength(121);
    // 通常の試合は n01 の並びのまま後ろに足し、更新の新しい Light League は開始時刻の位置に入る。
    expect(after.filter((key) => key?.startsWith('Nrm'))).toEqual(normal.map((row) => row.mid));
    expect(after.indexOf('llgid:LLfresh')).toBe(after.indexOf('Nrm110') + 1);
    // 61 分止まっている行は、一覧本体にも注目選手の欄にも出ない。
    expect(after).not.toContain('llgid:LLaging');
    expect(starred()).toEqual(['followed:Nrm5', 'followed:llgid:LLfresh']);
    // 絞り込みでも同じ。カードから既存の観戦を開ける。
    fireEvent.click(screen.getByRole('button', { name: 'Light League' }));
    expect(keys()).toEqual(['llgid:LLfresh']);
    expect(starred()).toEqual(['followed:llgid:LLfresh']);
    fireEvent.click(screen.getAllByTestId('browse-online')[0]);
    expect(props.onGame).toHaveBeenCalledWith('LgtFresh_1', 'Fresh Flights vs Busy Bulls');
  });

  it('オンライン: 観戦を開いている間 (一覧は隠れたまま残る) に止まった Light League は、表示に戻った時点で判定し直して出さない', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(BROWSE_NOW_MS);
    const player = (name: string) => ({ name, winLegs: 0 });
    const base = Math.floor(BROWSE_NOW_MS / 1000);
    const relay = [
      { mid: 'LgtHide_1', scid: 'scid_hide', llgid: 'LLhide', relayMode: 1, currentSet: 1, match_type: '01', title: '【Light League】R8 Hide A vs Hide B ダブルス1', startTime: base - 600, endMatch: 0, updateTime: BROWSE_NOW_MS - 59 * 60_000, statsData: [player('Hide A'), player('Hide B')] },
      { mid: 'LgtKeep_1', scid: 'scid_keep', llgid: 'LLkeep', relayMode: 1, currentSet: 1, match_type: '01', title: '【Light League】R8 Keep A vs Keep B ダブルス1', startTime: base - 700, endMatch: 0, updateTime: BROWSE_NOW_MS - 10 * 60_000, statsData: [player('Keep A'), player('Keep B')] },
    ];
    // 通常の試合は 0 件 (Light League のカードだけでも「表示できる試合はありません」と言わない)。
    const transport: AnalyticsTransport = { request: async (operation, params) => (params.relayMode === '1' ? { result: 0, list: relay } : params.relayMode__exists === '0' ? { result: 0, list: [] } : browseReply(operation, params)) };
    const api = new MatchesApi({ transport, governor: new RequestGovernor(100_000), pollPerMinute: 100_000 });
    const props = { factory: () => api, backLabel: '戻る', onBack: vi.fn(), onCategory: vi.fn(), onTournament: vi.fn(), onLeague: vi.fn(), onGame: vi.fn() };
    const page = (shown: boolean) => (
      <AppStoreProvider>
        <Followed names={['Hide A']}>
          <WatchShown shown={shown}>
            <BrowseView category="online" {...props} />
          </WatchShown>
        </Followed>
      </AppStoreProvider>
    );
    const { rerender } = render(page(true));
    await flush();
    const keys = (): (string | null)[] => screen.queryAllByTestId('browse-online').map((row) => row.getAttribute('data-browse-key'));
    expect(keys()).toEqual(['llgid:LLhide', 'llgid:LLkeep']);
    expect(screen.queryByTestId('browse-empty')).toBeNull();
    // 件数は、Light League を含めて結合・集約したカードの数。
    expect(screen.getByTestId('browse-count').textContent).toBe('読み込み済み 2 試合');
    expect(screen.getAllByTestId('followed-row')).toHaveLength(1);
    fireEvent.click(screen.getAllByTestId('browse-online')[0]);
    expect(props.onGame).toHaveBeenCalledWith('LgtHide_1', 'Hide A vs Hide B');
    // 観戦を開く (一覧は隠れるだけ)。2 分後に戻ると、最終更新から 61 分の行は出さない。読み直しはしない。
    rerender(page(false));
    vi.setSystemTime(BROWSE_NOW_MS + 2 * 60_000);
    rerender(page(true));
    expect(keys()).toEqual(['llgid:LLkeep']);
    expect(screen.queryByTestId('followed-now')).toBeNull();
    vi.useRealTimers();
  });

  it('オンライン: 更新の途中で離れたら、前の Light League の結果は戻さず読み直す', async () => {
    const { pending, factory } = manual({ lightLeague: 2 });
    const first = view(factory, 'online');
    await flush();
    pending.forEach((entry) => entry.resolve());
    await flush();
    const relayReads = () => pending.filter((entry) => entry.params.relayMode === '1').length;
    expect(relayReads()).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: '最新の一覧を取得' }));
    await flush();
    // 通常の一覧だけ届いたところで、別のカテゴリへ移る (中継の読み直しは中止される)。
    pending.filter((entry) => entry.params.relayMode__exists === '0').at(-1)!.resolve();
    await flush();
    expect(relayReads()).toBe(2);
    first.unmount();
    view(factory, 'online');
    await flush();
    expect(relayReads()).toBe(3);
  });

  it('オンライン: 通常の試合が 0 件でも、Light League の中継を確かめ終えるまでは「表示できる試合はありません」と言わない', async () => {
    let answer: (() => void) | null = null;
    let relayFails = false;
    const transport: AnalyticsTransport = {
      request: (operation, params) =>
        params.relayMode === '1'
          ? new Promise((resolve) => {
              answer = () => resolve(relayFails ? { result: -54, error: 'slow' } : { result: 0, list: [] });
            })
          : Promise.resolve(params.relayMode__exists === '0' ? { result: 0, list: [] } : browseReply(operation, params)),
    };
    const api = new MatchesApi({ transport, governor: new RequestGovernor(100_000), pollPerMinute: 100_000 });
    view(() => api, 'online');
    await flush();
    expect(screen.queryByTestId('browse-empty')).toBeNull();
    relayFails = true;
    answer!();
    await flush();
    expect(screen.getByTestId('light-league-error')).toBeTruthy();
    expect(screen.queryByTestId('browse-empty')).toBeNull();
    // 再試行して中継も 0 件なら、空と伝える。
    relayFails = false;
    fireEvent.click(screen.getByTestId('light-league-error').querySelector('button')!);
    await flush();
    answer!();
    await flush();
    expect(screen.getByTestId('browse-empty').textContent).toBe('いま n01 の一覧に表示できる試合はありません。');
  });
});
