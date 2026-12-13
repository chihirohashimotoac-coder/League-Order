/**
 * Imports the standard checkout routes (基準ルート) and the second candidates of 01 Arrangement Support
 * (https://github.com/chihirohashimotoac-coder/01ArrangementSupport) into
 * src/features/matches/standardRoutes.generated.ts.
 *
 *   npx tsx scripts/import-standard-routes.ts <path to a checkout of 01ArrangementSupport>
 *
 * It runs that repository's own table builder (`buildStandardRouteTable`, the one its engine
 * answers with), so the routes are exactly the ones it shows — Excel first candidates for 41–170,
 * the approved rules for 2–40 and for two darts left at 51–70, and the ranking's next route when
 * it is graded S or A — and records where each came from. Nothing is edited by hand; re-run to
 * update. This bundled table is only the first-run / offline fallback: the live sheet uses the
 * table fetched from the engine when it has one (`src/features/matches/routeTable.ts`).
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const repo = resolve(process.argv[2] ?? '');
const commit = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD']).toString().trim();
const origin = execFileSync('git', ['-C', repo, 'remote', 'get-url', 'origin']).toString().trim();
if (!/01arrangementsupport/iu.test(origin)) throw new Error(`not 01ArrangementSupport: ${origin}`);

type Table = {
  three: Record<number, { route: readonly string[]; source: string; review: string; second: { route: readonly string[]; grade: string } | null }>;
  two: Record<number, { route: readonly string[]; source: string; review: string }>;
};
// The table is built by 01 Arrangement Support itself (`buildStandardRouteTable`, the same function its
// engine answers League Order with), so no rule for building it lives in this repository.
const module = (await import(pathToFileURL(resolve(repo, 'src/integration/standardRouteTable.ts')).href)) as {
  buildStandardRouteTable(): Table;
};
const table = module.buildStandardRouteTable();
const line = (left: string, entry: { route: readonly string[]; source: string; review: string }, extra = ''): string =>
  `  ${left}: { route: ${JSON.stringify(entry.route)}, source: '${entry.source}', review: '${entry.review}'${extra} },`;
const three = Object.entries(table.three).map(([left, entry]) =>
  line(left, entry, entry.second ? `, second: { route: ${JSON.stringify(entry.second.route)}, grade: '${entry.second.grade}' }` : ''),
);
const two = Object.entries(table.two).map(([left, entry]) => line(left, entry));

const out = `/**
 * 自動生成ファイル — 直接編集しないこと (scripts/import-standard-routes.ts で再生成)。
 *
 * 基準ルート (Standard Route): 01 Arrangement Support の基準ルートをそのまま取り込んだもの。
 *   出典   : ${origin.replace(/\.git$/u, '')}
 *   commit : ${commit}
 *   取得元 : src/integration/standardRouteTable.ts (buildStandardRouteTable。連携エンジンが返す表と同じ)
 *   source : excel-first-candidate = 41〜170 の Excel 第1候補 (source of truth)
 *            derived-rule-v1       = 2〜40 の導出ルール (人間承認 v1)
 *            derived-two-dart-v2   = 残り 2 本・51〜70 の切り替え (人間承認 v2)
 *   second : CHECKOUT ランキングで基準ルートの次の案 (推奨度 S・A のときだけ)
 *   表記   : S/D/T + 数字、SB = シングルブル (25)、BULL = ダブルブル (50)
 * 観戦画面は、連携エンジンから取得できた最新の表を優先し、この表は初回・オフライン時の予備として使う
 * (src/features/matches/routeTable.ts)。
 * 「PDC 公式ルート」ではなく「基準ルート」と呼ぶ (出典元の docs/CHECKOUT_DATA_POLICY.md)。
 */

export interface StandardRoute {
  readonly route: readonly string[];
  readonly source: 'excel-first-candidate' | 'derived-rule-v1' | 'derived-two-dart-v2';
  readonly review: string;
  /** Three darts only: the next route of the CHECKOUT ranking, when its grade is S or A. */
  readonly second?: { readonly route: readonly string[]; readonly grade: 'S' | 'A' };
}

export const STANDARD_ROUTES_COMMIT = '${commit}';

/** Three darts in hand: every finishable LEFT 2〜170 (bogey numbers are absent). */
export const STANDARD_ROUTES: Readonly<Record<number, StandardRoute>> = {
${three.join('\n')}
};

/** Two darts in hand: only where the route differs from the three-dart one. */
export const STANDARD_ROUTES_TWO_DARTS: Readonly<Record<number, StandardRoute>> = {
${two.join('\n')}
};
`;
writeFileSync(resolve('src/features/matches/standardRoutes.generated.ts'), out);
console.log(`wrote ${three.length} three-dart and ${two.length} two-dart routes from ${commit}`);
