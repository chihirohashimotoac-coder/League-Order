import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useEffect } from 'react';
import { AppStoreProvider, useAppStore } from '../../../state/appStore';
import { LeaguePicker } from './LeaguePicker';

/**
 * 観戦対象の選択画面 (U-07・U-21): 直接選ぶ・一覧へ移る・検索するを分けて並べ、
 * 注目選手の試合は登録が 0 人でも開ける (未登録なら登録方法を案内する)。
 */

afterEach(() => cleanup());

function Followed({ names, children }: { names: string[]; children: React.ReactNode }): React.JSX.Element | null {
  const store = useAppStore();
  useEffect(() => {
    if (store.ready && (store.settings.followed?.length ?? 0) !== names.length) store.updateSettings({ followed: names.map((name) => ({ name, team: null })) });
  }, [store, names]);
  return store.ready ? <>{children}</> : null;
}

const flush = async (): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < 12; i += 1) await Promise.resolve();
  });
};

async function open(element: React.JSX.Element, names: string[] = []): Promise<void> {
  render(
    <AppStoreProvider>
      <Followed names={names}>{element}</Followed>
    </AppStoreProvider>,
  );
  await flush();
  await flush();
}

describe('LeaguePicker: 入口を用途別に分ける', () => {
  it('一覧への入口は公式メニューの順で、一覧へ移ることを文字で示す', async () => {
    const onBrowse = vi.fn();
    await open(<LeaguePicker onPick={vi.fn()} onBrowse={onBrowse} onFollowed={vi.fn()} />);
    const group = screen.getByRole('group', { name: 'n01 の一覧から探す' });
    const rows = within(group).getAllByRole('button');
    expect(rows.map((row) => row.querySelector('.picker-row-title')?.textContent)).toEqual(['n01オンライン', 'n01トーナメント', 'n01リーグ', '注目選手の試合']);
    expect(rows[0].textContent).toContain('オンラインの試合');
    expect(rows[1].textContent).toContain('大会・トーナメント');
    expect(rows[2].textContent).toContain('その他のリーグ');
    for (const row of rows.slice(0, 3)) expect(row.textContent).toContain('一覧');
    fireEvent.click(rows[1]);
    expect(onBrowse).toHaveBeenCalledWith('tournament');
  });

  it('見出しで「よく使われるリーグ」「一覧から探す」「名前・ID・URL で検索」を分ける', async () => {
    await open(<LeaguePicker onPick={vi.fn()} onBrowse={vi.fn()} onFollowed={vi.fn()} />);
    const headings = screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent);
    expect(headings).toEqual(['よく使われるリーグ', '一覧から探す', '名前・ID・URL で検索']);
    // 主要大会の語は検索の中 (押すと検索する)。
    const search = screen.getByRole('region', { name: '名前・ID・URL で検索' });
    expect(within(search).getByTestId('major-events')).toBeTruthy();
    expect(within(search).getByRole('textbox', { name: 'リーグ・大会を検索' })).toBeTruthy();
  });
});

describe('LeaguePicker: 注目選手の試合 (U-21)', () => {
  it('0 人でも入口があり、登録方法「スタッツ → 選手 → ☆」を案内して開ける', async () => {
    const onFollowed = vi.fn();
    await open(<LeaguePicker onPick={vi.fn()} onBrowse={vi.fn()} onFollowed={onFollowed} />);
    const entry = screen.getByTestId('picker-followed');
    expect(entry.textContent).toContain('注目選手の試合');
    expect(entry.textContent).toContain('未登録');
    expect(entry.textContent).toContain('スタッツ → 選手 → ☆');
    fireEvent.click(entry);
    expect(onFollowed).toHaveBeenCalledTimes(1);
  });

  it('登録済みなら人数を出し、既存の注目選手の試合を開く', async () => {
    const onFollowed = vi.fn();
    await open(<LeaguePicker onPick={vi.fn()} onBrowse={vi.fn()} onFollowed={onFollowed} />, ['相田 二郎', '田中 花子']);
    const entry = screen.getByTestId('picker-followed');
    expect(entry.textContent).toContain('2 人');
    expect(entry.textContent).not.toContain('未登録');
    fireEvent.click(entry);
    expect(onFollowed).toHaveBeenCalledTimes(1);
  });
});

describe('LeaguePicker: 表示中・保存・連携の入口', () => {
  it('保存中の対象とチームの連携リーグを直接選べ、表示中のものを文字で示す', async () => {
    const onPick = vi.fn();
    const saved = [
      { target: { kind: 'league' as const, id: 'lg_a', title: 'Alpha League' }, name: { name: 'Alpha League', idOnly: false }, note: 'この端末に保存中' },
      { target: { kind: 'league' as const, id: 'lg_b', title: 'Beta League' }, name: { name: 'Beta League', idOnly: false }, note: 'チーム「Arrows」の連携リーグ' },
      { target: { kind: 'league' as const, id: 'lg_Zeta_1', title: 'lg_Zeta_1' }, name: { name: 'lg_Zeta_1', idOnly: true }, note: 'この端末には保存していません' },
    ];
    await open(<LeaguePicker onPick={onPick} onBrowse={vi.fn()} current="lg_a" saved={saved} />);
    const section = screen.getByRole('region', { name: '表示中・保存・連携' });
    const rows = within(section).getAllByRole('button');
    expect(rows).toHaveLength(3);
    // 正式名を確認できない対象は ID と分かる形 (正式名に見せない)。
    expect(rows[2].querySelector('.picker-row-title')?.textContent).toBe('ID lg_Zeta_1');
    expect(rows[0].textContent).toContain('Alpha League');
    expect(rows[0].textContent).toContain('表示中');
    expect(rows[0].getAttribute('aria-current')).toBe('true');
    expect(rows[1].textContent).toContain('チーム「Arrows」の連携リーグ');
    expect(rows[1].textContent).not.toContain('表示中');
    expect(rows[1].getAttribute('aria-current')).toBeNull();
    fireEvent.click(rows[1]);
    expect(onPick).toHaveBeenCalledWith(saved[1].target, true);
    // U-08 (いつものリーグ・一時表示) は未実装: そう読める文言を使わない。
    expect(document.body.textContent).not.toMatch(/いつも|一時/u);
  });

  it('表示中・保存・連携が無ければ、その見出しを出さない', async () => {
    await open(<LeaguePicker onPick={vi.fn()} onBrowse={vi.fn()} />);
    expect(screen.queryByRole('region', { name: '表示中・保存・連携' })).toBeNull();
  });
});

describe('LeaguePicker: 同じ画面に 2 つあっても', () => {
  it('ID が重ならず、見出し・検索欄の名前はそれぞれの選択画面のもの (ようこそ画面は 2 か所に置く)', async () => {
    await open(
      <>
        <LeaguePicker onPick={() => undefined} onBrowse={() => undefined} />
        <LeaguePicker onPick={() => undefined} onBrowse={() => undefined} />
      </>,
    );
    const ids = [...document.querySelectorAll('[id]')].map((element) => element.id);
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(ids.length);
    expect(screen.getAllByRole('region', { name: '名前・ID・URL で検索' })).toHaveLength(2);
    expect(screen.getAllByRole('group', { name: '主要大会' })).toHaveLength(2);
    expect(screen.getAllByRole('textbox', { name: 'リーグ・大会を検索' })).toHaveLength(2);
  });
});
