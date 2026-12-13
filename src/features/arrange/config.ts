/**
 * Where 01 Arrangement Support lives (docs/ARRANGE_INTEGRATION.md).
 *
 * 01 Arrangement Support is the one source of its tactics: League Order opens its published
 * site (the app in アレンジ練習, its engine page for the game history) and never copies its
 * logic. The address is fixed at build time; `VITE_ARRANGE_APP_URL` points a local integration
 * check at a local build. The engine's origin is that address's own origin, compared exactly.
 */
export const ARRANGE_APP_URL: string = import.meta.env.VITE_ARRANGE_APP_URL || 'https://chihirohashimotoac-coder.github.io/01ArrangementSupport/';
export const ARRANGE_ORIGIN: string = new URL(ARRANGE_APP_URL).origin;
export const ARRANGE_ENGINE_URL: string = new URL('engine.html', ARRANGE_APP_URL).href;
/** What 01 Arrangement Support has published (its build's commit), read before each use of the engine. */
export const ARRANGE_ENGINE_VERSION_URL: string = new URL('engine-version.json', ARRANGE_APP_URL).href;
