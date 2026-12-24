import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { EloHelpSheet } from '../ui/EloHelpSheet';
import { MoneyballSection, MoneyballStats } from '../ui/MoneyballViews';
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

describe('Elo+ の表示範囲と説明', () => {
  it('1000 未満・2000 超のレートも、一覧・カード・グラフに欠けずに出る', () => {
    const wide = [player('上位', 2104.6, 0, 'T1'), player('下位', 987.4, 1, 'T3')].map((p) => ({ ...p, playerId: p.name, history: [1912.5, 2104.6, 987.4, p.elo], sos: p.elo }));
    const shown: MoneyballView = { ...view, result: { ...view.result!, players: wide } };
    render(<MoneyballStats view={shown} />);
    expect(screen.getAllByTestId('moneyball-row').map((row) => row.querySelector('.moneyball-value')!.textContent)).toEqual(['2105', '987']);
    cleanup();
    for (const [oid, big] of [['上位', '2105'], ['下位', '987']]) {
      render(<MoneyballSection view={shown} oid={oid} />);
      expect(document.querySelector('.pc-big')!.textContent).toBe(big);
      const ys = document.querySelector('.pc-spark polyline')!.getAttribute('points')!.split(' ').map((point) => Number(point.split(',')[1]));
      expect(Math.min(...ys)).toBeGreaterThanOrEqual(0);
      expect(Math.max(...ys)).toBeLessThanOrEqual(46);
      cleanup();
    }
  });

  it('説明は新しい仕様の数値: 3 部門の基準値・昇格の例・95%・1500 になる条件', () => {
    render(<EloHelpSheet onClose={() => {}} />);
    const text = screen.getByRole('dialog').textContent!;
    for (const part of ['A 1575 / B 1500 / C 1425', '75点ずつ高く', '1520 → 1522.75 (1575 + 0.95 × (1520 - 1575))', '1650 → 1646.25', '95%', 'ATDO・TDA・TDO', 'R_next = B_d + 0.95 × (R_prev - B_d)', 'B_d = 1500 + ((D - 1) / 2 - d) × 75']) expect(text).toContain(part);
    expect(text).not.toMatch(/75%|0\.75|全員が/u);
    cleanup();
    render(<MoneyballStats view={view} scope="cumulative" />);
    expect(screen.getByTestId('moneyball-stats').textContent).toContain('新しい所属の基準値との差を 95% にして引き継ぎます');
  });
});
