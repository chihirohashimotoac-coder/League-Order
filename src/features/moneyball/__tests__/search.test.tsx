import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MoneyballStats } from '../ui/MoneyballViews';
import type { MoneyballView } from '../useMoneyball';
import type { PlayerMoneyballMetrics } from '../types';

const player = (name: string, elo: number, division: number, teamId: string, matches = 6): PlayerMoneyballMetrics => ({
  key: name,
  playerId: null,
  name,
  teamId,
  division,
  matches,
  wins: matches,
  draws: 0,
  losses: 0,
  elo,
  lastDelta: 0,
  history: [1500, elo],
  upsetGames: 0,
  upsetWins: 0,
  upsetPoints: 0,
  deciderGames: 0,
  deciderWins: 0,
  sos: 1500,
  statsValue: null,
  overperformance: null,
  tags: [],
});

const view: MoneyballView = {
  result: {
    algoVersion: 'test',
    players: [
      player('佐藤 一郎', 1700, 0, 'T1'),
      player('宮田 彬', 1600, 0, 'T2'),
      player('宮田　次郎', 1550, 1, 'T3'),
      player('Ａｂｅ Ken', 1500, 1, 'T3'),
      player('宮田 少数', 1400, 1, 'T3', 2),
    ],
    matchCount: 10,
    skipped: {},
  },
  teams: new Map(),
  divisions: ['Aディビジョン', 'Bディビジョン'],
  isStale: false,
  savedAt: null,
  title: null,
  loading: false,
  notice: null,
};

const rows = (): string[] =>
  screen.queryAllByTestId('moneyball-row').map((row) => `${row.querySelector('.moneyball-rank')!.textContent} ${row.querySelector('.moneyball-name strong')!.textContent}`);
const search = (value: string): void => {
  fireEvent.change(screen.getByRole('searchbox', { name: '選手名で検索' }), { target: { value } });
};

afterEach(cleanup);

describe('Elo+ の選手名検索', () => {
  it('スペースの有無と全角・半角・大文字小文字を区別せず、順位は検索前のまま', () => {
    render(<MoneyballStats view={view} />);
    for (const query of ['宮田彬', '宮田 彬', '宮田　彬']) {
      search(query);
      expect(rows()).toEqual(['2 宮田 彬']);
    }
    search('abeken');
    expect(rows()).toEqual(['4 Ａｂｅ Ken']);
    search('ＡＢＥ　ＫＥＮ');
    expect(rows()).toEqual(['4 Ａｂｅ Ken']);
    fireEvent.click(screen.getByRole('button', { name: '検索をクリア' }));
    expect(rows()).toHaveLength(4);
    expect(document.activeElement).toBe(screen.getByRole('searchbox'));
    expect(screen.queryByRole('button', { name: '検索をクリア' })).toBeNull();
  });

  it('ディビジョン・チーム・規定試合数と AND で併用し、順位はディビジョン内のまま', () => {
    render(<MoneyballStats view={view} />);
    search('宮田');
    expect(rows()).toEqual(['2 宮田 彬', '3 宮田　次郎']);
    fireEvent.change(screen.getByRole('combobox', { name: 'ディビジョン' }), { target: { value: '1' } });
    expect(rows()).toEqual(['1 宮田　次郎']);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(rows()).toEqual(['1 宮田　次郎', '3 宮田 少数']);
    search('少数');
    expect(rows()).toEqual(['3 宮田 少数']);
    fireEvent.change(screen.getByRole('combobox', { name: 'ディビジョン' }), { target: { value: '' } });
    // 同じチームの不一致 (Abe) と、ほかのチームの一致 (宮田 彬) はどちらも出ない。
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.change(screen.getByRole('combobox', { name: 'チーム' }), { target: { value: 'T3' } });
    search('宮田');
    expect(rows()).toEqual(['1 宮田　次郎']);
    // チームだけを選んでも、所属ディビジョン内の順位 (B の 2 位のまま)。
    search('ken');
    expect(rows()).toEqual(['2 Ａｂｅ Ken']);
  });

  it('該当がなければ、その旨を出す', () => {
    render(<MoneyballStats view={view} />);
    // 通知の枠は検索の前からある (あとから作ると読み上げられないことがある)。
    const status = screen.getByRole('status');
    expect(status.textContent).toBe('');
    search('いない');
    expect(rows()).toEqual([]);
    expect(screen.getByRole('status')).toBe(status);
    expect(status.textContent).toBe('条件に合う選手がいません。');
  });
});
