# 01 Arrangement Support との連携

League Order は、アレンジ（上がり方・残し方）の判断を **01 Arrangement Support（以下 01AS）** に任せる。
戦術データ・評価ロジックの正本は 01AS だけで、League Order はそれを呼び出して表示する。
01AS 側の仕様（プロトコル・応答の項目）は 01AS の `docs/INTEGRATION.md` を正とする。

| 機能 | 使う 01AS | League Order 側 |
| --- | --- | --- |
| アレンジ練習 | 公開版のアプリ（`index.html`）をそのまま iframe で表示 | `src/features/arrange/ArrangePage.tsx` |
| 観戦のアガリ候補 | 評価エンジン（`engine.html`）の `standard-routes` | `src/features/matches/routeTable.ts` |
| Leg 履歴のアレンジ評価 | 評価エンジンの `evaluate-rounds` | `src/features/arrange/review.ts` ほか |

01AS の公開 URL は `src/features/arrange/config.ts`（既定は本番 `https://chihirohashimotoac-coder.github.io/01ArrangementSupport/`）。
ビルド時に `VITE_ARRANGE_APP_URL` で差し替えられる（プレビュー確認用）。

## 1. 01AS の更新が League Order に届く流れ

- アレンジ練習・評価エンジンは、どちらも 01AS の公開版を**その場で読み込む**。01AS を更新して公開すれば、
  League Order を再ビルド・再デプロイしなくても反映される。
- 01AS は自身の Service Worker（スコープ `/01ArrangementSupport/`）と更新案内を持つ。League Order の
  Service Worker（スコープ `/League-Order/`）とは別で、互いのキャッシュ・更新に干渉しない。
- 両アプリは同じオリジン（`chihirohashimotoac-coder.github.io`）にあるが、localStorage のキーは
  01AS が `oas.*`、League Order が `league-order:*` で重ならない。

## 2. アレンジ練習（Phase 1）

- ホームの「その他の機能」・その他タブ・メニュー（アプリ）・チーム未登録時のホームから開く。下部ナビは変えない。
- 画面を開いたときだけ iframe を作る（遅延読み込み）。閉じると iframe は破棄される。01AS は TRAINING・
  SIMULATION の途中経過を自身で保存しているので、画面を離れても練習は失われない。
- 二重スクロールを避けるため、この画面だけはページ全体の高さをヘッダーと下部ナビの間に固定し、
  スクロールは iframe の中だけで行う。セーフエリアは既存の `--safe-top` / `--safe-bottom` を使う。
- 12 秒たっても読み込みが終わらないとき・オフラインのときは案内を出し、「再読み込み」と
  「単体アプリで開く ↗」を示す（ツールバーにも常に表示）。
- 戻る操作（ブラウザ・Android の戻る）: 開いたときに履歴を 1 件積む。戻るは、まず iframe の中の
  01AS の画面（タブ）をさかのぼり、その次に開く前の画面へ戻る（`useArrangeHistory.ts`）。
  League Order のボタンで離れた場合、積んだ履歴は残るが、戻るでそこに着いたときは読み飛ばす。

## 3. 観戦のアガリ候補（基準ルート表）

- 同梱の表 `standardRoutes.generated.ts`（`npx tsx scripts/import-standard-routes.ts <01AS のチェックアウト>` で 01AS の
  `src/integration/standardRouteTable.ts` から生成）を初回・オフライン用の予備にする。
- 観戦画面を開いたとき、端末に保存した表が 1 日以上前（または同梱の表のまま）なら、裏で評価エンジンに
  `standard-routes` を問い合わせ、受け取った表を検査（ダーツの表記・合計が残りと一致・最後がダブルかブル）して
  `localStorage`（`league-order:standard-routes`）に保存し、以後はそれを優先する。失敗したら今の表のまま。
- 3 本で上がれる残りには、基準ルートに加えて、01AS の CHECKOUT ランキングで基準ルートの次の案が
  推奨度 S・A のときだけ「別案」として並べる。表示中の表の版（01AS の版、または「同梱版」）も示す。

**残る二重管理**: 同梱の予備表だけは 01AS の表の写しである。01AS の基準ルートを変えたときは、
次に League Order を更新するときに同じコマンドで作り直す（作り直さなくても、通信できる端末では
最新の表が使われる）。

## 4. Leg 履歴のアレンジ評価（Phase 3）

- 試合の Leg タブで、**終了した 01 の Leg**（ブル決着の Leg を除く）を、ゲームの全 Leg を読み終えたときだけ
  対象にする。スコア表の下の「Leg N のアレンジ評価」を開いたときに初めて評価する（起動時に一括評価しない・
  n01 への通信は増やさない）。同じ記録の答えはセッション中キャッシュし、訂正された記録は別の問い合わせになる。
- 送るのは各ラウンドの数値だけ（開始の残り・得点・残り・本数・上がったか）。選手名・チーム名・n01 の ID は送らない。
  ルールは League Order の試合がすべてそうであるため **Double Out・セパレートブル** に固定する。
- 開始の残りは、Leg の開始点から順に前のラウンドの残りでつなぐ。記録が欠けた（ラウンド番号が飛んだ）後や、
  Leg の開始点が無いときは推測せず「判定不能」とする（開始が 351 以上と分かるものは対象外として数える）。
- 01AS の判定: 351 以上からのラウンドは対象外、0 点は BUST と無得点を区別できないので残し方を評価しない、
  記録のつじつまが合わないラウンドは評価しない。
- 表示: ラウンドごとに「開始 → 残り（またはアガリ）」と、チェックアウト機会・残りの段階などの印。開くと
  開始時の推奨・残した数字の性質と理由・3 本で届いた残し方・注記。最後に評価したエンジンの版とコミットを出す。
- **狙いの評価はしない**: 記録に狙いが無いので、狙いの推定・判断ミスの件数・判断精度・GOOD DECISION などは出さない。
  「残し方の評価」「結果の評価」として表示する。
- エンジンに届かない（タイムアウト・オフライン・版の不一致・応答の形が違う）ときは、そのパネルに理由と
  「再試行」を出すだけで、ほかの表示には影響しない。
- 設定画面の「アレンジ評価」で表示しないようにできる（`league-order:arrange-review`、端末だけ・バックアップ対象外）。

## 5. セキュリティ

- 評価エンジンへの送信は、宛先オリジンを 01AS のオリジンに指定する（`'*'` は使わない）。
- 受信は、オリジンが 01AS のオリジンと一致し、かつ送信元が自分で作ったエンジンの iframe のものだけを読む。
- 応答は項目ごとに型と値を検査し、合わないものは評価として表示しない。表示は React のテキストとしてだけ行う。
- 01AS 側も、許可した親オリジン（本番は `https://chihirohashimotoac-coder.github.io`）と親ウィンドウからの
  メッセージだけに答える。

## 6. マージ順序とロールバック

1. **01AS の PR を先にマージ**し、本番（GitHub Pages）に `engine.html` が出ることを確かめる。
   01AS 単体の動作は変わらない（`engine.html` を足しただけ）ので、先に出しても既存の利用者に影響しない。
2. その後 **League Order の PR をマージ**する。01AS が未更新のまま League Order だけ先に出た場合でも、
   アレンジ練習は表示でき、評価とアガリ候補の更新はタイムアウトして「評価できませんでした」・同梱の表になるだけで、
   ほかの機能は壊れない。

ロールバック:

- League Order だけ戻す: League Order の PR を revert すれば元に戻る（端末に残る `league-order:standard-routes` と
  `league-order:arrange-review` は使われなくなるだけ）。
- 01AS だけ戻す: 01AS の PR を revert すると評価エンジンが無くなり、League Order の評価は「評価できませんでした」、
  アガリ候補は端末に保存済みの表か同梱の表で動き続ける。
- 01AS の評価の中身だけを直す場合は 01AS 側の修正・公開だけでよい（League Order の再デプロイ不要）。

### 01AS の Service Worker が古い端末

01AS を以前に開いた端末では、古い Service Worker が `engine.html` を知らず、新しい Service Worker が有効になるまで
評価エンジンを読み込めないことがある（その間はタイムアウトになる）。アレンジ練習（または 01AS 単体）を一度開くと
01AS の更新案内が出て解消する。評価パネルのタイムアウト表示でも、このことを案内している。

## 7. 連携のプレビュー確認（ローカル）

01AS の Vercel プレビューは Vercel の認証がかかり、iframe に埋め込めない。そのため、本番と同じ
「同一オリジン・パス違い」の構成をローカルの静的サーバーで再現して確認する。

```bash
# 01AS（別のチェックアウト）: 親オリジンにローカルを許可してビルド
VITE_BASE_PATH=/01ArrangementSupport/ OAS_EMBED_PARENT_ORIGINS=http://localhost:4400 npm run build
# League Order: 01AS の URL をローカルに向けてビルド
VITE_ARRANGE_APP_URL=http://localhost:4400/01ArrangementSupport/ npm run build
```

両方の `dist` を `/01ArrangementSupport/` と `/League-Order/` に置いて、1 つの静的サーバー（ポート 4400）で配信し、
`http://localhost:4400/League-Order/` を開く。
