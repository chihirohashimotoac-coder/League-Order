import { useEffect, useState } from 'react';
import type { SeasonData } from '../matches/ui/useMatchContext';
import { savedScopes } from './cache';
import type { SavedScopes } from './cache';
import { hasTeamGame } from './completeness';

/**
 * Elo+ を出せるイベントか: チーム戦のリーグ戦 (部門表あり) で、メンバー ID 付きの終了したゲームが 1 件以上ある。
 * 個人戦・トーナメント・別のリーグのシーズンは `false`。まだ分からなければ `null`。
 * 試合一覧を読めなかったときは出す (読めない理由と再試行を Elo+ の画面で示す)。
 */
export function isTeamLeague(data: SeasonData, leagueId: string): boolean | null {
  const { season } = data;
  if (season.leagueId !== leagueId || !season.teamGames || season.divisions.length === 0) return false;
  if (hasTeamGame(data.games) || data.gamesError || data.truncated) return true;
  // 公式結果があれば行われたゲームもある: 大きいリーグの一覧を読み終えるのを待たない。
  if (data.pending) return season.results.size > 0 ? true : null;
  return false;
}

const NONE: SavedScopes = { season: false, cumulative: false };

/**
 * 観戦画面に Elo+ を出すか。`verdict`: いまの応答での判定 (`null` = 読み込み中・取得失敗)。
 * 分からない間は、同じリーグの直前の判定か、端末に保存した Elo+ があるか (オフライン) で決める。
 */
export function useEloAvailable(leagueId: string | null, tournamentId: string | null, verdict: boolean | null): { available: boolean; saved: SavedScopes } {
  const key = `${leagueId}|${tournamentId}`;
  const [last, setLast] = useState<{ leagueId: string | null; ok: boolean }>({ leagueId: null, ok: false });
  const [held, setHeld] = useState<{ key: string; saved: SavedScopes }>({ key: '', saved: NONE });
  useEffect(() => {
    if (verdict !== null) setLast({ leagueId, ok: verdict });
  }, [leagueId, verdict]);
  useEffect(() => {
    if (!leagueId || verdict !== null) return;
    let alive = true;
    void savedScopes(leagueId, tournamentId).then((saved) => alive && setHeld({ key, saved }));
    return () => {
      alive = false;
    };
  }, [leagueId, tournamentId, key, verdict]);
  const saved = held.key === key ? held.saved : NONE;
  return { available: leagueId !== null && (verdict ?? ((last.leagueId === leagueId && last.ok) || saved.season || saved.cumulative)), saved };
}
