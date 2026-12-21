import { describe, expect, it } from 'vitest';
import { collapse, listOrder, pickOrder, stateRank, type ListedCard } from './boardList';

const card = (tmid: string, over: Partial<ListedCard> & { a?: string; b?: string } = {}): ListedCard => ({
  tmid,
  teams: [{ id: over.a ?? `${tmid}-a` }, { id: over.b ?? `${tmid}-b` }],
  divisionIndex: 0,
  current: null,
  finished: false,
  ...over,
});
const ids = (cards: readonly { tmid: string }[]): string[] => cards.map((c) => c.tmid);
const live = { slot: 'sg01' };

describe('stateRank', () => {
  it('LIVE < 休憩中 < 開始前 < 終了', () => {
    expect(stateRank(card('x', { current: live }))).toBe(0);
    expect(stateRank(card('x'))).toBe(1);
    expect(stateRank(card('x', { pending: true }))).toBe(2);
    expect(stateRank(card('x', { finished: true }))).toBe(3);
  });
});

describe('listOrder / pickOrder', () => {
  const cards = [
    card('fin', { finished: true, divisionIndex: 0 }),
    card('pend', { pending: true, divisionIndex: 1 }),
    card('liveB', { current: live, divisionIndex: 2 }),
    card('liveA', { current: live, divisionIndex: 1 }),
    card('rest', { divisionIndex: 3 }),
  ];

  it('groups by state first, then division', () => {
    expect(ids(listOrder(cards, [], new Set()))).toEqual(['liveA', 'liveB', 'rest', 'pend', 'fin']);
  });

  it('inside one state: registered team, then followed player, then division', () => {
    const more = [...cards, card('liveMine', { current: live, divisionIndex: 9, a: 'me' }), card('liveFollowed', { current: live, divisionIndex: 8 })];
    expect(ids(listOrder(more, ['me'], new Set(['liveFollowed']))).slice(0, 4)).toEqual(['liveMine', 'liveFollowed', 'liveA', 'liveB']);
  });

  it('a registered card that is over still sits after every card in progress', () => {
    const more = [...cards, card('mineDone', { finished: true, a: 'me' })];
    const order = ids(listOrder(more, ['me'], new Set()));
    expect(order.indexOf('mineDone')).toBeGreaterThan(order.indexOf('pend'));
    expect(order.indexOf('mineDone')).toBeLessThan(order.indexOf('fin'));
  });

  it('pickOrder is the old order (registered, followed, live, division): the card first shown does not depend on the list order', () => {
    expect(ids(pickOrder(cards, [], new Set()))).toEqual(['liveA', 'liveB', 'fin', 'pend', 'rest']);
    const more = [...cards, card('mineDone', { finished: true, a: 'me' })];
    expect(pickOrder(more, ['me'], new Set())[0]?.tmid).toBe('mineDone');
    expect(listOrder(more, ['me'], new Set())[0]?.tmid).not.toBe('mineDone');
  });

  it('does not change its input', () => {
    const copy = [...cards];
    listOrder(cards, [], new Set());
    pickOrder(cards, [], new Set());
    expect(cards).toEqual(copy);
  });
});

describe('collapse', () => {
  const six = ['a', 'b', 'c', 'd', 'e', 'f'].map((tmid) => ({ tmid }));

  it('shows `limit` rows and counts the rest exactly', () => {
    const { shown, hidden } = collapse(six, 3, []);
    expect(ids(shown)).toEqual(['a', 'b', 'c']);
    expect(hidden).toBe(3);
    expect(shown.length + hidden).toBe(six.length);
  });

  it('keeps the cards on show wherever they stand, and stays `limit` rows tall', () => {
    const { shown, hidden } = collapse(six, 3, ['e', 'f']);
    expect(ids(shown)).toEqual(['a', 'e', 'f']);
    expect(hidden).toBe(3);
  });

  it('a pinned card that is not in the list is ignored', () => {
    expect(ids(collapse(six, 2, ['zz', null]).shown)).toEqual(['a', 'b']);
  });

  it('never hides a single card (a button costs as much room as the card)', () => {
    expect(collapse(six.slice(0, 4), 3, [])).toEqual({ shown: six.slice(0, 4), hidden: 0 });
    expect(collapse(six.slice(0, 5), 3, []).hidden).toBe(2);
  });

  it('0, 1 and 2 cards are listed whole', () => {
    expect(collapse([], 1, [])).toEqual({ shown: [], hidden: 0 });
    expect(collapse(six.slice(0, 1), 1, ['a'])).toEqual({ shown: six.slice(0, 1), hidden: 0 });
    expect(collapse(six.slice(0, 2), 1, [])).toEqual({ shown: six.slice(0, 2), hidden: 0 });
  });
});
