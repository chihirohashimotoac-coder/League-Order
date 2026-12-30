import { ALGO_VERSION, CACHED_LEAGUES } from './config';
import { CUMULATIVE_RESULT_VERSION, appearances, computeCumulative, countedAppearances } from './cumulative';
import type { CumulativeSeasonInput } from './cumulative';
import { seasonBases } from './divisionBase';
import { computeMoneyball } from './eloEngine';
import { validateMatch } from './normalize';
import type { MoneyballLeagueResult, MoneyballMatchInput, PlayerBaseStats } from './types';
import { sameValue } from '../../utils/merge';
import { deviceTicket, ticketValid } from '../../storage/deviceTicket';

/**
 * 終了ゲーム (`match_cache`) と計算済みの結果 (`snapshot_cache`)。どの失敗も例外にしない
 * (保存できない端末でも、読んだ値の表示は続ける)。
 * 残すのは直近に保存した `CACHED_LEAGUES` リーグ分 (`pruneLeagues`)。
 */

export const MONEYBALL_DB_NAME = 'league_order_moneyball_db';
const MATCHES = 'match_cache';
const SNAPSHOTS = 'snapshot_cache';
const SEASONS = 'season_cache';
const CUMULATIVES = 'cumulative_cache';

export interface MoneyballSnapshot {
  key: string;
  leagueId: string;
  tournamentId: string;
  /** この結果の元データを n01 から取得した時刻 (保存した時刻ではない)。新旧の比較と画面の表示に使う。 */
  savedAt: number;
  /** 読めない行や使えないゲームがある一覧から作った: 保存で数えたゲームを失う置き換えはしない。 */
  partial?: boolean;
  /** 公式結果と行が一致するカード: ここから消えたゲームは、n01 で削除されたもの。 */
  settled?: string[];
  /** 同じ枠の行を最新だけに絞ってから計算した。旧版の保存にはなく、再試合を重ねて数えている可能性がある (枠を保存していないので区別できない)。 */
  replaysDropped?: boolean;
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

/** 別のタブの古い接続を待っている間の、開く要求の数と、まだ答えていない要求の取り消し。 */
let blocked = 0;
/** 別のタブの要求の後ろに並ぶと `onblocked` は来ない: 答えがなければ、待たされているとみなす。 */
const OPEN_WAIT_MS = 5000;
const waiting = new Set<(error: Error) => void>();

async function openDb(): Promise<IDBDatabase> {
  // 先の要求が待たされている間の要求には `onblocked` が来ないので、並べずに断る。
  if (blocked > 0) throw new Error('IndexedDB open blocked');
  const open = indexedDB.open(MONEYBALL_DB_NAME, 2);
  open.onupgradeneeded = () => {
    const stores = open.result.objectStoreNames;
    if (!stores.contains(MATCHES)) open.result.createObjectStore(MATCHES);
    if (!stores.contains(SNAPSHOTS)) open.result.createObjectStore(SNAPSHOTS, { keyPath: 'key' });
    if (!stores.contains(SEASONS)) open.result.createObjectStore(SEASONS, { keyPath: 'key' });
    if (!stores.contains(CUMULATIVES)) open.result.createObjectStore(CUMULATIVES, { keyPath: 'key' });
  };
  return new Promise((resolve, reject) => {
    let refused = false;
    let held = false;
    const refuse = (error: Error): void => {
      refused = true;
      reject(error);
    };
    const hold = (): void => {
      if (held) return;
      held = true;
      blocked += 1;
      for (const each of waiting) each(new Error('IndexedDB open blocked'));
    };
    const timer = setTimeout(hold, OPEN_WAIT_MS);
    const settled = (): void => {
      clearTimeout(timer);
      waiting.delete(refuse);
      if (held) blocked -= 1;
    };
    waiting.add(refuse);
    open.onsuccess = () => {
      settled();
      if (refused) open.result.close();
      else resolve(open.result);
    };
    open.onerror = () => {
      settled();
      reject(open.error);
    };
    // 別のタブの古い接続が閉じるのを待ち続けない (後ろに並んだ要求も)。待った後に開けた接続は、残さず閉じる。
    open.onblocked = hold;
  });
}

async function withDb<T>(run: (db: IDBDatabase) => Promise<T>): Promise<T | null> {
  try {
    const db = await openDb();
    try {
      return await run(db);
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

/** 書き込み用: 呼び出しの後に全データ削除が始まっていたら、書かない。 */
function writeDb<T>(run: (db: IDBDatabase) => Promise<T>): Promise<T | null> {
  const ticket = deviceTicket();
  return withDb(async (db) => (ticketValid(ticket) ? run(db) : null));
}

/** 全データ削除: 保存した試合と結果をすべて消す。ほかの操作と違い、消せなければ例外を投げる。 */
export async function clearMoneyballDatabase(): Promise<void> {
  const db = await openDb();
  try {
    const stores = [MATCHES, SNAPSHOTS, SEASONS, CUMULATIVES];
    const read = db.transaction(stores);
    const counts = await Promise.all(stores.map((name) => done(read.objectStore(name).count())));
    if (counts.every((count) => count === 0)) return;
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(stores, 'readwrite');
      for (const name of stores) tx.objectStore(name).clear();
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

const keysOf = (id: string): IDBKeyRange => IDBKeyRange.bound(`${id}|`, `${id}|\uffff`);

/**
 * `stored`: 保存した。`incomplete`: 今回の取得の欠けで先の保存を減らさないように見送った。`newer`: 先の保存のほうが新しく
 * 取得したので見送った。`failed`: 書けなかった。
 */
export type SaveOutcome = 'stored' | 'incomplete' | 'newer' | 'failed';

/**
 * そのシーズンの試合と結果を置き換える (n01 で削除された試合を残さない)。全試合そろったときだけ呼ぶ。
 * 次の場合は置き換えない: 保存のほうが新しく取得した / 保存で数えたゲームが、使えない形で一覧に残る (公式結果の
 * 件数が合っていても、削除ではない) / `settled` でないカードから消える / 欠けのない保存と数えるゲームが同じなのに
 * 欠けがある。`replaced`: 有効な再試合に置き換えられた行 (消えたとは数えない)。`listed`: 一覧にあったすべての行
 * (`matches` は、枠ごとに選んだ後の行)。
 * shortcut: 公式結果と行が合わないカード (未入力・不戦・手入力) のゲームを n01 が削除すると、
 * 合うまで保存も画面も更新されない (削除と欠けを区別できない)。
 */
export async function saveSnapshot(snapshot: Omit<MoneyballSnapshot, 'key'>, matches: readonly MoneyballMatchInput[], replaced: ReadonlySet<string> = new Set(), listed: ReadonlySet<string> = new Set(matches.map((match) => match.matchId))): Promise<SaveOutcome> {
  const outcome = await writeDb(
    (db) =>
      new Promise<SaveOutcome>((resolve, reject) => {
        const tx = db.transaction([MATCHES, SNAPSHOTS], 'readwrite');
        const key = `${snapshot.leagueId}|${snapshot.tournamentId}`;
        let answer: SaveOutcome = 'incomplete';
        // 確認と書き込みは同じトランザクション: 別のタブの保存が間に入らない。
        const held = tx.objectStore(SNAPSHOTS).get(key);
        const store = tx.objectStore(MATCHES);
        const finished = new Map(matches.filter((match) => match.finished).map((match) => [`${snapshot.tournamentId}|${match.matchId}`, match]));
        const write = (): void => {
          store.delete(keysOf(snapshot.tournamentId));
          for (const [id, match] of finished) store.put(match, id);
          tx.objectStore(SNAPSHOTS).put({ ...snapshot, key });
          answer = 'stored';
        };
        held.onsuccess = () => {
          const kept = held.result as MoneyballSnapshot | undefined;
          if (!kept) return write();
          const before = store.getAll(keysOf(snapshot.tournamentId));
          before.onsuccess = () => {
            const counted = new Set(matches.filter((match) => !validateMatch(match)).map((match) => match.matchId));
            const settled = new Set<string | null>(snapshot.settled);
            const lost = (match: MoneyballMatchInput): boolean => !validateMatch(match) && !counted.has(match.matchId) && !replaced.has(match.matchId) && (listed.has(match.matchId) || !settled.has(match.card));
            const saved = before.result as MoneyballMatchInput[];
            if (saved.some(lost)) return;
            // 旧版の保存 (`replaysDropped` なし) は、同じゲームでも作り直す。
            const complete = !kept.partial && !!kept.replaysDropped;
            const byId = (rows: readonly MoneyballMatchInput[]): Record<string, MoneyballMatchInput> => Object.fromEntries(rows.filter((match) => !validateMatch(match)).map((match) => [match.matchId, match]));
            if (complete && snapshot.partial && sameValue(byId(saved), byId(matches))) return;
            if (kept.savedAt > snapshot.savedAt) {
              answer = 'newer';
              return;
            }
            write();
          };
        };
        tx.oncomplete = () => resolve(answer);
        tx.onabort = () => reject(tx.error);
      }),
  );
  return outcome ?? 'failed';
}

/**
 * 保存した結果。`tournamentId` が分からない (オフラインでシーズン一覧を読めない) ときは、そのリーグの
 * 最後に保存したもの。計算式が変わっていれば、保存した試合と部門名から作り直す (そろわなければ読まない)。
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
    const matches = (await done(tx.objectStore(MATCHES).getAll(keysOf(found.tournamentId)))) as MoneyballMatchInput[];
    if (!found.divisions) return null;
    const result = computeMoneyball(matches, found.players, seasonBases(leagueId, found.divisions));
    // 数えたゲームが保存に残っていない: 残りだけで計算すると、所属も初期値も変わる。
    // shortcut: 使えるゲームの条件 (`validateMatch`) を変えた版では数が合わず、n01 から読み直すまで表示できない。条件を変えるときに見直す。
    return result.matchCount === found.result.matchCount ? { ...found, result } : null;
  });
}

/** 端末に保存した Elo+ があるか (`tournamentId` が分からなければ、そのリーグのどのシーズンでも)。 */
export interface SavedScopes {
  season: boolean;
  cumulative: boolean;
}

export async function savedScopes(leagueId: string, tournamentId: string | null): Promise<SavedScopes> {
  const found = await withDb(async (db) => {
    const range = tournamentId ? IDBKeyRange.only(seasonKey(leagueId, tournamentId)) : keysOf(leagueId);
    const tx = db.transaction([SNAPSHOTS, CUMULATIVES]);
    const [season, cumulative] = await Promise.all([done(tx.objectStore(SNAPSHOTS).count(range)), done(tx.objectStore(CUMULATIVES).count(range))]);
    return { season: season > 0, cumulative: cumulative > 0 };
  });
  return found ?? { season: false, cumulative: false };
}

/**
 * 保存を `CACHED_LEAGUES` リーグまでにする: 最後に取得した時刻 (`savedAt`) がいちばん古いリーグから、そのリーグの保存をすべて消す。
 * 表示のたびに保存し直すので、最後に見た順とほぼ同じ (オフラインで見ただけでは新しくならない)。`keep`: いま見ているリーグ。
 * `signal`: その画面を離れたら、消さずにやめる (移った先のリーグを消さない)。
 */
export async function pruneLeagues(keep: string, signal?: AbortSignal): Promise<void> {
  await writeDb(async (db) => {
    const stores = [SNAPSHOTS, SEASONS, CUMULATIVES];
    const leagueOf = (key: IDBValidKey): string => String(key).split('|')[0];
    const tx = db.transaction([MATCHES, ...stores], 'readwrite');
    const keys = await Promise.all(stores.map((name) => done(tx.objectStore(name).getAllKeys())));
    if (new Set(keys.flat().map(leagueOf)).size <= CACHED_LEAGUES) return;
    const used = new Map<string, number>();
    for (const name of stores) {
      for (const row of (await done(tx.objectStore(name).getAll())) as { leagueId: string; savedAt: number }[]) used.set(row.leagueId, Math.max(row.savedAt, used.get(row.leagueId) ?? 0));
    }
    if (signal?.aborted) return;
    used.set(keep, Infinity);
    const old = new Set([...used].sort(([, a], [, b]) => b - a).slice(CACHED_LEAGUES).map(([leagueId]) => leagueId));
    for (const [i, name] of stores.entries()) {
      for (const key of keys[i].filter((k) => old.has(leagueOf(k)))) {
        tx.objectStore(name).delete(key);
        // ゲームのキーは `シーズン ID|ゲーム ID`。
        if (name === SNAPSHOTS) tx.objectStore(MATCHES).delete(keysOf(String(key).split('|')[1]));
      }
    }
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
  });
}

/**
 * 取得して整えたシーズンの入力の形や、行の選び方が変わったら上げる (古い保存は読まず、取り直す)。
 * 4: 使えない新しい行 (未終了・片側空) が有効な行を隠したまま、確定した保存がありうる。
 */
export const SEASON_RECORD_VERSION = 4;

/** 通算の元になる、1 シーズン分の入力。 */
export interface SeasonRecord extends CumulativeSeasonInput {
  key: string;
  /** リーグ戦 (ディビジョンのある大会) か。年間王者決定戦などは通算に入れない。 */
  league: boolean;
  /** 試合一覧と 3DA を欠けなく読めた (まだ終了していなくてもよい)。欠けた読み込みで、欠けのない保存を置き換えない。 */
  complete: boolean;
  /** 終了したシーズンを、欠けなく読めた: 以後は n01 へ取りに行かない (永続)。 */
  final: boolean;
  savedAt: number;
  version: number;
}

export const seasonKey = (leagueId: string, tournamentId: string): string => `${leagueId}|${tournamentId}`;

/**
 * 保存した通算が数えたゲームが、シーズンの記録に残っていない。季ごとに比べる (別の季で増えた分と相殺しない)。
 * 進行中の季は通算の保存より後に更新されうるので、増えた分は欠けとしない。
 * shortcut: n01 が削除したゲームとは区別できず、通算を保存し直すまで読まない。`validateMatch` の条件を変えるときも見直す。
 */
const lostGames = (record: SeasonRecord, counted: CumulativeSnapshot | undefined): boolean => {
  const index = counted?.seasonIds.indexOf(record.tournamentId) ?? -1;
  return index >= 0 && appearances(record.matches) < countedAppearances(counted!.result, index, counted!.seasonIds.length);
};

/**
 * 通算の保存。シーズンごとの入力 (`final` なら不変) と、計算済みの結果。どの失敗も例外にしない。
 * shortcut: `final` のシーズンは n01 側で後から訂正されても読み直さない (通算は参考指標)。訂正を反映する
 * 手段が要るときは `version` を上げる。
 * `shownId`: 表示中の通算のシーズン。その保存が数えたゲームが欠けた記録は、ないものとして読み直させる。
 */
export async function loadSeasonRecord(leagueId: string, tournamentId: string, shownId?: string): Promise<SeasonRecord | null> {
  return withDb(async (db) => {
    const tx = db.transaction([SEASONS, CUMULATIVES]);
    const [found, counted] = (await Promise.all([
      done(tx.objectStore(SEASONS).get(seasonKey(leagueId, tournamentId))),
      shownId ? done(tx.objectStore(CUMULATIVES).get(seasonKey(leagueId, shownId))) : undefined,
    ])) as [SeasonRecord | undefined, CumulativeSnapshot | undefined];
    return found && found.version === SEASON_RECORD_VERSION && !lostGames(found, counted) ? found : null;
  });
}

/** `final` の保存は、ゲームの多い `final` でだけ上書きする (欠けた記録を直す)。欠けのない保存を欠けた取得で置き換えない。ほかは、新しい取得で置き換える (別のタブのほうが新しければ見送る)。 */
export async function saveSeasonRecord(record: SeasonRecord): Promise<void> {
  await writeDb(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(SEASONS, 'readwrite');
        const store = tx.objectStore(SEASONS);
        const held = store.get(record.key);
        held.onsuccess = () => {
          const kept = held.result as SeasonRecord | undefined;
          const repairs = kept?.final && record.final && appearances(record.matches) > appearances(kept.matches);
          // 欠けのない保存を優先する (取得を始めた順や時刻より)。同じ状態どうしなら新しいほう。
          if (!kept || kept.version !== SEASON_RECORD_VERSION || repairs || (!kept.final && (record.complete !== kept.complete ? record.complete : kept.savedAt <= record.savedAt))) store.put(record);
        };
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      }),
  );
}

export interface CumulativeSnapshot {
  key: string;
  leagueId: string;
  /** 通算の最後のシーズン (画面で選んでいたシーズン)。 */
  tournamentId: string;
  /** 通算に使ったシーズン (古い順)。 */
  seasonIds: string[];
  /** この結果の元データを n01 から取得した時刻。 */
  savedAt: number;
  result: MoneyballLeagueResult;
}

/** 別のタブが保存した、より新しい結果は上書きしない。 */
export async function saveCumulative(snapshot: Omit<CumulativeSnapshot, 'key'>): Promise<void> {
  const key = seasonKey(snapshot.leagueId, snapshot.tournamentId);
  await writeDb(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(CUMULATIVES, 'readwrite');
        const store = tx.objectStore(CUMULATIVES);
        const held = store.get(key);
        held.onsuccess = () => {
          const kept = held.result as CumulativeSnapshot | undefined;
          if (!kept || kept.savedAt <= snapshot.savedAt) store.put({ ...snapshot, key });
        };
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      }),
  );
}

/**
 * 保存した通算。`tournamentId` が分からない (オフラインでシーズン一覧を読めない) ときは、そのリーグの最後に
 * 保存したもの。計算式が変わっていれば、保存したシーズンの入力から作り直す (入力がそろわない・試合が欠けたなら読まない)。
 */
export function loadCumulative(leagueId: string, tournamentId: string | null): Promise<CumulativeSnapshot | null> {
  return withDb(async (db) => {
    const tx = db.transaction([SEASONS, CUMULATIVES]);
    const store = tx.objectStore(CUMULATIVES);
    const found: CumulativeSnapshot | undefined = tournamentId
      ? await done(store.get(seasonKey(leagueId, tournamentId)))
      : ((await done(store.getAll())) as CumulativeSnapshot[]).filter((s) => s.leagueId === leagueId).sort((a, b) => b.savedAt - a.savedAt)[0];
    if (!found) return null;
    if (found.result.algoVersion === CUMULATIVE_RESULT_VERSION) return found;
    const records = (await Promise.all(found.seasonIds.map((id) => done(tx.objectStore(SEASONS).get(seasonKey(leagueId, id)))))) as (SeasonRecord | undefined)[];
    if (records.some((r) => !r || r.version !== SEASON_RECORD_VERSION || !r.league || !r.complete || lostGames(r, found))) return null;
    return { ...found, result: computeCumulative(records as SeasonRecord[]) };
  });
}
