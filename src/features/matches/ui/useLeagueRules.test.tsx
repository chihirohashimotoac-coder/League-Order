import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { useLeagueRules } from './SetMatchPage';
import { parseLeagueJdo, type GameRow, type SeasonDocument } from '../parse';
import type { MatchesApi } from '../api';
import { saveArrangeReviewEnabled } from '../../arrange/preference';

const singles = { schid: 's4', label: 'シングルス1', matchType: '01', startScore: 501, numPart: 1 };
const doc = (leagueId: string | null): SeasonDocument =>
  ({ leagueId, tournamentId: 't_ab12_1', title: 'Season', softdarts: false, slots: [singles], divisionSlots: new Map([[1, [{ ...singles, schid: 'd1' }]]]) }) as unknown as SeasonDocument;
const apiOf = (leagueId: string | null, jdo: boolean | Error = true) => {
  const api = {
    season: vi.fn(async () => doc(leagueId)),
    leagueIsJdo: vi.fn(async () => {
      if (jdo instanceof Error) throw jdo;
      return jdo;
    }),
  };
  return api as typeof api & MatchesApi;
};
const row = (tmid: string, schid = 'd1') => ({ mid: 'm1', tmid, schid }) as unknown as GameRow;

beforeEach(() => {
  localStorage.clear();
  saveArrangeReviewEnabled(true);
});
afterEach(cleanup);

describe('useLeagueRules', () => {
  it('a league card: its division and game slot, and no JDO read for a league the rules name', async () => {
    const api = apiOf('lg_3qgW_6619');
    const { result } = renderHook(() => useLeagueRules(api, row('t_ab12_1_lg_1_x9_tA_tB')));
    await waitFor(() => expect(result.current).not.toBeNull());
    expect(result.current).toMatchObject({ leagueId: 'lg_3qgW_6619', division: 1, slot: { schid: 'd1' }, jdoEvent: null });
    expect(api.leagueIsJdo).not.toHaveBeenCalled();
  });

  it('a tournament game of another league: reads the JDO marker; no slot (the game is not a league card)', async () => {
    const api = apiOf('lg_mZGG_6253');
    const { result } = renderHook(() => useLeagueRules(api, row('t_ab12_1_ko_1_p1_p2')));
    await waitFor(() => expect(result.current).not.toBeNull());
    expect(result.current).toMatchObject({ leagueId: 'lg_mZGG_6253', division: null, slot: null, jdoEvent: true });
    expect(api.leagueIsJdo).toHaveBeenCalledWith('lg_mZGG_6253');
  });

  it('a failed JDO read is "not known" (null), never a JDO event', async () => {
    const api = apiOf('lg_mZGG_6253', new Error('offline'));
    const { result } = renderHook(() => useLeagueRules(api, row('t_ab12_1_ko_1_p1_p2')));
    await waitFor(() => expect(result.current).not.toBeNull());
    expect(result.current?.jdoEvent).toBeNull();
  });

  it('reads nothing when the review is turned off or the game is not a tournament one', async () => {
    const api = apiOf('lg_mZGG_6253');
    renderHook(() => useLeagueRules(api, row('n01-online-game')));
    saveArrangeReviewEnabled(false);
    renderHook(() => useLeagueRules(api, row('t_ab12_1_ko_1_p1_p2')));
    await Promise.resolve();
    expect(api.season).not.toHaveBeenCalled();
  });
});

describe('parseLeagueJdo', () => {
  it('true only for a positive integer season year', () => {
    const of = (jdo: unknown) => parseLeagueJdo({ result: 0, league: { lgid: 'lg_x', jdo } });
    expect(of(2026)).toBe(true);
    for (const value of [undefined, null, 0, -1, 2026.5, '2026']) expect(of(value)).toBe(false);
    expect(() => parseLeagueJdo({ result: 0 })).toThrow();
    expect(() => parseLeagueJdo({ result: -1, error: 'not found' })).toThrow();
  });
});
