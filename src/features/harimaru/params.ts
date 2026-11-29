/**
 * ハリマルの調整用パラメータ (PR1)。
 *
 * ここにある確率・時間・速度は、プレビュー確認で調整するための**暫定値**であり、ユーザーが確定した
 * 値ではない (確定仕様は「全高 20 CSS px」と「気まぐれさ」「閲覧・操作を妨げない」こと)。
 * 値を変えても既存機能には影響しない。テストは乱数と時計を差し替えて全分岐を再現する。
 */
export const SPRITE = {
  /** 1 コマの表示枠 (CSS px)。キャラクターの可視高さは最大 20 CSS px (素材の透明余白を除く)。 */
  width: 30,
  height: 20,
  /** 素材の左右の透明余白 (CSS px, 実測 2.3〜3.0)。足場の判定では可視部分だけを数える。 */
  sideInset: 2,
} as const;

export interface BehaviorParams {
  /** 行動ごとの基本の重み (相対値)。idle・rest は「何もしない・休む」。 */
  weights: {
    idle: number;
    rest: number;
    look: number;
    walk: number;
    run: number;
    hop: number;
    jump: number;
    hide: number;
    sleep: number;
    groom: number;
    stretch: number;
  };
  /** 直前と同じ行動の重みに掛ける係数 / 直前 2 回とも同じときの係数 (機械的な連続を防ぐ)。 */
  repeatPenalty: number;
  repeatTwicePenalty: number;
  /** 動く行動 (歩く・走る・跳ねる・ジャンプ) のあとに、動く行動の重みに掛ける係数。2 回続いたら 0。 */
  afterMovingPenalty: number;
  /** 静かな行動 (待機・見回す・毛づくろい・伸び) のあとに、静かな行動の重みに掛ける係数 (無操作になるまで。2 回続いたら 0)。 */
  afterQuietPenalty: number;
  /** 無操作がこの時間続くと、眠る重みを sleepWhenInactive に上げる (それまでは眠り・伏せて休むを選ばない)。 */
  inactiveSleepAfterMs: number;
  sleepWhenInactive: number;
  /** 待機の長さ (最小・最大)。 */
  idleMs: [number, number];
  /** 眠りの長さ (最小・最大)。 */
  sleepMs: [number, number];
  /** 伏せて休む・周囲を見る・カード裏に隠れている長さ (最小・最大)。 */
  restMs: [number, number];
  lookMs: [number, number];
  hiddenMs: [number, number];
  /** 隠れる前に足場の端まで歩く確率 (画面の外へ消えるように見せる)。 */
  walkToEdgeChance: number;
  /** 歩く距離 (最小・最大, CSS px)。最小距離を取れない足場では歩かない。 */
  walkDistance: [number, number];
  /** 歩く速さ (CSS px / 秒)。歩行 4 コマの 1 周期で進む距離と合わせ、足が滑って見えないようにする。 */
  walkSpeed: number;
  /** 駆け足の距離 (最小・最大) と速さ。 */
  runDistance: [number, number];
  runSpeed: number;
  /** 歩き終わりに、カードの縁で足を滑らせてしがみつく確率 (安全に滑れる場所だけ)。 */
  slipChance: number;
  /** 眠っている途中に、寝ぼけて落ちそうになる確率 (1 回の眠りにつき 1 回まで)。 */
  sleepyFallChance: number;
}

export const DEFAULT_BEHAVIOR: BehaviorParams = {
  weights: { idle: 3, rest: 1.2, look: 1.5, walk: 3.5, run: 0.45, hop: 0.3, jump: 2, hide: 0.2, sleep: 0.35, groom: 0.8, stretch: 0.6 },
  repeatPenalty: 0.4,
  repeatTwicePenalty: 0.12,
  afterMovingPenalty: 0.5,
  afterQuietPenalty: 0.35,
  inactiveSleepAfterMs: 45_000,
  sleepWhenInactive: 6,
  idleMs: [1_200, 3_500],
  sleepMs: [12_000, 40_000],
  restMs: [6_000, 16_000],
  lookMs: [1_500, 3_000],
  hiddenMs: [800, 2_000],
  walkToEdgeChance: 0.4,
  walkDistance: [30, 160],
  walkSpeed: 20,
  runDistance: [40, 180],
  runSpeed: 64,
  slipChance: 0.05,
  sleepyFallChance: 0.3,
};

export interface AnimationParams {
  /** 歩行 1 コマの時間 (素材 v0.2 のプレビューで確認した値)。 */
  walkFrameMs: number;
  /** 眠りへ移るコマ / 目覚めるコマの時間。 */
  sleepFrameMs: number;
  wakeFrameMs: number;
  /** 待機中の瞬きの間隔 (最小・最大) と長さ。 */
  blinkEveryMs: [number, number];
  blinkMs: number;
  /** 表示・非表示のフェード時間 (CSS と合わせる)。 */
  fadeMs: number;
  /** 駆け足 1 コマの時間 (歩行コマを速く再生する)。 */
  runFrameMs: number;
  /** その場で跳ねる高さと 1 回の時間。喜ぶときは 2 回。 */
  hopHeight: number;
  hopMs: number;
  /** ジャンプの頂点の高さ (踏切・着地のどちらか高い方から) と、水平 1px あたりの時間。 */
  jumpApex: number;
  jumpMsPerPx: number;
  jumpMinMs: number;
  /** カード裏へ沈む・顔を出す時間と、顔を出すときに見せる高さ (耳と目)。 */
  sinkMs: number;
  peekVisible: number;
  /** 周囲を見るときに向きを変える間隔 (最小・最大)。 */
  lookTurnMs: [number, number];
  /** 縁にしがみついている長さ (最小・最大)。後ろ足をバタバタさせてから、よじ登る。 */
  hangMs: [number, number];
  /** カーソルにぶら下がっている最長の時間と、跳びついて戻る 1 回の時間。 */
  cursorHangMs: [number, number];
  cursorLeapMs: number;
}

export const DEFAULT_ANIMATION: AnimationParams = {
  walkFrameMs: 170,
  sleepFrameMs: 500,
  wakeFrameMs: 260,
  blinkEveryMs: [3_500, 6_500],
  blinkMs: 160,
  fadeMs: 240,
  runFrameMs: 85,
  hopHeight: 6,
  hopMs: 260,
  jumpApex: 14,
  jumpMsPerPx: 6,
  jumpMinMs: 360,
  sinkMs: 420,
  peekVisible: 11,
  lookTurnMs: [900, 1_800],
  hangMs: [1_100, 2_400],
  cursorHangMs: [1_600, 3_200],
  cursorLeapMs: 240,
};

export interface TerrainParams {
  /** キャラクターの上・左右に空ける余白 (CSS px)。文字や操作部品にぎりぎりまで寄せない。 */
  clearanceTop: number;
  clearanceSide: number;
  /** 足場の角 (角丸) を避ける最小の内側余白 (CSS px)。 */
  cornerInset: number;
  /**
   * 同じ段の足場を 1 本につなぐのに必要な、角丸の内側 (両端から cornerInset を除いた範囲) どうしの重なり (CSS px)。
   * カードの中の同じ高さの枠などだけをつなぐ。隙間のある・角丸どうしが接する・浅く重なるだけの継ぎ目はつながない
   * (つなぐと、隙間と角丸の上を足元の高さが変わらないまま歩いて、空中を踏んで見える)。継ぎ目は、安全なジャンプで
   * 渡るか、その手前で止まる。
   */
  minJoinOverlap: number;
  /** 同じ高さの段とみなす上辺の差 (CSS px)。ホバーで 2px 浮いたタイルも同じ列のまま歩ける。 */
  rowTolerance: number;
  /** 足場として使う最小の幅 (可視部分 + 余白)。 */
  minSegmentWidth: number;
  /** ジャンプできる水平の隙間・上る高さ・下りる高さの上限 (CSS px)。 */
  jumpMaxGap: number;
  jumpMaxRise: number;
  jumpMaxDrop: number;
}

export const DEFAULT_TERRAIN: TerrainParams = {
  clearanceTop: 3,
  clearanceSide: 4,
  cornerInset: 12,
  minJoinOverlap: 1,
  rowTolerance: 3,
  minSegmentWidth: SPRITE.width + 8,
  jumpMaxGap: 110,
  jumpMaxRise: 48,
  jumpMaxDrop: 90,
};

export interface TimingParams {
  /** 画面の表示後、登場するまでの待ち時間 (入場アニメーションが落ち着いてから計測する)。 */
  enterDelayMs: [number, number];
  /** DOM の変化・リサイズのあと、計測し直すまでの待ち時間。 */
  remeasureDebounceMs: number;
  /** スクロールが止まったと判断するまでの時間。 */
  scrollIdleMs: number;
  /** 眠っているときに操作があったら目覚める確率 (気まぐれ)。 */
  wakeOnActivityChance: number;
}

/** 触れ合い (タップ・クリック・カーソル・スクロール) の判定と反応の調整値。 */
export interface InteractionParams {
  /** 短いタップとみなす押下の長さ・指の移動の上限。 */
  tapMaxMs: number;
  tapMaxMove: number;
  /** 触れた判定を表示枠より広げる量 (CSS px)。 */
  touchSlop: number;
  /** 背後 (しっぽ側の外) とみなす幅。 */
  behindWidth: number;
  /** 近くのタップに近づく範囲と確率。近づかないときに首をかしげる確率。 */
  approachRange: number;
  approachChance: number;
  nearTiltChance: number;
  /** この時間内にこの回数触られたら逃げる。 */
  fleeWindowMs: number;
  fleeTouches: number;
  /** 反応のあと、次の反応まで空ける時間 (反応しっぱなしにしない)。 */
  reactionCooldownMs: number;
  /** PC のカーソル: 近いとみなす距離、静止とみなす時間、近づく・のぞく確率、判定の間隔。 */
  cursorNear: number;
  cursorStillMs: number;
  cursorApproachChance: number;
  cursorPeekChance: number;
  cursorCheckMs: number;
  /** ぶら下がっている間に、カーソルがこれ以上動いたら放す (CSS px)。 */
  cursorReleaseMove: number;
  /** 速いカーソル・速いスクロールとみなす速さ (CSS px / 秒)。 */
  fastCursor: number;
  fastScroll: number;
}

export const DEFAULT_INTERACTION: InteractionParams = {
  tapMaxMs: 350,
  tapMaxMove: 8,
  touchSlop: 6,
  behindWidth: 16,
  approachRange: 160,
  approachChance: 0.5,
  nearTiltChance: 0.3,
  fleeWindowMs: 5_000,
  fleeTouches: 3,
  reactionCooldownMs: 900,
  cursorNear: 140,
  cursorStillMs: 1_500,
  cursorApproachChance: 0.25,
  cursorPeekChance: 0.12,
  cursorCheckMs: 700,
  cursorReleaseMove: 4,
  fastCursor: 1_800,
  fastScroll: 2_500,
};

export const DEFAULT_TIMING: TimingParams = {
  enterDelayMs: [1_200, 2_600],
  remeasureDebounceMs: 200,
  scrollIdleMs: 260,
  wakeOnActivityChance: 1,
};

/**
 * 画面端からの登場と、カード・ボタンの上辺・側面を使う移動 (動作素材 v1.0) の調整値。**暫定値** (プレビューで調整する)。
 * 開発サーバーでは `__harimaru.tune({ ... })` で、その場で差し替えられる。
 */
export interface MotionParams {
  /** 登場で、端から耳と目を見せて短くのぞく確率 (残りは立ち止まらずに入る)。 */
  entryPeekChance: number;
  /** のぞいたあと、足場へ出ずに同じ端へ引っ込む確率 (直前に引っ込んだときは引っ込まない)。 */
  entryRetreatChance: number;
  /** 端でのぞいている時間。 */
  peekHoldMs: [number, number];
  /** 引っ込んだあと、同じ端から出直すまで空ける時間。 */
  retreatCooldownMs: [number, number];
  /** スクロールで画面の外へ出たあと、スクロールが止まってから端に現れるまでの時間。 */
  edgeReturnDelayMs: [number, number];
  /**
   * 左右の端から入るとき、画面の端と最初の要素の間の実際の空白の上限 (CSS px)。超えれば入らない (広い空白を
   * 飛び越える長いジャンプはしない。要素が端まで続いていれば歩いて入る)。
   */
  entryMaxGap: number;
  /** 横の小ジャンプで飛び越える、要素どうしの実際の隙間の上限 (CSS px)。 */
  hopMaxGap: number;
  /** 文字・アイコンにかかる経路の選びやすさに掛ける係数 (体は重なってよい。読みやすい経路を選びやすくする)。 */
  textTouchWeight: number;
  /** 同じ位置で文字を隠し続けてよい時間の上限 (ms)。これを超える前に、文字を隠さない位置へ離れる (5 秒未満)。 */
  textHoldMs: number;
  /** 上端から入るとき、端から足場までの落ちる高さの上限 (CSS px)。 */
  entryMaxDrop: number;
  /** 下端から入るとき、端から上辺までのよじ登る高さの上限 (CSS px)。 */
  entryMaxClimb: number;
  /** 側面をよじ登る間、体 (不透明な部分) が画面の左右の端から外へ出てよい幅 (CSS px。出た部分は描かれない)。 */
  edgeOverhang: number;
  /** 候補にしたカード・ボタン自体の背景・枠に、体が重なってよい幅 (CSS px)。文字・アイコン・入力・周りの要素は保護する。 */
  decorAllowance: number;
  /** 高さの差がこれ以内なら横の小ジャンプ。これより低い足場へは飛び降り、高い足場へは側面をよじ登る。 */
  flatTolerance: number;
  /** 横の小ジャンプの弧の高さ: base + 隙間 × perPx を [min, max] に収める。 */
  hopArc: { base: number; perPx: number; min: number; max: number };
  /** 横の小ジャンプ・飛び降りの空中の時間 (水平 1px あたり、最小)。 */
  flightMsPerPx: number;
  flightMinMs: number;
  /** 着地の位置の調整幅 (着地先の立てる範囲の端からの距離の候補, CSS px)。安全な候補だけを使う。 */
  landingInsets: readonly number[];
  /** 飛び降りの高さの上限と、縁から着地点までの横の距離の上限 (CSS px)。 */
  dropMax: number;
  dropMaxReach: number;
  /** 落ちる速さの目安 (CSS px / 秒²)。落ちる時間 = √(2 × 高さ ÷ これ)。 */
  gravity: number;
  /** 側面をよじ登る高さの下限・上限 (CSS px) と、前足をかけ直す 1 回の高さの目安。 */
  climbMinRise: number;
  climbMaxRise: number;
  climbStep: number;
  /** 準備の動き (下をのぞく・踏み切りの構え) のあとで、移動を見送る確率。見送ったら一歩戻るか伏せる。 */
  reconsiderChance: number;
  /** 直前に渡った 2 つの足場の間の経路を選びにくくする時間と、その間の重みの係数。 */
  pairCooldownMs: number;
  pairPenalty: number;
  /** PC: 最近着地した 3 つの足場の要素へ戻る経路の重みの係数 (同じ段の往復を減らす。0 にはしない)。 */
  revisitPenalty: number;
  /** PC: 最近行っていない足場への安全な経路があるとき、移動の重みに掛ける係数 (同じ段にとどまらない)。 */
  wideJumpBoost: number;
  /** PC: 固定の足場 (下部ナビ・固定操作バー) の上で行動を選ぶとき、本文へ渡れる経路があれば渡る確率。 */
  fixedLeaveChance: number;
}

export const DEFAULT_MOTION: MotionParams = {
  entryPeekChance: 0.5,
  entryRetreatChance: 0.25,
  peekHoldMs: [380, 1_000],
  retreatCooldownMs: [4_000, 8_000],
  edgeReturnDelayMs: [500, 1_300],
  entryMaxGap: 24,
  hopMaxGap: 40,
  textTouchWeight: 0.5,
  textHoldMs: 3_500,
  entryMaxDrop: 240,
  entryMaxClimb: 240,
  edgeOverhang: 8,
  decorAllowance: 3,
  flatTolerance: 6,
  hopArc: { base: 2, perPx: 0.4, min: 3, max: 16 },
  flightMsPerPx: 3.5,
  flightMinMs: 140,
  landingInsets: [6, 12, 18, 26],
  dropMax: 120,
  dropMaxReach: 48,
  gravity: 2_400,
  climbMinRise: 24,
  climbMaxRise: 180,
  climbStep: 6,
  reconsiderChance: 0.15,
  pairCooldownMs: 30_000,
  pairPenalty: 0.15,
  revisitPenalty: 0.35,
  wideJumpBoost: 1.8,
  fixedLeaveChance: 0.6,
};
