/// <reference types="vite/client" />

/** App version injected from package.json at build time. */
declare const __APP_VERSION__: string;
/** True only in a preview build made with PREVIEW_DEMO_N01=1 (n01 answered from demo data). */
declare const __PREVIEW_DEMO_N01__: boolean;

interface ImportMetaEnv {
  /** 01 Arrangement Support の公開版の URL (既定は本番の GitHub Pages)。ローカルの連携確認用。 */
  readonly VITE_ARRANGE_APP_URL?: string;
}
