import { ALGO_VERSION } from './config';
import { computeMoneyball } from './eloEngine';
import { normalizePlayerKey, validateMatch } from './normalize';
import type { MoneyballLeagueResult, MoneyballMatchInput, PlayerBaseStats } from './types';

/**
 * 終了ゲーム (`match_cache`) と計算済みの結果 (`snapshot_cache`)。どの失敗も例外にしない
 * (保存できない端末でも、読んだ値の表示は続ける)。
 * shortcut: 古いシーズンは消さない (1 シーズン数百 KB)。対象リーグを増やすときに上限を決める。
 */

export const MONEYBALL_DB_NAME = 'league_order_moneyball_db';
const MATCHES = 'match_cache';
const SNAPSHOTS = 'snapshot_cache';

export interface MoneyballSnapshot {
  key: string;
  leagueId: string;
  tournamentId: string;
  /** この結果の元データを n01 から取得した時刻。 */
  savedAt: number;
  /** 読めない行や使えないゲームがある一覧から作った: 保存で数えたゲームを失う置き換えはしない。 */
  partial?: boolean;
  /** 行の欠けはありえない一覧: 保存にあって一覧にないゲームは、n01 で削除されたもの。 */
  allRows?: boolean;
  /** 保存表示でどのシーズンかを示す。 */
  title?: string;
  /** 名前を出すためのチーム (`tpid`, 名前)。 */
  teams: [string, string][];
  /** ディビジョン名 (添字は選手の `division`)。 */
  divisions?: string[];
  players: PlayerBaseStats[];
  result: MoneyballLeagueResult;
}

const done = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

async function withDb<T>(run: (db: IDBDatabase) => Promise<T>): Promise<T | null> {
  try {
    const open = indexedDB.open(MONEYBALL_DB_NAME, 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore(MATCHES);
      open.result.createObjectStore(SNAPSHOTS, { keyPath: 'key' });
    };
    const db = await done(open);
    try {
      return await run(db);
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

const matchRange = (tournamentId: string): IDBKeyRange => IDBKeyRange.bound(`${tournamentId}|`, `${tournamentId}|\uffff`);

/** 今回も出場している選手の 3DA が、保存にはあるのに今回はない (stats の欠け)。 */
function losesStats(kept: MoneyballSnapshot, next: Omit<MoneyballSnapshot, 'key'>): boolean {
  const rated = (players: PlayerBaseStats[]): Set<string | null> => new Set(players.filter((p) => p.compositeStatsValue !== null).map(normalizePlayerKey));
  const [before, now] = [rated(kept.players), rated(next.players)];
  return next.result.players.some((p) => before.has(p.key) && !now.has(p.key));
}

/**
 * そのシーズンの試合と結果を置き換える (n01 で削除された試合を残さない)。全試合そろったときだけ呼ぶ。
 * 次の場合は置き換えない: 保存のほうが新しく取得した / 保存にある選手の 3DA が落ちる /
 * `partial` で、保存で数えたゲームが「使えない形で残る」か「行の欠けがありうる一覧から消える」。
 * shortcut: 行の欠けがありうる間は、n01 の削除と欠けを区別できず保存は更新されない (欠けが解消すれば更新)。
 */
export async function saveSnapshot(snapshot: Omit<MoneyballSnapshot, 'key'>, matches: readonly MoneyballMatchInput[]): Promise<boolean> {
  const saved = await withDb(
    (db) =>
      new Promise<boolean>((resolve, reject) => {
        const tx = db.transaction([MATCHES, SNAPSHOTS], 'readwrite');
        const key = `${snapshot.leagueId}|${snapshot.tournamentId}`;
        let written = false;
        // 確認と書き込みは同じトランザクション: 別のタブの保存が間に入らない。
        const held = tx.objectStore(SNAPSHOTS).get(key);
        const store = tx.objectStore(MATCHES);
        const finished = new Map(matches.filter((match) => match.finished).map((match) => [`${snapshot.tournamentId}|${match.matchId}`, match]));
        const write = (): void => {
          store.delete(matchRange(snapshot.tournamentId));
          for (const [id, match] of finished) store.put(match, id);
          tx.objectStore(SNAPSHOTS).put({ ...snapshot, key });
          written = true;
        };
        held.onsuccess = () => {
          const kept = held.result as MoneyballSnapshot | undefined;
          if (!kept) return write();
          if (kept.savedAt > snapshot.savedAt || losesStats(kept, snapshot)) return;
          if (!snapshot.partial) return write();
          const before = store.getAll(matchRange(snapshot.tournamentId));
          before.onsuccess = () => {
            const listed = new Set(matches.map((match) => match.matchId));
            const counted = new Set(matches.filter((match) => !validateMatch(match)).map((match) => match.matchId));
            const lost = (match: MoneyballMatchInput): boolean => !validateMatch(match) && !counted.has(match.matchId) && (!snapshot.allRows || listed.has(match.matchId));
            if (!(before.result as MoneyballMatchInput[]).some(lost)) write();
          };
        };
        tx.oncomplete = () => resolve(written);
        tx.onabort = () => reject(tx.error);
      }),
  );
  return saved === true;
}

/**
 * 保存した結果。`tournamentId` が分からない (オフラインでシーズン一覧を読めない) ときは、そのリーグの
 * 最後に保存したもの。計算式が変わっていれば、保存した試合から作り直す。
 */
export function loadSnapshot(leagueId: string, tournamentId: string | null): Promise<MoneyballSnapshot | null> {
  return withDb(async (db) => {
    // 結果と試合は同じトランザクションで読む (別の保存の試合と混ぜない)。
    const tx = db.transaction([MATCHES, SNAPSHOTS]);
    const snapshots = tx.objectStore(SNAPSHOTS);
    const found: MoneyballSnapshot | undefined = tournamentId
      ? await done(snapshots.get(`${leagueId}|${tournamentId}`))
      : ((await done(snapshots.getAll())) as MoneyballSnapshot[]).filter((s) => s.leagueId === leagueId).sort((a, b) => b.savedAt - a.savedAt)[0];
    if (!found) return null;
    if (found.result.algoVersion === ALGO_VERSION) return found;
    const matches = (await done(tx.objectStore(MATCHES).getAll(matchRange(found.tournamentId)))) as MoneyballMatchInput[];
    return { ...found, result: computeMoneyball(matches, found.players) };
  });
}
