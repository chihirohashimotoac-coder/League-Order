// Shared Vitest setup. Kept deliberately small: the domain and optimizer need no
// environment at all, and the storage tests install their own IndexedDB shim.
import { beforeEach } from 'vitest';
import { WHATS_NEW_STORAGE_KEY } from '../components/whatsNew';

// 既存の画面テストは「今回のアップデート」を確認済みの状態から始める (案内そのものは whatsNew のテストで確かめる)。
beforeEach(() => {
  if (typeof window !== 'undefined') window.localStorage.setItem(WHATS_NEW_STORAGE_KEY, __APP_VERSION__);
});
