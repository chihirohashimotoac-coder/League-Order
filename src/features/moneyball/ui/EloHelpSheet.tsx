import { Sheet } from '../../../components/ui';
import { BASE_K, CUMULATIVE_SEASONS, DEFAULT_MIN_MATCHES, INITIAL_ELO, SOFT_RESET_KEEP, TAG_RULES, UPSET_ELO_DIFF_THRESHOLD } from '../config';

/** 相手チームの平均 Elo が `diff` 高いシングルスで、勝つと増える点 (負けると `loss` 減る)。 */
function singles(diff: number): { win: number; loss: number } {
  const expected = 1 / (1 + 10 ** (diff / 400));
  return { win: Math.round(BASE_K * (1 - expected)), loss: Math.round(BASE_K * expected) };
}

const kEff = (size: number): string => (BASE_K / size).toFixed(2).replace(/\.00$/u, '');
const percent = (rate: number): string => `${Math.round(rate * 100)}%`;

/** 「Elo算出定義」: 解説と計算式。数値は計算に使う定数 (`config.ts`) から出す。 */
export function EloHelpSheet({ onClose }: { onClose: () => void }): React.JSX.Element {
  const even = singles(0);
  const stronger = singles(200);
  const weaker = singles(-200);
  const reset = (elo: number): number => INITIAL_ELO + SOFT_RESET_KEEP * (elo - INITIAL_ELO);
  return (
    <Sheet title="Elo算出定義" onClose={onClose} variant="modal" className="elo-help">
      {/* 本文はスクロールするので、キーボードでも読めるようにフォーカスできるようにする。 */}
      <div className="elo-help-columns" tabIndex={0}>
        <section aria-labelledby="elo-help-easy">
          <h3 id="elo-help-easy">解説</h3>
          <p>
            全員が <strong>{INITIAL_ELO}点</strong>からスタートします。勝つと相手から点をもらい、負けると相手へ渡します。
          </p>
          <p>相手の強さで、増える点・減る点が変わります (シングルスの目安)。</p>
          <ul>
            <li>
              同じくらいの相手: 勝ち <strong>+{even.win}</strong> / 負け <strong>-{even.loss}</strong>
            </li>
            <li>
              格上 (+200点) の相手: 勝ち <strong>+{stronger.win}</strong> 前後 (大金星) / 負け <strong>-{stronger.loss}</strong> 前後 (ダメージ小)
            </li>
            <li>
              格下 (-200点) の相手: 勝ち <strong>+{weaker.win}</strong> 前後 / 負け <strong>-{weaker.loss}</strong> 前後
            </li>
          </ul>
          <p>
            人数が多いゲームほど 1 人分の重みは小さくなります。シングルス 100%、ダブルス 50% (同じくらいの相手に勝つと +{even.win / 2})、ガロン 25% (同じく +{even.win / 4})。
          </p>
          <p>
            <strong>通算 (直近の最大{CUMULATIVE_SEASONS}季)</strong>では、シーズンが変わるときに {INITIAL_ELO}点からの差を {percent(SOFT_RESET_KEEP)} に縮めて次を始めます (例: 1700 → {reset(1700)})。
          </p>
        </section>
        <section aria-labelledby="elo-help-detail">
          <h3 id="elo-help-detail">計算式</h3>
          <dl>
            <dt>初期値と K</dt>
            <dd>
              初期値 {INITIAL_ELO}、<code>K = {BASE_K}</code>、実効値 <code>K_eff = {BASE_K} / N</code> (N は 1 チームの人数。1v1: {kEff(1)}、2v2: {kEff(2)}、3v3: {kEff(3)}、4v4: {kEff(4)})
            </dd>
            <dt>期待勝率</dt>
            <dd>
              <code>E_A = 1 / (1 + 10^((R_B - R_A) / 400))</code>
              <br />
              R は、そのゲームに出たメンバーの平均 Elo (対戦前)。
            </dd>
            <dt>変動量</dt>
            <dd>
              <code>ΔR = K_eff × (S_A - E_A)</code>
              <br />S は勝ち 1 / 引き分け 0.5 / 負け 0。A チーム全員に +ΔR、B チーム全員に -ΔR を加えます (勝った側が増え、負けた側が同じだけ減るゼロサム)。試合は開始時刻の順 (同時刻は試合 ID 順) に計算します。通算は古いシーズンから順に計算します。
            </dd>
            <dt>シーズン切替のソフトリセット (通算のみ)</dt>
            <dd>
              <code>
                R_next = {INITIAL_ELO} + {SOFT_RESET_KEEP} × (R_prev - {INITIAL_ELO})
              </code>
              <br />
              出場のない選手にも適用します。
            </dd>
            <dt>タグ ({DEFAULT_MIN_MATCHES}試合以上の選手が対象)</dt>
            <dd>
              ジャイアントキラー: 対戦前の相手チームの平均 Elo が、自チームの平均より {UPSET_ELO_DIFF_THRESHOLD} 以上高い対戦が {TAG_RULES.giantKiller.minUpsetGames} 戦以上で、勝率 {percent(TAG_RULES.giantKiller.minWinRate)} 以上。Upset pt は、その勝ちの <code>Σ w × (1 - E)</code> (w = 1 / N)。
            </dd>
            <dd>
              接戦に強い: 勝った側が 2 Leg 以上を取り、1 Leg 差で決まった試合 (ディサイダー。例: 2-1、3-2) が {TAG_RULES.clutchWinner.minDeciders} 戦以上で、勝率 {percent(TAG_RULES.clutchWinner.minWinRate)} 以上。
            </dd>
            <dt>勝負強さ</dt>
            <dd>
              <code>Elo のパーセンタイル順位 − 3DA のパーセンタイル順位</code>
              <br />
              {DEFAULT_MIN_MATCHES}試合以上で 3DA のある選手が対象 (比べる相手がいないときは出ません。同じ値は中間の順位)。同じディビジョン内で比べます (通算でディビジョンがつながっているときはリーグ全体)。通算の 3DA は、各シーズンの値を出場ゲーム数で重み付けした平均です。
            </dd>
            <dt>対戦強度 (SoS)</dt>
            <dd>対戦相手チームの平均 Elo (対戦前) の、w = 1 / N で重み付けした平均。</dd>
          </dl>
        </section>
      </div>
    </Sheet>
  );
}
