import { readFileSync } from 'node:fs';

/**
 * E2E の既定の保存状態: 「今回のアップデート」をこの版で確認済みにしておく。
 * 案内は起動直後に画面を覆うため、案内そのものを見るテスト (`whatsNew.spec.ts`) 以外は確認済みから始める。
 * キーと値の意味は src/components/whatsNew.ts。
 */
export const APP_VERSION = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf-8')) as { version: string }).version;

/** `seen` を既定の版より新しくすると、どの版でも案内しない (公開サイトの版がチェックアウトと違う場合)。 */
export function whatsNewSeenState(baseURL: string, seen: string = APP_VERSION): { cookies: []; origins: { origin: string; localStorage: { name: string; value: string }[] }[] } {
  return {
    cookies: [],
    origins: [{ origin: new URL(baseURL).origin, localStorage: [{ name: 'league-order:whats-new-seen', value: seen }] }],
  };
}
