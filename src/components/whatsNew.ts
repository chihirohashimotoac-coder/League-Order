import { CHANGELOG, releaseNotes, type ChangelogEntry } from '../data/changelog';

/**
 * 「今回のアップデート」を確認済みの版 (この端末の localStorage)。
 *
 * - 確認済みの版が起動中の版より古い (または記録がない) ときだけ、利用者向けの項目を案内する。
 * - 旧版へ戻した (確認済みの版のほうが新しい) ときは案内しない。
 * - 確認済みの版より新しい項目は、飛ばした版の分もまとめて出す。記録がない・読めない端末には、起動した版の分だけ。
 * - 保存できない環境でもアプリは動き、同じ起動中は `dismissedThisRun` で 2 回目を開かない。
 */
export const WHATS_NEW_STORAGE_KEY = 'league-order:whats-new-seen';

let dismissedThisRun = false;

function safeStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** "1.13.0" → [1, 13, 0]。数字 3 つ (先頭の 0 なし) でなければ null。 */
function parseVersion(value: string): number[] | null {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(value);
  return match ? match.slice(1).map(Number) : null;
}

/** a < b なら負、同じなら 0、a > b なら正。読めない版は最も古いものとして扱う。 */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return (pa ? 1 : 0) - (pb ? 1 : 0);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}

export function readSeenVersion(storage: Pick<Storage, 'getItem'> | null = safeStorage()): string | null {
  try {
    return storage?.getItem(WHATS_NEW_STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
}

/** 案内する項目 (なければ空)。 */
export function pendingWhatsNew(
  version: string,
  seen: string | null,
  log: readonly ChangelogEntry[] = CHANGELOG,
): ChangelogEntry[] {
  if (dismissedThisRun) return [];
  if (seen !== null && compareVersions(seen, version) >= 0) return [];
  if (seen === null || !parseVersion(seen)) return releaseNotes(version, log);
  return log.filter((entry) => !entry.internal && compareVersions(entry.version, seen) > 0 && compareVersions(entry.version, version) <= 0);
}

/**
 * その版を確認済みにする。保存できなくても、この起動中は再表示しない。
 * 別のタブで新しい版を確認済みなら、古い版で上書きしない (古いタブで閉じても新しい版の記録が残る)。
 */
export function markWhatsNewSeen(version: string, storage: Pick<Storage, 'getItem' | 'setItem'> | null = safeStorage()): void {
  dismissedThisRun = true;
  try {
    const seen = storage?.getItem(WHATS_NEW_STORAGE_KEY) ?? null;
    if (seen !== null && compareVersions(seen, version) > 0) return;
    storage?.setItem(WHATS_NEW_STORAGE_KEY, version);
  } catch {
    // 保存できない環境 (プライベートモードなど): 次の起動でもう一度案内する。
  }
}

/** テスト用: 起動中の記録を消す。 */
export function resetWhatsNewForTest(): void {
  dismissedThisRun = false;
}
