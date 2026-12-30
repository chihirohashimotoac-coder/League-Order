import { useEffect, useState } from 'react';
import type { SeasonData } from '../matches/ui/useMatchContext';
import { savedScopes } from './cache';
import type { SavedScopes } from './cache';
import { hasTeamGame } from './completeness';

/**
 * Elo+ を出せるイベントか: チーム戦のリーグ戦 (部門表あり) で、メンバー ID 付きの終了したゲームが 1 件以上ある。
 * 個人戦・トーナメント・別のリーグのシーズンは `false`。まだ分からなければ `null`。
 */
export function isTeamLeague(data: SeasonData, leagueId: string): boolean | null {
  const { season } = data;
  if (season.leagueId !== leagueId || !season.teamGames || season.divisions.length === 0) return false;
  if (hasTeamGame(data)) return true;
  // 一覧を読み終えていない・読めないときは、公式結果があれば行われたゲームもあるとみなす
  // (読めない理由と再試行は Elo+ の画面で示す)。
  if (data.pending || data.gamesError || data.truncated) return season.results.size > 0 ? true : null;
  return false;
}

const NONE: SavedScopes = { season: false, cumulative: false };

/**
 * 観戦画面に Elo+ を出すか。`verdict`: いまの応答での判定 (`null` = 読み込み中・取得失敗)。
 * 分からない間は、直前の判定 (同じシーズンのもの。`loading` の間は同じリーグの別のシーズンのものも) か、
 * 端末に保存した Elo+ があるか (オフライン) で決める。
 */
export function useEloAvailable(leagueId: string | null, tournamentId: string | null, verdict: boolean | null, loading: boolean): { available: boolean; saved: SavedScopes } {
  const key = `${leagueId}|${tournamentId}`;
  const [last, setLast] = useState<{ leagueId: string | null; key: string; ok: boolean }>({ leagueId: null, key: '', ok: false });
  const [held, setHeld] = useState<{ key: string; saved: SavedScopes }>({ key: '', saved: NONE });
  useEffect(() => {
    if (verdict !== null) setLast({ leagueId, key, ok: verdict });
  }, [leagueId, key, verdict]);
  useEffect(() => {
    if (!leagueId || verdict !== null) return;
    let alive = true;
    void savedScopes(leagueId, tournamentId).then((saved) => alive && setHeld({ key, saved }));
    return () => {
      alive = false;
    };
  }, [leagueId, tournamentId, key, verdict]);
  // シーズンが決まった直後 (一覧が届いた) は、そのシーズンの保存を調べ終えるまで、リーグ全体で調べた答えを使う:
  // 一度「なし」にすると Elo+ の画面が消えて、開いていた状態 (絞り込みなど) を失う。
  const saved = held.key === key || held.key === `${leagueId}|null` ? held.saved : NONE;
  return { available: leagueId !== null && (verdict ?? ((last.ok && (last.key === key || (loading && last.leagueId === leagueId))) || saved.season || saved.cumulative)), saved };
}
