/**
 * 試合履歴の「アレンジ評価」を出すかどうか (端末ごとの表示設定)。
 *
 * ハリマルの表示設定と同じく、チームのデータ・JSON バックアップには含めず、この端末の
 * localStorage (`league-order:arrange-review`) にだけ保存する。初期値は ON。保存できない環境でも
 * 例外を出さず、その場の選択はこのタブの中では反映される。
 */
import { useSyncExternalStore } from 'react';

export const ARRANGE_REVIEW_STORAGE_KEY = 'league-order:arrange-review';

const listeners = new Set<() => void>();
let override: boolean | null = null;

function safeStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function readArrangeReviewEnabled(): boolean {
  if (override !== null) return override;
  try {
    return safeStorage()?.getItem(ARRANGE_REVIEW_STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

/** 保存できたら true (できなくても、このタブの表示は切り替わる)。 */
export function saveArrangeReviewEnabled(enabled: boolean): boolean {
  const storage = safeStorage();
  let saved = false;
  try {
    storage?.setItem(ARRANGE_REVIEW_STORAGE_KEY, enabled ? 'on' : 'off');
    saved = storage !== null;
  } catch {
    saved = false;
  }
  override = saved ? null : enabled;
  for (const listener of [...listeners]) listener();
  return saved;
}

/** タブ内だけの選択を消す。 */
export function resetArrangeReviewPreference(): void {
  override = null;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent): void => {
    if (event.key === ARRANGE_REVIEW_STORAGE_KEY || event.key === null) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

export function useArrangeReviewEnabled(): boolean {
  return useSyncExternalStore(subscribe, readArrangeReviewEnabled, () => true);
}
