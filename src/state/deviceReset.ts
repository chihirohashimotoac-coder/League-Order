import { applyTheme, readTheme, THEME_STORAGE_KEY } from '../components/theme';
import { resetWhatsNew, WHATS_NEW_STORAGE_KEY } from '../components/whatsNew';
import { ARRANGE_REVIEW_STORAGE_KEY, resetArrangeReviewPreference } from '../features/arrange/preference';
import { MATCH_RULES_STORAGE_PREFIX } from '../features/arrange/matchRules';
import { HARIMARU_STORAGE_KEY, resetHarimaruPreference } from '../features/harimaru/preference';
import { replaceWatchLink } from '../features/matches/watchLink';
import { STORE_NAMES, storageKeyOf, type BackendKind } from '../storage/db';
import { adoptDeviceTicket, renewDeviceTicket } from '../storage/deviceTicket';
import { IDENTITY_STORAGE_PREFIX } from '../features/analytics/identityKey';
import { ROUTE_TABLE_ASKED_KEY, ROUTE_TABLE_STORAGE_KEY } from '../features/matches/routeTableKeys';

/**
 * 全データ削除のうち、本体のデータベース (`Repository.replaceAll`) の外にあるもの。
 *
 * 消すのは League Order が作った、ここに挙げたものだけ。同じオリジンには別のアプリ (01 Arrangement Support)
 * のデータもありうるので、`localStorage.clear()` や、知らないキー・データベースの削除はしない。
 * オフラインで開くための配信ファイルのキャッシュ (Service Worker) も残す。
 */

const KEYS = [THEME_STORAGE_KEY, HARIMARU_STORAGE_KEY, ARRANGE_REVIEW_STORAGE_KEY, WHATS_NEW_STORAGE_KEY, ROUTE_TABLE_STORAGE_KEY, ROUTE_TABLE_ASKED_KEY];
const PREFIXES = [MATCH_RULES_STORAGE_PREFIX, IDENTITY_STORAGE_PREFIX];

/** 画面に示す削除の対象。 */
export const RESET_TARGETS = [
  'チーム・メンバー・フォーマット・ペア設定・オーダーの履歴・シーズン累計と台帳',
  '観戦の対象・注目選手・自分として保存した選手・分析と比較の条件・リーグ規則の回答・オーダーの設定',
  '本人照合と試合ごとのルールの指定・表示テーマ・ハリマル・アレンジ評価などの表示設定',
  '分析・Elo+・n01・基準ルートのキャッシュ',
];

function removeKeys(kind: BackendKind | null): void {
  const own = new Set(KEYS);
  // 以前に localStorage へ退避していたときの運営データ。いまの保存先が localStorage なら本体が消す。
  if (kind === 'indexeddb') for (const store of STORE_NAMES) own.add(storageKeyOf(store));
  const names = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)!);
  for (const name of names) if (own.has(name) || PREFIXES.some((prefix) => name.startsWith(prefix))) localStorage.removeItem(name);
}

/**
 * 本体の外のデータを消す。消せなかったものの名前を返す (空なら成功)。何度でもやり直せる。
 * 本体より先に行う: 失敗したら本体には手を付けず、同じ画面からもう一度試せるようにする。
 */
export async function clearDeviceData(kind: BackendKind | null): Promise<string[]> {
  const areas: [string, () => void | Promise<void>][] = [
    ['端末の設定', () => {
      if (typeof localStorage === 'undefined') return;
      renewDeviceTicket();
      removeKeys(kind);
    }],
    // キャッシュは本体とは別のデータベース: 本体が localStorage に退避していても、残っていることがある。
    // 設定によっては `indexedDB` に触るだけ (typeof も) で例外になるので、1 つずつの中で確かめる。
    ['分析のキャッシュ', async () => {
      if (typeof indexedDB !== 'undefined') await (await import('../features/analytics/cache/analyticsCache')).clearAnalyticsDatabase();
    }],
    ['Elo+ のキャッシュ', async () => {
      if (typeof indexedDB !== 'undefined') await (await import('../features/moneyball/cache')).clearMoneyballDatabase();
    }],
  ];
  const failed: string[] = [];
  for (const [label, clear] of areas) {
    try {
      await clear();
    } catch {
      failed.push(label);
    }
  }
  return failed;
}

/** 本体の削除まで終わった後: このタブの表示と、覚えている値を初期値に戻す。1 つの失敗で、残りをやめない。 */
export function resetDeviceState(): void {
  const steps = [adoptDeviceTicket, resetHarimaruPreference, resetArrangeReviewPreference, resetWhatsNew, () => applyTheme(readTheme()), () => replaceWatchLink(null)];
  for (const step of steps) {
    try {
      step();
    } catch (error) {
      // 保存したデータは削除済み。残るのはこのタブの表示だけで、開き直せば初期値になる。
      console.error('表示を初期値に戻せませんでした', error);
    }
  }
}
