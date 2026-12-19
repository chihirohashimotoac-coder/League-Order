import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { MatchesApi } from '../api';
import type { AnalyticsTransport } from '../../analytics/api/readApi';
import { RequestGovernor } from '../governor';
import { useSeasons } from './useMatchContext';

/** リーグを切り替えた直後の描画で、前のリーグのシーズン一覧・リーグ名を返さない (観戦ヘッダーの誤表示を防ぐ)。 */

afterEach(cleanup);

function api(): MatchesApi {
  const transport: AnalyticsTransport = {
    request: async (_operation, params) => ({
      result: 0,
      title: params.lgid === 'lg_A' ? 'Alpha League' : 'Beta League',
      list: [{ tdid: `t_${params.lgid}`, title: `${params.lgid} season`, status: 30, t_date: 0, createTime: 1 }],
    }),
  };
  return new MatchesApi({ transport, governor: new RequestGovernor(1_000) });
}

const flush = (): Promise<void> => act(async () => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
});

describe('useSeasons', () => {
  it('切り替えた最初の描画から、新しいリーグの読み込み中 (前のリーグの一覧を返さない)。リーグ名も返す', async () => {
    const shared = api();
    const seen: string[] = [];
    const { result, rerender } = renderHook(({ id }) => {
      const state = useSeasons(shared, id);
      seen.push(`${id}:${state.kind === 'ready' ? state.value.map((entry) => entry.tournamentId).join() : state.kind}`);
      return state;
    }, { initialProps: { id: 'lg_A' } });
    await flush();
    expect(result.current.kind).toBe('ready');
    expect(result.current.kind === 'ready' ? result.current.title : null).toBe('Alpha League');
    seen.length = 0;
    rerender({ id: 'lg_B' });
    expect(seen[0]).toBe('lg_B:loading');
    await flush();
    expect(result.current.kind === 'ready' ? result.current.value[0].tournamentId : null).toBe('t_lg_B');
    expect(result.current.kind === 'ready' ? result.current.title : null).toBe('Beta League');
    expect(seen.some((entry) => entry.startsWith('lg_B:t_lg_A'))).toBe(false);
  });
});
