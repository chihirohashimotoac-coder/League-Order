/**
 * ハリマルの動作エンジン (命令的な小さなクラス)。React の外で 1 つの要素の transform・clip-path・
 * background-position だけを書き換え、アプリ全体を再描画しない。
 *
 * - 行動: 待機・休む・周囲を見る・歩く・駆け足・跳ねる・ジャンプ (カード間)・カード裏に隠れて別の場所から
 *   顔を出す・眠る/目覚める・毛づくろい・伸び。ハプニング: 縁で滑ってしがみつき、よじ登る・転ぶ・寝ぼけて
 *   落ちそうになる。触れ合い: 喜ぶ・振り向く・驚く・逃げる・近づく・首をかしげる、PC のカーソルを見上げる・
 *   じゃれる・ぶら下がる。素材のない (読み込めていない) 動作は選ばない (clips.ts)。
 * - 足場の外に体が出る動作 (ジャンプ・しがみつき・カーソルへのぶら下がり) の途中で画面が動いた・変わったら、
 *   その場で姿を消して安全な足場から出直す (足場へ瞬間移動して見せない)。
 * - 休止の条件: 画面が非表示、モーダル・シート表示中、入力中、キャラクターが画面外 (スクロール)。
 *   休止中はタイマー・requestAnimationFrame を残さない。
 * - 足場は実 DOM を計測して決める (terrainDom)。DOM の変化・リサイズ・スクロール停止で計測し直し、
 *   いまの足場が消えた・動いたら、その場で姿を消して安全な場所から出直す。
 * - ユーザーの操作は「最後に操作した時刻」を記録するだけ (受動的なリスナー)。既定の動作は止めない。
 */
import { SPLIT_QUERY } from '../../components/useMediaQuery';
import { actionWeights, decideNext, between, clamp, type Decision, type HarimaruAction, type Rng } from './behavior';
import { isAvailable, type MotionId } from './clips';
import { classifyGesture, cursorReaction, intersects, reactionFor, recentTimes, touchZone, type Reaction } from './interaction';
import {
  DEFAULT_ANIMATION,
  DEFAULT_BEHAVIOR,
  DEFAULT_INTERACTION,
  DEFAULT_MOTION,
  DEFAULT_TERRAIN,
  DEFAULT_TIMING,
  SPRITE,
  type AnimationParams,
  type BehaviorParams,
  type InteractionParams,
  type MotionParams,
  type TimingParams,
} from './params';
import { boundsOf, climbPlans, dropPlans, entryPlans, hopPlans, pickPlan, retreatOf, stepAt, stepsAreClear, sweptBoxes, stepsMargin, stepsTouching, type Edge, type EntryMode, type MovePlan, type Pose, type Step } from './paths';
import {
  BACKGROUND_SIZE,
  CLIPS,
  clipBackgroundSize,
  clipFramePosition,
  clipOffset,
  framePosition,
  IDLE_BLINK,
  IDLE_LOOK,
  IDLE_OPEN,
  REST_BLINK,
  REST_OPEN,
  ROW,
  SLEEP_FRAMES,
  WALK_AIR,
  WALK_FRAMES,
  EFFECT_CELL,
  REACTIONS,
  type ClipId,
  type ReactionId,
  type SpriteRow,
} from './sprite';
import { LIVE_PRIORITY, type LiveReaction } from './liveReactions';
import {
  boxIsClear,
  computeSegments,
  findSegment,
  spriteBox,
  visibleSegments,
  type Rect,
  type Segment,
} from './terrain';
import { collectObstacles, invalidateStyleCache, isTextRect, measureTerrain, obstacleKind, topCornerRadius, viewport, type MeasuredTerrain } from './terrainDom';

/**
 * 休止の理由。hidden = タブ非表示、modal = モーダル・シート表示中、offscreen = キャラクターが画面外、
 * shift = 足場の近くで位置・大きさの変わるアニメーション中 (ホバーで浮くタイルなど。終わるまで隠す)。
 */
export type PauseReason = 'hidden' | 'modal' | 'offscreen' | 'shift' | 'input';

/** 行動中の状態 (自分から選ぶ行動と、触れ合いの反応)。 */
export type ActionState =
  | HarimaruAction
  | 'happy' | 'turn' | 'flee' | 'approach' | 'peek' | 'enter' | 'hopJump' | 'drop' | 'wallClimb'
  | 'slip' | 'hang' | 'climb' | 'cursorHang' | 'tumble' | 'sleepyFall' | 'lookUp' | 'tilt' | 'play' | 'surprise'
  | `live:${LiveReaction}`;

/** 描く画像: v0.2 のアトラス、v0.9 の動作、PR3 のリアクションの本体。 */
type SheetKey = 'base' | ClipId | `rx:${ReactionId}`;

/** 外から (デバッグ・テスト) 始められる動作。いつもと同じ安全の確かめを通り、できなければ false。 */
export type TriggerName =
  | 'slip' | 'tumble' | 'sleepyFall' | 'groom' | 'stretch' | 'lookUp' | 'tilt' | 'play' | 'surprise' | 'happy' | 'run' | 'cursorHang' | 'turn'
  | 'hopJump' | 'drop' | 'wallClimb'
  | `live:${LiveReaction}`;

export interface ControllerOptions {
  /** 動かす要素 (描画レイヤーの子)。 */
  sprite: HTMLElement;
  /** 足場を探す範囲 (例: `.app-main`)。 */
  root: Element;
  /** モーダルの出現・DOM の変化を見張る範囲 (既定: root の親 = アプリ全体)。 */
  watch?: Element;
  /** 足場にする要素のセレクター。 */
  platformSelector: string;
  win?: Window;
  rng?: Rng;
  now?: () => number;
  /** テスト用: 計測の差し替え。 */
  measure?: (root: Element, selector: string, win: Window) => MeasuredTerrain;
  behavior?: BehaviorParams;
  animation?: AnimationParams;
  timing?: TimingParams;
  interaction?: InteractionParams;
  /** テスト用: 素材のある動作か (既定: clips.ts の表で available かつ、v0.9 の動作はその画像を読み込めている)。 */
  available?: (id: MotionId) => boolean;
  /** テスト用: マウスでホバーできる画面か (既定: matchMedia で判定)。 */
  finePointer?: boolean;
  /** テスト用: PC の配置か (既定: アプリの横並びの配置と同じ SPLIT_QUERY を、そのつど matchMedia で判定)。 */
  wide?: () => boolean;
  /** 観戦リアクションのエフェクトを描く要素 (描画レイヤーの子。本体と同じく pointer-events: none)。 */
  effect?: HTMLElement;
  /** 観戦リアクションの調整値。 */
  live?: LiveParams;
  /** テスト用: 経路の障害物の集め方の差し替え (seeThrough = 内側を調べるカード自身は数えない)。 */
  obstaclesIn?: (root: Element, regions: readonly Rect[], win: Window, seeThrough?: Element | ReadonlySet<Element>, containers?: ReadonlySet<Element>) => Rect[];
  /** 画面端からの登場・足場の移動の調整値。 */
  motion?: MotionParams;
  /**
   * 最初の登場の端 (画面遷移の前の画面から引き継ぐ、左右どちらの端から入りたいか)。null・省略なら記録なし
   * (安全な経路のある左右どちらか)。座標・足場・タイマーは引き継がない。
   */
  entryFrom?: 'left' | 'right' | null;
}

/**
 * 次に入る端の意図。strict = スクロールで体が抜けた端 (その端だけから入る。経路がなければ画面の外で待つ)。
 * strict でなければ左右の好み (なければ乱数) で、左右どちらか (上下の端は、スクロールで抜けたときだけ)。
 */
interface EntryIntent {
  edge: Edge;
  strict: boolean;
}

type ObstaclesIn = NonNullable<ControllerOptions['obstaclesIn']>;

/** 観戦リアクションの調整値 (暫定値)。 */
export interface LiveParams {
  /** 通常の得点 (優先度 5) の反応のあと、次の得点に反応するまで空ける時間。勝敗などの重要な出来事には効かない。 */
  scoreCooldownMs: number;
  /** 重要な出来事 (優先度 4 以上) を、足場の外にいる途中などで始められないとき、待つ最長の時間。 */
  pendingMs: number;
  /** 余白がないとき、同じ足場の上で体とエフェクトが収まる位置を探す左右の距離 (CSS px)。 */
  roomSearchPx: number;
  /** 待っている間の確かめの間隔。 */
  pendingCheckMs: number;
}

export const DEFAULT_LIVE: LiveParams = { scoreCooldownMs: 4_000, pendingMs: 4_500, pendingCheckMs: 200, roomSearchPx: 140 };
/** この優先度以下 (数が小さい) は重要な出来事: 得点のクールダウンを受けず、少し待ってでも演出する。 */
const IMPORTANT_PRIORITY = 4;

/** PC のカーソル (ページ座標)、静止し始めた時刻、なめらかにした速さ、操作部品の上か、押しているボタン。 */
interface CursorState {
  x: number;
  y: number;
  t: number;
  stillSince: number;
  speed: number;
  onControl: boolean;
  buttons: number;
}

const MODAL_SELECTOR = '[aria-modal="true"], .sheet-backdrop';
/** 押しても反応しない (既存の操作に任せる) 要素。 */
const CONTROL_SELECTOR =
  'a[href], button, input, select, textarea, label, summary, [role="button"], [role="link"], [role="tab"], [role="checkbox"], [role="radio"], [role="switch"], [role="slider"], [contenteditable=""], [contenteditable="true"], [tabindex]:not([tabindex="-1"])';
/** 入力中は休む (文字入力・選択の邪魔をしない)。 */
const INPUT_SELECTOR = 'input:not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="checkbox"]):not([type="radio"]), textarea, select, [contenteditable=""], [contenteditable="true"]';
/** 記録しておく出来事 (テスト・調整用) の数。 */
const EVENT_LOG = 20;
/** 着地の失敗・縁で足を滑らせる確率。 */
const MISHAP_CHANCE = 0.12;
/** v0.9 の画像がないと描けない動作 (駆け足・喜ぶは v0.2 のコマで代わりに描けるので含めない)。 */
const NEEDS_SHEET: ReadonlySet<MotionId> = new Set<MotionId>([
  'hang', 'slip', 'climb', 'cursorHang', 'tumble', 'sleepyFall', 'groom', 'stretch', 'lookUp', 'surprise', 'tilt', 'play',
]);
/** カードの縁の下 (カードの内側) で、体の下にさらに空ける余白 (CSS px)。 */
const EDGE_CLEARANCE = 2;
const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;
const HISTORY_LENGTH = 6;
const MAX_ANIMATION_WAITS = 10;
/** この CSS プロパティのトランジションは要素の位置・大きさを変える (色・影は数えない)。 */
const GEOMETRY_PROPERTY = /^(all|transform|translate|scale|rotate|top|right|bottom|left|inset.*|width|height|min-.*|max-.*|margin.*|padding.*|border(-top|-bottom)?-width|font-size|line-height)$/;
/** 位置が変わり続けても、この時間で一度計測し直す (終了イベントが届かない場合の保険)。 */
const SHIFT_FALLBACK_MS = 2_000;
/** 保険の確認を繰り返す回数。超えても動いていれば、姿を消して安全な場所から出直す。 */
const SHIFT_MAX_CHECKS = 5;
/** 描く位置を画素に合わせるとき、足元が足場の上辺より下へ食い込んでよい量 (装置の画素の割合)。 */
const FOOT_SNAP = 0.3;
/** 足場の高さがこの範囲でずれたら、足元を合わせ直して続ける (ホバーで 2px 浮くタイルなど)。 */
const SNAP_TOLERANCE = 3;

export class HarimaruController {
  private readonly sprite: HTMLElement;
  private readonly root: Element;
  private readonly watch: Element;
  private readonly selector: string;
  private readonly win: Window;
  private readonly rng: Rng;
  private readonly now: () => number;
  private readonly measureFn: (root: Element, selector: string, win: Window) => MeasuredTerrain;
  private readonly behavior: BehaviorParams;
  private readonly animation: AnimationParams;
  private readonly timing: TimingParams;
  private readonly interaction: InteractionParams;
  private readonly available: (id: MotionId) => boolean;
  private readonly finePointer: boolean;
  private readonly wide: () => boolean;
  private readonly obstaclesIn: ObstaclesIn;
  private motion: MotionParams;
  /** 次に入る端の意図 (登場に成功するまで保つ。引っ込む仕草では消さない)。 */
  private intent: EntryIntent | null = null;
  /** 登場の途中の経路 (端の向こうから最初の足場まで)。 */
  private entering: MovePlan | null = null;
  /** 直前の登場のしかたと、引っ込んだあとに次の登場を待つ時刻。 */
  private lastEntryMode: EntryMode | null = null;
  private nextEntryAt = -Infinity;
  /** スクロールの途中で体が完全に抜けた端 (描いている位置で判定。また見えたら消す)。 */
  private exitSeen: 'top' | 'bottom' | null = null;
  /** 経路を再生している間の、セルの左上 (ページ座標)。null なら立ち位置から描く。 */
  private abs: { x: number; y: number } | null = null;
  /**
   * 再生中の経路 (登場・足場の間の移動) の座標系。fixed = 画面に固定された足場だけを使う経路 (再生を始めたときの
   * スクロール位置 sx・sy で計画した画面の座標)、page = 本文の足場だけを使う経路。null は混ざる・上下の端からの経路
   * (スクロールで続けられない)。
   */
  private path: { frame: 'fixed' | 'page' | null; sx: number; sy: number; plan: MovePlan; scrolled: boolean; takeoff: number } | null = null;
  /** スクロールで中断した姿を、描いていた姿勢と位置のままフェードで消している間 (描き直さない)。 */
  private fading = false;
  /** PC: 最近着地した足場の要素 (同じ段へすぐ戻る候補を選びにくくする)。 */
  private recent: Element[] = [];
  /**
   * PC: 足場の間を移って着いた直後の記録。from = 来た足場の要素、fromSegment = 来た足場の区間 (複数の要素の上辺が
   * つながった足場など、要素で特定できないときに使う。登場ならどちらも null)。着いた段でその場の行動を 1 回終える
   * まで (started → acted)、来た足場へ戻る候補を選ばない (短い往復を続けない)。
   */
  private landing: { from: Element | null; fromSegment: Segment | null; started: boolean; acted: boolean } | null = null;
  /** 最後の計測での足場の要素の箱 (platformEls と同じ順) と、文書の下端。 */
  private boxes: readonly Rect[] = [];
  private docBottom: number | undefined;
  /** 近くの要素の style・文字の変化で、最後に立ち位置を確かめた時刻と、まとめて確かめる予約。 */
  private lastNearCheckAt = -Infinity;
  private nearTimer: number | null = null;
  /** 足元の足場の要素 (footTop で見つけたもの)。 */
  private footEl: Element | null = null;
  /** 下部ナビ (画面に固定された足場) の上でスクロールしている間、画面に固定して描くか。乗っているナビの要素。 */
  private pinned = false;
  private rideEl: Element | null = null;
  /** 最後に位置を合わせたときのスクロール位置。 */
  private seenScroll = { x: 0, y: 0 };
  /** 直前に渡った 2 つの要素 (往復を選びにくくする)。 */
  private lastPair: { a: Element | null; b: Element | null; at: number } | null = null;
  /** 読み込めた画像 (base = v0.2 のアトラス、ほかは v0.9 の動作ごとのアトラス) と、いま表示している画像。 */
  private readonly sheets = new Map<SheetKey, string>();
  private sheetKey: SheetKey = 'base';
  /** 観戦リアクション: エフェクトの要素・画像、再生中の反応、最後の得点の反応の時刻、待っている重要な出来事。 */
  private readonly effect: HTMLElement | null;
  private readonly liveParams: LiveParams;
  private readonly effectSheets = new Map<ReactionId, string>();
  private effectOn: { id: ReactionId; frame: number } | null = null;
  private liveNow: { kind: LiveReaction; priority: number; id: ReactionId | null } | null = null;
  private lastScoreAt = -Infinity;
  private pendingLive: { kind: LiveReaction; until: number } | null = null;
  /** 観戦リアクションの余白を探して歩いている途中か (1 つの出来事で 1 回だけ)。 */
  private seekingRoom = false;
  /** いまの位置 (に着いた時刻)。文字の上で止まっている時間を数える (同じ文字を長く隠し続けない)。 */
  private textHold: { key: string; since: number } | null = null;
  private textTimer: number | null = null;
  private pendingTimer: number | null = null;

  /** 行動に属するタイマー (中断で消す)。 */
  private readonly actionTimers = new Set<number>();
  /** 計測・スクロール停止などの補助タイマー。 */
  private remeasureTimer: number | null = null;
  private scrollTimer: number | null = null;
  private shiftTimer: number | null = null;
  private frame: number | null = null;
  /** 足場の近くで動いているトランジション・アニメーションの対象。 */
  private readonly shifting = new Map<EventTarget, Set<string>>();
  /** 動いている足場 (乗ったまま上辺に合わせる) と、その追従のフレーム・保険のタイマー。 */
  private readonly riding = new Map<EventTarget, Set<string>>();
  private rideFrame: number | null = null;
  /** DOM の変化・リサイズの確認 (1 フレームに 1 回にまとめる)。 */
  private checkFrame: number | null = null;
  private rideTimer: number | null = null;
  /** 最後の計測での足場の要素と、それを包む入れ物 (経路・余白の障害物から入れ物の箱を除く)。 */
  private platformEls: readonly Element[] = [];
  private containers: ReadonlySet<Element> | undefined;
  private shiftChecks = 0;
  private readonly cleanups: (() => void)[] = [];
  private readonly pauses = new Set<PauseReason>();

  private destroyed = false;
  private started = false;
  /** 足場に立っているか (登場済み)。 */
  private placed = false;
  private animationWaits = 0;
  private x = 0;
  private top = 0;
  /** 最後に確かめた足場と、そのときの表示範囲。 */
  private segment: Segment | null = null;
  private view: MeasuredTerrain['view'] | null = null;
  private dir: -1 | 1 = -1;
  /** 跳ねる・ジャンプで足元から浮いている高さ、カード裏へ沈んでいる深さ (CSS px)。 */
  private lift = 0;
  private sink = 0;
  /** 基準点を使う動作 (しがみつき・転ぶなど) で、立っている位置から描く位置までのずれ (CSS px)。 */
  private poseX = 0;
  private poseY = 0;
  /** 足場の外に体が出ている途中 (ジャンプ・縁へのしがみつき・カーソルへのぶら下がり)。 */
  private airborne = false;
  /** カーソルにぶら下がったときの、カーソルの先端 (ページ座標)。 */
  private grip: { x: number; y: number } | null = null;
  /** いまの足場の一覧 (最後の計測)。 */
  private segments: readonly Segment[] = [];
  private action: ActionState | null = null;
  private history: HarimaruAction[] = [];
  private lastActivityAt: number;
  private wakeRolled = false;
  /** 触れ合い: 押している指、体に触れた時刻、最後の反応の時刻、カーソル、スクロールの速さ。 */
  private gesture: {
    id: number;
    x: number;
    y: number;
    t: number;
    maxMove: number;
    pointers: number;
    cancelled: boolean;
    secondary: boolean;
    onControl: boolean;
  } | null = null;
  private readonly activePointers = new Set<number>();
  private touches: number[] = [];
  private lastReactionAt = -Infinity;
  private cursor: CursorState | null = null;
  private cursorTimer: number | null = null;
  private lastScroll: { y: number; t: number } | null = null;
  private scrollPeak = 0;
  /** 最近の出来事 (行動・反応・素材待ちで見送った反応)。テストと調整に使う。 */
  private readonly events: string[] = [];

  constructor(options: ControllerOptions) {
    this.sprite = options.sprite;
    this.root = options.root;
    this.watch = options.watch ?? options.root.parentElement ?? options.root;
    this.selector = options.platformSelector;
    this.win = options.win ?? window;
    this.rng = options.rng ?? Math.random;
    this.now = options.now ?? (() => Date.now());
    this.measureFn = options.measure ?? measureTerrain;
    this.behavior = options.behavior ?? DEFAULT_BEHAVIOR;
    this.animation = options.animation ?? DEFAULT_ANIMATION;
    this.timing = options.timing ?? DEFAULT_TIMING;
    this.interaction = options.interaction ?? DEFAULT_INTERACTION;
    this.available = options.available ?? ((id) => isAvailable(id) && (!NEEDS_SHEET.has(id) || this.sheets.has(id as ClipId)));
    this.wide = options.wide ?? (() => typeof this.win.matchMedia === 'function' && this.win.matchMedia(SPLIT_QUERY).matches);
    this.finePointer =
      options.finePointer ??
      (typeof this.win.matchMedia === 'function' && this.win.matchMedia('(hover: hover) and (pointer: fine)').matches);
    this.obstaclesIn = options.obstaclesIn ?? collectObstacles;
    this.effect = options.effect ?? null;
    this.liveParams = options.live ?? DEFAULT_LIVE;
    this.motion = options.motion ?? DEFAULT_MOTION;
    if (options.entryFrom) this.intent = { edge: options.entryFrom, strict: false };
    this.lastActivityAt = this.now();
  }

  // ------------------------------------------------------------------ 公開 API

  start(): void {
    if (this.started || this.destroyed) return;
    this.started = true;
    this.setVisible(false);
    this.listen();
    if (this.win.document.hidden) this.pauses.add('hidden');
    if (this.modalOpen()) this.pauses.add('modal');
    if (this.typing()) this.pauses.add('input');
    // 休止中は登場を予約しない (休止が解けたときに予約する)。
    if (!this.blocked()) this.scheduleEnter(between(this.rng, this.timing.enterDelayMs));
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.textTimer !== null) this.win.clearTimeout(this.textTimer);
    this.textTimer = null;
    this.interrupt();
    this.dropPendingLive();
    this.clearAuxTimers();
    this.cancelCheck();
    this.stopCursorWatch();
    this.stopRide();
    if (this.nearTimer !== null) this.win.clearTimeout(this.nearTimer);
    this.nearTimer = null;
    for (const cleanup of this.cleanups.splice(0)) cleanup();
    this.setVisible(false);
  }

  /**
   * 読み込めた画像を登録する (描画レイヤーが、画像の読み込みとデコードが終わってから呼ぶ)。
   * v0.9 の動作は、その画像が登録されてから選ばれる。画素密度が変わって差し替えたときも呼ぶ。
   */
  setSheet(key: 'base' | ClipId, url: string): void {
    this.sheets.set(key, url);
    if (this.sheetKey === key) this.sprite.style.backgroundImage = `url("${url}")`;
  }

  /** 観戦リアクションの本体・エフェクトの画像を登録する (両方を読み込めた反応だけを演出する)。 */
  setReactionSheets(id: ReactionId, body: string, effect: string): void {
    this.sheets.set(`rx:${id}`, body);
    this.effectSheets.set(id, effect);
    if (this.sheetKey === `rx:${id}`) this.sprite.style.backgroundImage = `url("${body}")`;
    if (this.effect && this.effectOn?.id === id) this.effect.style.backgroundImage = `url("${effect}")`;
  }
  /**
   * デバッグ・テスト用: 動作を始める。いつもの行動と同じ安全の確かめ (足場・カードの内側・経路) を通り、
   * 素材がない・安全でない・立っていないときは何もしないで false を返す。
   */
  trigger(name: TriggerName): boolean {
    if (this.destroyed || !this.placed || this.pauses.size > 0 || this.airborne) return false;
    switch (name) {
      case 'slip':
        return this.trySlip();
      case 'sleepyFall':
        if (!this.available('sleepyFall')) return false;
        this.recordAction('sleep');
        this.render(ROW.sleep, SLEEP_FRAMES - 1);
        if (this.trySleepyFall()) return true;
        this.idle(between(this.rng, this.behavior.idleMs));
        return false;
      case 'groom':
      case 'stretch':
        if (!this.available(name)) return false;
        this.run({ action: name, durationMs: between(this.rng, this.behavior.idleMs) });
        return true;
      case 'run': {
        const segment = this.segment;
        if (!segment) return false;
        const target = this.x - segment.minX > segment.maxX - this.x ? segment.minX : segment.maxX;
        this.run({ action: 'run', durationMs: 0, targetX: target });
        return true;
      }
      case 'cursorHang':
        return this.cursor !== null && this.tryCursorHang(this.cursor);
      case 'hopJump':
      case 'drop':
      case 'wallClimb': {
        // 開発・テスト用: その種類の安全な移動があれば、準備のあとで見送らずに移動する。
        const segment = this.currentSegment();
        const kind = name === 'hopJump' ? 'hop' : name === 'drop' ? 'drop' : 'climb';
        const chosen = segment ? pickPlan(this.rng, this.safeMoves(segment).filter((o) => o.plan.kind === kind)) : null;
        if (!chosen) return false;
        this.move(chosen.plan, false);
        return true;
      }
      case 'live:victory':
      case 'live:frustrated':
      case 'live:surprise180':
      case 'live:comeback':
      case 'live:gameWin':
      case 'live:gameLoss':
      case 'live:legWin':
      case 'live:cheer':
      case 'live:panic':
      case 'live:anxious':
        return this.reactLive(name.slice(5) as LiveReaction);
      default:
        if (!this.available(name)) return false;
        return this.react(name, this.cursor?.x ?? this.x + SPRITE.width / 2);
    }
  }

  /** テスト・デバッグ用の現在の状態。 */
  snapshot(): {
    placed: boolean;
    action: ActionState | null;
    x: number;
    top: number;
    dir: -1 | 1;
    lift: number;
    sink: number;
    poseX: number;
    poseY: number;
    airborne: boolean;
    sheet: SheetKey;
    live: LiveReaction | null;
    effect: string | null;
    pendingLive: LiveReaction | null;
    paused: PauseReason[];
    entering: string | null;
    intent: string | null;
    abs: { x: number; y: number } | null;
    timers: number;
    auxTimers: number;
    frame: boolean;
    events: string[];
  } {
    return {
      placed: this.placed,
      action: this.action,
      x: this.x,
      top: this.top,
      dir: this.dir,
      lift: this.lift,
      sink: this.sink,
      poseX: this.poseX,
      poseY: this.poseY,
      airborne: this.airborne,
      sheet: this.sheetKey,
      live: this.liveNow?.kind ?? null,
      effect: this.effectOn ? `${this.effectOn.id}:${this.effectOn.frame}` : null,
      pendingLive: this.pendingLive?.kind ?? null,
      paused: [...this.pauses],
      entering: this.entering ? `${this.entering.edge}:${this.entering.mode}` : null,
      intent: this.intent ? `${this.intent.edge}${this.intent.strict ? '' : '?'}` : null,
      abs: this.abs ? { ...this.abs } : null,
      timers: this.actionTimers.size,
      auxTimers: [this.remeasureTimer, this.scrollTimer, this.shiftTimer, this.rideTimer, this.cursorTimer, this.checkFrame, this.pendingTimer].filter((id) => id !== null).length,
      frame: this.frame !== null,
      events: [...this.events],
    };
  }

  private log(event: string): void {
    this.events.push(event);
    if (this.events.length > EVENT_LOG) this.events.shift();
    // 観戦リアクションの最後の結果 (演出した・見送った理由) を要素に残す (E2E・調整用。読み上げ対象外のレイヤー)。
    if (event.startsWith('live:')) this.sprite.dataset.live = event.slice(5);
  }

  // ------------------------------------------------------------------ 監視

  private listen(): void {
    const win = this.win;
    const doc = win.document;
    const add = <K extends keyof WindowEventMap>(target: Window, type: K, fn: (event: WindowEventMap[K]) => void, options?: AddEventListenerOptions): void => {
      target.addEventListener(type, fn, options);
      this.cleanups.push(() => target.removeEventListener(type, fn, options));
    };

    const onActivity = (): void => this.noteActivity();
    for (const type of ACTIVITY_EVENTS) add(win, type, onActivity, { passive: true, capture: true });
    // 触れ合い: すべて受動的なリスナーで位置と時刻を読むだけ (既定の動作・伝播は止めない)。
    add(win, 'pointerdown', (event) => this.onPointerDown(event), { passive: true, capture: true });
    add(win, 'pointermove', (event) => this.onPointerMove(event), { passive: true, capture: true });
    add(win, 'pointerup', (event) => this.onPointerUp(event), { passive: true, capture: true });
    add(win, 'pointercancel', (event) => this.onPointerCancel(event), { passive: true, capture: true });
    // カーソルがウィンドウの外へ出た・ウィンドウが非アクティブになった: ぶら下がっていれば放す。
    add(win, 'pointerout', (event) => {
      if (event.relatedTarget === null && event.pointerType === 'mouse') this.releaseCursor();
    }, { passive: true, capture: true });
    add(win, 'blur', () => this.releaseCursor(), { passive: true });
    // 入力欄にフォーカスがある間は休む。
    const onFocus = (): void => {
      // 経路の途中にフォーカスの輪が出るかもしれない: 空中・登場の途中なら中断して出直す。立っていれば、その場を確かめ直す
      // (フォーカスの輪が出た要素の上には立たない・輪には重ならない)。
      this.abortAirborne();
      this.checkSoon();
      this.scheduleRemeasure();
      if (this.typing()) this.pause('input');
      else this.resume('input');
    };
    doc.addEventListener('focusin', onFocus, { passive: true });
    doc.addEventListener('focusout', onFocus, { passive: true });
    this.cleanups.push(() => {
      doc.removeEventListener('focusin', onFocus);
      doc.removeEventListener('focusout', onFocus);
    });
    add(win, 'scroll', () => this.onScroll(), { passive: true });
    add(win, 'resize', () => {
      // 画面の幅でスタイル (メディアクエリ) が変わる: 控えを捨てる。
      invalidateStyleCache();
      this.abortAirborne();
      this.stopLiveOnViewChange();
      this.scheduleRemeasure();
    });

    // ピンチズーム・拡大後のパン (見えている範囲が変わる)。
    const viewport = win.visualViewport;
    if (viewport) {
      const onViewportScroll = (): void => this.onScroll();
      const onViewportResize = (): void => {
        this.onScroll();
        this.scheduleRemeasure();
      };
      viewport.addEventListener('scroll', onViewportScroll, { passive: true });
      viewport.addEventListener('resize', onViewportResize, { passive: true });
      this.cleanups.push(() => {
        viewport.removeEventListener('scroll', onViewportScroll);
        viewport.removeEventListener('resize', onViewportResize);
      });
    }

    // 位置の変わるトランジション・アニメーションが始まったとき:
    // - 足場そのもの (ホバーで浮くタイルなど) なら、消さずに上辺に合わせて一緒に動く。
    // - 足場以外の要素がキャラクターの周りで動くなら、重ならないよう終わるまで隠す。
    // 同じ要素でも、位置のトランジション (プロパティごと) とアニメーション (名前ごと) を別々に数える。
    const shiftKey = (event: Event): string =>
      event.type.startsWith('transition')
        ? `transition:${(event as TransitionEvent).propertyName ?? ''}`
        : `animation:${(event as AnimationEvent).animationName ?? ''}`;
    const onShiftStart = (event: Event): void => {
      if (event.type === 'transitionrun' && !GEOMETRY_PROPERTY.test((event as TransitionEvent).propertyName ?? '')) return;
      // タブ非表示・モーダルの休止中は計測しない (休止が解けたときに計測し直す)。
      if (this.destroyed || this.pauses.has('hidden') || this.pauses.has('modal')) return;
      // 登場の途中 (まだ足場に立っていない) でも、位置の変わる動きがあれば中断する。
      if (!event.target || (!this.placed && !this.entering)) return;
      // 踏み切る前 (縁を見る・構えの間) は、まだ出発の足場の上に立っている: 消さずに跳ぶのをやめ、立っているときと同じに扱う。
      // 空中では、着地先の足場が浮く・沈むと着地の高さが合わなくなる: 位置の変わる動きがあれば中断して出直す。
      if (!this.skipBeforeTakeoff() && this.abortAirborne()) return;
      if (this.isPlatform(event.target)) {
        const keys = this.riding.get(event.target) ?? new Set<string>();
        keys.add(shiftKey(event));
        this.riding.set(event.target, keys);
        this.ride();
        return;
      }
      if (!this.nearSprite(event.target)) return;
      const keys = this.shifting.get(event.target) ?? new Set<string>();
      keys.add(shiftKey(event));
      this.shifting.set(event.target, keys);
      this.pause('shift');
      this.shiftChecks = 0;
      this.armShiftFallback();
    };
    const onShiftEnd = (event: Event): void => {
      const rideKeys = event.target ? this.riding.get(event.target) : undefined;
      if (rideKeys?.delete(shiftKey(event))) {
        if (rideKeys.size === 0) this.riding.delete(event.target!);
        if (this.riding.size === 0) this.stopRide();
      }
      const keys = event.target ? this.shifting.get(event.target) : undefined;
      if (!keys || !keys.delete(shiftKey(event))) return;
      if (keys.size === 0) this.shifting.delete(event.target!);
      if (this.shifting.size > 0) return;
      this.clearTimer('shift');
      this.resume('shift');
    };
    const root = this.root;
    for (const type of ['transitionrun', 'animationstart']) root.addEventListener(type, onShiftStart, { capture: true, passive: true });
    for (const type of ['transitionend', 'transitioncancel', 'animationend', 'animationcancel']) root.addEventListener(type, onShiftEnd, { capture: true, passive: true });
    // CSS のアニメーション・トランジション (画面の入場のフェードなど) は DOM の変化を起こさない: 終わったら計算した
    // スタイルの控えを捨てる (途中の不透明度・色を控えたまま足場を見落とさない)。まだ入っていなければ確かめ直す。
    const onStyleSettled = (): void => {
      invalidateStyleCache();
      if (!this.placed && !this.entering) this.scheduleRemeasure();
    };
    for (const type of ['transitionend', 'transitioncancel', 'animationend', 'animationcancel']) root.addEventListener(type, onStyleSettled, { capture: true, passive: true });
    this.cleanups.push(() => {
      for (const type of ['transitionrun', 'animationstart']) root.removeEventListener(type, onShiftStart, { capture: true });
      for (const type of ['transitionend', 'transitioncancel', 'animationend', 'animationcancel']) {
        root.removeEventListener(type, onShiftEnd, { capture: true });
        root.removeEventListener(type, onStyleSettled, { capture: true });
      }
    });

    const onVisibility = (): void => (doc.hidden ? this.pause('hidden') : this.resume('hidden'));
    doc.addEventListener('visibilitychange', onVisibility);
    this.cleanups.push(() => doc.removeEventListener('visibilitychange', onVisibility));

    const RO = (win as Window & { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
    if (RO) {
      // ResizeObserver の通知は描画の前に届く: その場で確かめ、立てなくなっていれば描画される前に消す。
      const observer = new RO(() => {
        this.checkSoon();
        this.scheduleRemeasure();
      });
      observer.observe(this.root);
      this.cleanups.push(() => observer.disconnect());
    }
    const MO = (win as Window & { MutationObserver?: typeof MutationObserver }).MutationObserver;
    if (MO) {
      const observer = new MO((records) => {
        // 計算したスタイルの控えを捨てる (クラス・style・中身が変わった)。
        invalidateStyleCache();
        // インラインの style・文字だけの変化: 経路の途中なら中断し、それ以外はまとめ待ちの計測だけ (毎フレーム変わる
        // style で、そのたびに計測しない)。
        if (records.every((r) => r.type === 'characterData' || (r.type === 'attributes' && r.attributeName === 'style'))) {
          this.abortAirborne();
          // 足元の足場が動いた・消えた (足場自身や上の兄弟の変化で並びが変わった) なら、次の描画の前に確かめる
          // (足場の要素の位置だけを読む軽い確認)。変わった要素が姿の近くにかかるときも確かめるが、毎フレーム変わる
          // style で毎フレーム全体を計測しないよう、その確認は 100ms に 1 回まで。
          if (this.placed && this.pauses.size === 0 && !this.airborne) {
            const changed = records.map((r) => (r.target instanceof Element ? r.target : r.target.parentElement)).filter((el): el is Element => el !== null);
            // 変わった要素が、描いている体にいま重なっている: 確かめるまで待たずに隠れて出直す (要素の位置だけを読む)。
            const body = spriteBox(this.x, this.top);
            const hit = changed.some((el) => {
              if (el.contains(this.sprite) || this.isPlatform(el)) return false;
              const r = el.getBoundingClientRect();
              const page = { left: r.left + this.win.scrollX, top: r.top + this.win.scrollY, right: r.right + this.win.scrollX, bottom: r.bottom + this.win.scrollY };
              return r.width > 0 && r.height > 0 && intersects(body, page) && !(page.left <= body.left && page.right >= body.right && page.top <= body.top && page.bottom >= body.bottom);
            });
            if (hit) {
              this.vanish(between(this.rng, this.timing.enterDelayMs));
              this.scheduleRemeasure();
              return;
            }
            // 足元の足場が消えた: 次の描画の前に確かめる。動いただけなら足元を合わせる (足元の要素だけを読む)。
            const foot = this.footElTop();
            if (foot === null) this.checkSoon();
            else if (Math.abs(foot - this.top) > 0.5) this.followFeet();
            // 姿の近くの変化: 全体の確認は 100ms に 1 回まで。間に起きた変化は、窓の終わりにまとめて確かめる。
            if (changed.some((el) => this.nearSprite(el))) {
              const wait = this.lastNearCheckAt + 100 - this.now();
              if (wait <= 0) {
                this.lastNearCheckAt = this.now();
                this.checkSoon();
              } else if (this.nearTimer === null) {
                this.nearTimer = this.win.setTimeout(() => {
                  this.nearTimer = null;
                  this.lastNearCheckAt = this.now();
                  this.checkSoon();
                }, wait);
              }
            }
          }
          this.scheduleRemeasure();
          return;
        }
        // モーダル・シートは開いた瞬間に隠す (計測を待たない)。
        if (this.modalOpen()) this.pause('modal');
        else this.resume('modal');
        // DOM の変化 (MutationObserver の通知は描画の前) で足場が消えた・動いた・ボタンが入ったら、
        // 再計測のまとめ待ちをせず、変化が描画される前に消す。
        this.checkSoon();
        this.scheduleRemeasure();
      });
      // 中身の入れ替わりに加えて、表示を変える属性 (クラス・hidden・open) の変化も契機にする (経路の途中に部品が出る)。
      observer.observe(this.watch, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class', 'hidden', 'open', 'style'] });
      this.cleanups.push(() => observer.disconnect());
    }
    const fonts = (doc as Document & { fonts?: FontFaceSet }).fonts;
    fonts?.ready.then(() => this.scheduleRemeasure()).catch(() => undefined);
  }

  /** 要素が足場 (またはその中身) か。 */
  private isPlatform(target: EventTarget): boolean {
    if (!(target instanceof Node)) return false;
    return this.platformEls.some((platform) => platform === target || platform.contains(target));
  }

  /**
   * いま立っている足場の上辺 (ページ座標)。表示枠の見える部分の真下にある足場の要素のうち、最も高いもの。
   * 足場の要素が分からない (計測の差し替えなど) ときは null。
   */
  private footTop(): number | null {
    if (this.platformEls.length === 0) return null;
    const sx = this.win.scrollX;
    const sy = this.win.scrollY;
    const left = this.x + SPRITE.sideInset;
    const right = this.x + SPRITE.width - SPRITE.sideInset;
    let top: number | null = null;
    let foot: Element | null = null;
    for (const platform of this.platformEls) {
      const rect = platform.getBoundingClientRect();
      if (rect.width <= 0 || rect.right + sx <= left || rect.left + sx >= right) continue;
      const edge = rect.top + sy;
      // 足元から離れた段 (別のカード) は数えない。
      if (Math.abs(edge - this.top) > SNAP_TOLERANCE + 1) continue;
      if (top === null || edge < top) {
        top = edge;
        foot = platform;
      }
    }
    this.footEl = foot;
    return top;
  }

  /** 足元の要素 (最後に footTop で見つけたもの) の上辺だけを読む軽い確認。分からなければ null。 */
  private footElTop(): number | null {
    const el = this.footEl;
    if (!el || !el.isConnected) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const sx = this.win.scrollX;
    if (rect.right + sx <= this.x + SPRITE.sideInset || rect.left + sx >= this.x + SPRITE.width - SPRITE.sideInset) return null;
    return rect.top + this.win.scrollY;
  }

  /** 足元を、真下の足場の上辺に合わせる (足場が浮いても食い込まない)。 */
  private followFeet(): void {
    const top = this.footTop();
    if (top === null || top === this.top) return;
    this.top = top;
    this.place();
  }

  /** 動いている足場に乗ったまま、毎フレーム足元を合わせる。 */
  private ride(): void {
    if (this.rideTimer !== null) this.win.clearTimeout(this.rideTimer);
    // 終了イベントが届かなくても、追従を続けたままにしない。
    this.rideTimer = this.win.setTimeout(() => {
      this.rideTimer = null;
      this.riding.clear();
      this.stopRide();
    }, SHIFT_FALLBACK_MS);
    if (this.rideFrame !== null) return;
    const step = (): void => {
      this.rideFrame = null;
      if (this.destroyed || !this.placed || this.blocked()) return;
      this.followFeet();
      if (this.riding.size > 0) this.rideFrame = this.requestFrame(step);
    };
    this.rideFrame = this.requestFrame(step);
  }

  private stopRide(): void {
    if (this.rideFrame !== null) {
      if (typeof this.win.cancelAnimationFrame === 'function') this.win.cancelAnimationFrame(this.rideFrame);
      else this.win.clearTimeout(this.rideFrame);
      this.rideFrame = null;
    }
    if (this.rideTimer !== null) {
      this.win.clearTimeout(this.rideTimer);
      this.rideTimer = null;
    }
    this.riding.clear();
    if (this.placed && !this.destroyed && !this.blocked()) {
      this.followFeet();
      this.scheduleRemeasure();
    }
  }

  /**
   * 要素がキャラクターの周囲、または歩ける範囲 (いまの足場の全幅) の足元にかかっているか。
   * 歩いて向かう先の足場が動く場合も含める (左右 8px、上下 40px の余裕)。
   */
  private nearSprite(target: EventTarget): boolean {
    if (!this.placed || !(target instanceof Element)) return false;
    const rect = target.getBoundingClientRect();
    const from = Math.min(this.x, this.segment?.minX ?? this.x);
    const to = Math.max(this.x, this.segment?.maxX ?? this.x);
    const left = from - this.win.scrollX - 8;
    const right = to - this.win.scrollX + SPRITE.width + 8;
    const top = this.top - this.win.scrollY - 40;
    const bottom = this.top - this.win.scrollY + 40;
    return rect.right > left && rect.left < right && rect.bottom > top && rect.top < bottom;
  }

  /** 位置変化の終了が届かない場合の保険。まだ動いていれば待ち続け、長すぎれば出直す。 */
  private armShiftFallback(): void {
    this.clearTimer('shift');
    this.shiftTimer = this.win.setTimeout(() => {
      this.shiftTimer = null;
      if (this.stillShifting() && this.shiftChecks < SHIFT_MAX_CHECKS) {
        this.shiftChecks += 1;
        this.armShiftFallback();
        return;
      }
      const moving = this.stillShifting();
      this.shifting.clear();
      if (moving) {
        // 安全を確かめられない: 非表示のまま、動きが落ち着いてから安全な場所に出直す。
        this.pauses.delete('shift');
        this.vanish(between(this.rng, this.timing.enterDelayMs));
        return;
      }
      this.resume('shift');
    }, SHIFT_FALLBACK_MS);
  }

  /** 見張っている要素で、有限のアニメーション・トランジションがまだ動いているか。 */
  private stillShifting(): boolean {
    for (const target of this.shifting.keys()) {
      const animations = (target as Element & { getAnimations?: () => Animation[] }).getAnimations?.() ?? [];
      if (animations.some((a) => a.playState === 'running' && a.effect?.getTiming().iterations !== Infinity)) return true;
    }
    return false;
  }

  /** タイマー・計測を止めておく休止 (画面外の休止はスクロール停止の確認だけ続ける)。 */
  private blocked(): boolean {
    return this.pauses.has('hidden') || this.pauses.has('modal') || this.pauses.has('shift') || this.pauses.has('input');
  }

  /** 入力欄にフォーカスがあるか (focusout の直後は、まだ次の要素に移っていないことがあるので activeElement で見る)。 */
  private typing(): boolean {
    const active = this.win.document.activeElement;
    return active instanceof Element && active.matches(INPUT_SELECTOR);
  }

  private modalOpen(): boolean {
    return this.win.document.querySelector(MODAL_SELECTOR) !== null;
  }

  private noteActivity(): void {
    const wasInactive = this.now() - this.lastActivityAt >= this.behavior.inactiveSleepAfterMs;
    this.lastActivityAt = this.now();
    // 無操作のあいだに伏せて休んでいた: 操作が戻ったら、少しして動き出す (眠りは下で起きる)。
    if (wasInactive && this.action === 'rest' && this.placed && this.pauses.size === 0 && !this.airborne) {
      this.interrupt();
      this.after(between(this.rng, [300, 1_200]), () => this.nextAction());
    }
    if (this.action === 'sleep' && !this.wakeRolled && this.pauses.size === 0) {
      this.wakeRolled = true;
      if (this.rng() < this.timing.wakeOnActivityChance) {
        this.interrupt();
        this.after(between(this.rng, [300, 1_200]), () => this.wake());
      }
    }
  }

  /** 足場の間の移動を、踏み切る前にやめて立ち止まる (踏切の前から足場が動いているときと同じ)。踏み切ったあと・登場では false。 */
  private skipBeforeTakeoff(): boolean {
    if (!this.airborne || this.entering || !this.path || this.now() >= this.path.takeoff) return false;
    this.log('jump:skipped:moving');
    this.interrupt();
    this.action = 'idle';
    this.idle(between(this.rng, this.behavior.idleMs));
    return true;
  }

  /**
   * ジャンプの途中で画面が動いた・変わった: 経路の安全を保てないので、隠れて安全な足場から出直す。スクロールでは、
   * 固定の足場だけ・本文の足場だけを使う経路 (左右の端からの登場・足場の間の移動) は、足場と一緒に動くので続ける。
   * 続けられなければ、描いていた姿勢と位置のまま短くフェードで消す (それ以外の契機は即座に消す)。
   */
  private abortAirborne(scroll = false): boolean {
    if (this.airborne) {
      // 横のスクロール・ピンチズームでは、端から入る・足場をつなぐ前提 (画面の左右の端の位置) が変わるので続けない。
      const sideways = this.win.scrollX !== this.path?.sx || (this.win.visualViewport?.scale ?? 1) !== 1;
      if (scroll && this.path?.frame && !sideways) {
        this.path.scrolled = true;
        // 体が重なってはいけないもの (入力欄など) が、スクロールで経路にかかってきたら続けない (通知のたびに確かめる)。
        if (this.pathStillClear()) return false;
      }
      this.log(scroll ? 'jump:faded' : 'jump:aborted');
      this.vanish(between(this.rng, this.timing.enterDelayMs), scroll);
      return true;
    }
    // その場で跳ねている途中: 頭の上の余白を確かめ直せないので、足場に降りて立ち止まる (立ち姿は呼ぶ側で確かめる)。
    // スクロールでは、足場と一緒に動くので跳ね続ける (着地の高さへ飛ばない)。
    if (this.lift > 0 && this.placed && !scroll) {
      this.log('hop:aborted');
      this.interrupt();
      this.action = 'idle';
      this.render(ROW.idle, IDLE_OPEN);
      this.after(between(this.rng, this.behavior.idleMs), () => this.nextAction());
    }
    return false;
  }

  /** 足場 (またはその近く) で、位置の変わるアニメーション・トランジションが動いている途中か。 */
  private platformsMoving(): boolean {
    if (this.riding.size > 0 || this.shifting.size > 0) return true;
    return this.platformEls.some((el) => {
      const animations = (el as Element & { getAnimations?: () => Animation[] }).getAnimations?.() ?? [];
      return animations.some((a) => a.playState === 'running' && a.effect?.getTiming().iterations !== Infinity);
    });
  }

  /**
   * 画面に固定された足場 (下部ナビ) に立っている間のスクロール・画面の高さの変化: 足元をナビの上辺に合わせて
   * ページ座標をずらし、描画は画面に固定する (スクロールの通知が描画より遅れても、ナビから浮いて見えない)。
   * 立っていなければ false。ナビが見えなくなったら隠れて出直す。
   */
  private rideFixed(): boolean {
    if (!this.placed || this.airborne || !this.segment?.fixed) return false;
    if (!this.rideEl) {
      const index = this.boxes.findIndex(
        (b) => (b as Rect & { fixed?: boolean }).fixed && Math.abs(b.top - this.top) <= SNAP_TOLERANCE + 1 && b.left <= this.x + SPRITE.sideInset + 1 && b.right >= this.x + SPRITE.width - SPRITE.sideInset - 1,
      );
      this.rideEl = index >= 0 ? (this.platformEls[index] ?? null) : null;
    }
    const el = this.rideEl;
    const rect = el?.isConnected ? el.getBoundingClientRect() : null;
    if (!rect || rect.width <= 0 || rect.height <= 0 || rect.top <= 0 || rect.top >= this.win.innerHeight) {
      this.rideEl = null;
      this.pinned = false;
      this.vanish(between(this.rng, this.timing.enterDelayMs), true);
      return true;
    }
    const dx = this.win.scrollX - this.seenScroll.x;
    // 固定の足場が横にずれた・狭まった: 足元の真下に上辺がなければ、見えている姿をフェードで消して出直す。
    const footLeft = this.x + dx + SPRITE.sideInset - this.win.scrollX;
    if (footLeft < rect.left || footLeft + SPRITE.width - 2 * SPRITE.sideInset > rect.right) {
      this.rideEl = null;
      this.pinned = false;
      this.vanish(between(this.rng, this.timing.enterDelayMs), true);
      return true;
    }
    const top = rect.top + this.win.scrollY;
    const dy = top - this.top;
    this.seenScroll = { x: this.win.scrollX, y: this.win.scrollY };
    this.top = top;
    this.x += dx;
    this.segment = shifted(this.segment, dx, dy);
    this.pinned = true;
    this.place();
    return true;
  }

  private onScroll(): void {
    this.abortAirborne(true);
    this.stopLiveOnViewChange();
    this.noteActivity();
    const riding = this.rideFixed();
    this.seenScroll = { x: this.win.scrollX, y: this.win.scrollY };
    // その場で跳ねている途中: スクロールのあとの画面で頭の上の空きを確かめ直す (入力欄などがかかれば、姿のままフェード)。
    if (this.lift > 0 && this.placed && !this.airborne) {
      this.view = viewport(this.win);
      if (!this.hopRoom()) {
        this.log('hop:faded');
        this.vanish(between(this.rng, this.timing.enterDelayMs), true);
      }
    }
    // スクロールの速さ (CSS px / 秒) の最大を、止まるまで覚えておく。
    const t = this.now();
    const y = this.win.scrollY;
    if (this.lastScroll && t > this.lastScroll.t) {
      const speed = (Math.abs(y - this.lastScroll.y) / (t - this.lastScroll.t)) * 1000;
      this.scrollPeak = Math.max(this.scrollPeak, speed);
    }
    this.lastScroll = { y, t };
    this.clearTimer('scroll');
    if (this.destroyed || this.blocked()) return;
    // 下部ナビの上に立っている体は、画面に対して止まっている (抜けない)。
    if (!riding) this.noteExit();
    // 画面の外で端から出直すのを待っている間・まだ入れていない間にスクロールした: 予約を消し、止まってから確かめ直す。
    if ((this.placed && this.pauses.has('offscreen')) || (!this.placed && !this.entering)) this.clearActionTimers();
    this.scrollTimer = this.win.setTimeout(() => {
      this.scrollTimer = null;
      this.onScrollEnd();
    }, this.timing.scrollIdleMs);
  }

  /**
   * スクロールの途中で、立っている体 (描いている位置) が見えている範囲の上・下へ完全に抜けたかを記録する
   * (スクロールの向きではなく、どちらの端を抜けたか)。また見えてきたら記録を消す。
   */
  /** 描いている姿の見える範囲の上下 (カード裏に沈んで切り取られた部分・跳ねた高さ・姿勢のずれを含める)。 */
  private drawnRange(): { head: number; foot: number } {
    const head = this.top - SPRITE.height - this.lift + this.sink + this.poseY;
    return { head, foot: head + SPRITE.height - Math.min(SPRITE.height, Math.max(0, this.sink)) };
  }

  private noteExit(view = viewport(this.win)): void {
    if (!this.placed || this.airborne) return;
    // 抜けた端から出直すのを待っている間は、抜けたときの記録を保つ (元の位置が見えたら onScrollEnd で再開する)。
    if (this.pauses.has('offscreen') && this.intent?.strict) return;
    const { head, foot } = this.drawnRange();
    if (foot <= view.top) this.exitSeen = 'top';
    else if (head >= view.bottom) this.exitSeen = 'bottom';
    else this.exitSeen = null;
  }

  private onScrollEnd(): void {
    // スクロールしても続けた経路の途中: 着いてから確かめる (抜けた端の記録は立ち姿で決める。速さの記録は着くまで残す)。
    if (this.airborne && this.placed && (!this.path?.scrolled || this.pathStillClear())) {
      this.scrollTimer = this.win.setTimeout(() => {
        this.scrollTimer = null;
        this.onScrollEnd();
      }, 100);
      return;
    }
    const fast = this.scrollPeak >= this.interaction.fastScroll;
    this.scrollPeak = 0;
    this.lastScroll = null;
    // 止まった画面で、続けた経路に重なってはいけないものがかかっていれば、姿のままフェード。
    if (this.airborne && this.path?.scrolled && !this.pathStillClear()) {
      this.vanish(between(this.rng, this.timing.enterDelayMs), true);
      return;
    }
    // 固定の足場の追従を終える (描画は、固定の足場に立っている間は画面に固定のまま。位置はスクロールのたびに合わせてある)。
    if (this.pinned) {
      this.pinned = false;
      this.rideEl = null;
      this.place();
    }
    if (this.destroyed || this.blocked()) return;
    if (!this.placed) {
      // 登場の途中で止められた・まだ入れていない: 同じ意図のまま、止まった画面でもう一度確かめる。
      this.scheduleEnter(0);
      return;
    }
    const view = this.measureFn(this.root, this.selector, this.win).view;
    this.view = view;
    const inView =
      this.top - SPRITE.height >= view.top &&
      this.top <= view.bottom &&
      this.x + SPRITE.sideInset >= view.left &&
      this.x + SPRITE.width - SPRITE.sideInset <= view.right;
    // 元の位置の体 (描いている姿の見える部分) が一部でも見えている: その場の続きとして描いたまま待つ (端から入り直さない)。
    const drawn = this.drawnRange();
    const posedNow = this.sink !== 0 || this.lift !== 0 || this.poseX !== 0 || this.poseY !== 0;
    if (!inView && !posedNow && drawn.foot > view.top && drawn.head < view.bottom) {
      // 元の位置にまだ立てるか (足場・文字・部品) を確かめてから描く。立てなければ、見えている部分をフェードで消して出直す。
      if (!this.currentSegment()) {
        this.vanish(between(this.rng, this.timing.enterDelayMs), true);
        return;
      }
      this.exitSeen = null;
      if (this.intent?.strict) this.intent = null;
      this.pause('offscreen');
      this.setVisible(true);
      return;
    }
    if (inView) {
      // 固定の足場の上: 止まった画面で、まだ立てるか (ほかの固定の要素に覆われた・足場が変わった) を確かめる。
      if (this.segment?.fixed && !this.currentSegment()) {
        this.vanish(between(this.rng, this.timing.enterDelayMs), true);
        return;
      }
      // 逆にスクロールして元の位置が見えてきた: その場の続きから (置き直さない)。
      this.exitSeen = null;
      if (this.intent?.strict) this.intent = null;
      this.resume('offscreen');
      // 速いスクロールのあとは転ぶ (素材待ち。素材がなければ見送る)。観戦の演出中は転ばない (演出を途中で切らない)。
      if (fast && this.liveNow) this.log('tumble:skipped:live');
      else if (fast && this.placed && this.pauses.size === 0) this.react('tumble');
      return;
    }
    this.noteExit(view);
    // 休止で姿勢 (沈んだ深さなど) が立ち姿に戻ると、抜けていた体が画面に出ることがある: そのときは隠しておく
    // (逆にスクロールして元の位置が見えたら、resume で同じ場所に戻る)。
    const posed = this.sink !== 0 || this.lift !== 0 || this.poseX !== 0 || this.poseY !== 0;
    this.pause('offscreen');
    if (posed) this.setVisible(false);
    // 姿勢のある (沈んだなど) 体が一部だけ見えていた: 休止で立ち姿に戻ると跳ねて見えるので隠し、近い端から出直す。
    const partlyPosed = posedNow && drawn.foot > view.top && drawn.head < view.bottom ? (drawn.head < view.top ? 'top' : 'bottom') : null;
    const edge = this.exitSeen ?? partlyPosed ?? (this.intent?.strict ? this.intent.edge : null);
    if (!edge) return;
    // 体が上・下へ完全に抜けた: その端から出直す (少し待ってから。待つ間に元の位置が見えてくれば、そのまま続ける)。
    this.intent = { edge, strict: true };
    this.after(between(this.rng, this.motion.edgeReturnDelayMs), () => this.returnFromEdge());
  }

  /**
   * 画面の外に抜けたまま待っている: 抜けた端から最初の足場への経路があれば、元の位置を離れて端から入る。
   * なければ元の位置に残ったまま待つ (逆にスクロールすれば、元の位置がそのまま見えてくる)。
   */
  private returnFromEdge(): void {
    if (this.destroyed || !this.placed || this.blocked() || !this.pauses.has('offscreen') || !this.intent?.strict) return;
    if (this.scrollTimer !== null) return;
    if (this.animating()) {
      this.after(300, () => this.returnFromEdge());
      return;
    }
    const wait = this.nextEntryAt - this.now();
    if (wait > 0) {
      this.after(wait, () => this.returnFromEdge());
      return;
    }
    const terrain = this.survey();
    const view = terrain.view;
    if (this.top - SPRITE.height >= view.top && this.top <= view.bottom && this.x + SPRITE.sideInset >= view.left && this.x + SPRITE.width - SPRITE.sideInset <= view.right) {
      this.exitSeen = null;
      this.intent = null;
      this.resume('offscreen');
      return;
    }
    // 元の位置の描いている体が一部でも見えていて、まだ立てるなら、端から入り直さない (その場の続きとして描いたまま待つ)。
    if (this.sprite.dataset.visible === 'true' && this.top > view.top && this.top - SPRITE.height < view.bottom && this.currentSegment()) {
      this.exitSeen = null;
      this.intent = null;
      return;
    }
    const plan = this.planEntry(terrain);
    if (!plan) return;
    this.setVisible(false);
    this.startEntry(plan);
  }

  // ------------------------------------------------------------------ 休止・再開

  private pause(reason: PauseReason): void {
    if (this.destroyed || this.pauses.has(reason)) return;
    this.pauses.add(reason);
    // 足場の外に体が出ている途中 (しがみつき・ぶら下がり・ジャンプ) なら、立っていた位置へ戻して見せずに、
    // 休止が解けたら安全な足場から出直す。
    const offFoot = this.airborne;
    this.interrupt();
    // 休止中に届いた・待っていた出来事は、休止が解けてもまとめて再生しない。
    this.dropPendingLive();
    if (offFoot) {
      this.setVisible(false);
      this.placed = false;
      this.segment = null;
    }
    this.cancelCheck();
    this.stopCursorWatch();
    // 足場への追従もやめる (休止が解けたときに計測し直す)。スクロールの止まりを待たずに固定の足場の追従も解く。
    this.stopRide();
    this.pinned = false;
    this.rideEl = null;
    if (reason === 'hidden' || reason === 'modal') {
      // 位置変化の見張りもやめる (休止が解けたときに足場を計測し直すので、ここで待つ必要はない)。
      this.clearTimer('shift');
      this.shifting.clear();
      this.pauses.delete('shift');
    }
    if (reason !== 'offscreen') {
      // 即座に消す (フェードしない)。休止中は計測・スクロールの補助タイマーも残さない。
      this.setVisible(false);
      this.clearTimer('remeasure');
      this.clearTimer('scroll');
    }
  }

  private resume(reason: PauseReason): void {
    if (this.destroyed || !this.pauses.delete(reason) || this.pauses.size > 0) return;
    if (!this.placed) {
      this.scheduleEnter(between(this.rng, this.timing.enterDelayMs) / 2);
      return;
    }
    // 休止中に画面が変わったかもしれない: 計測し直して、同じ場所に立てるときだけ続ける。
    const segment = this.currentSegment();
    if (segment) {
      this.setVisible(true);
      this.run({ action: 'idle', durationMs: between(this.rng, this.behavior.idleMs) });
    } else {
      this.placed = false;
      this.setVisible(false);
      this.scheduleEnter(between(this.rng, this.timing.enterDelayMs));
    }
  }

  // ------------------------------------------------------------------ 計測

  private scheduleRemeasure(): void {
    if (this.destroyed || this.blocked()) return;
    this.clearTimer('remeasure');
    this.remeasureTimer = this.win.setTimeout(() => {
      this.remeasureTimer = null;
      this.remeasure();
    }, this.timing.remeasureDebounceMs);
  }

  private remeasure(): void {
    if (this.destroyed || this.blocked()) return;
    if (!this.placed) {
      this.scheduleEnter(0);
      return;
    }
    if (this.animating()) {
      this.scheduleRemeasure();
      return;
    }
    const segment = this.currentSegment();
    if (!segment) {
      // 足場が動いた・消えた: 文字やボタンに重ならないよう、すぐに姿を消して出直す。
      this.vanish(between(this.rng, this.timing.enterDelayMs));
      return;
    }
    this.segment = segment;
    // 画面の外で、抜けた端から出直すのを待っている: 変化のあとで経路ができたかを確かめる。
    if (this.pauses.has('offscreen') && this.intent?.strict) {
      this.returnFromEdge();
      return;
    }
    if (this.action === 'walk') {
      // 歩いている途中で足場が縮んだら、新しい範囲の中で止まる。
      const clamped = clamp(this.x, segment.minX, segment.maxX);
      if (clamped !== this.x) {
        this.x = clamped;
        this.run({ action: 'idle', durationMs: between(this.rng, this.behavior.idleMs) });
      }
    }
  }

  /**
   * DOM の変化の確認を、次の描画の直前 (requestAnimationFrame) に 1 回だけ行う。
   * 変化が描画されるより前に確かめられ、ライブの更新のように変化が続いても計測は 1 フレーム 1 回で済む。
   */
  private checkSoon(): void {
    // 空中にいるときは、変化が描画される前 (いま) に中断して隠れる。
    if (this.abortAirborne()) return;
    if (this.checkFrame !== null || this.destroyed || !this.placed || this.pauses.size > 0) return;
    const run = (): void => {
      this.checkFrame = null;
      this.checkNow();
    };
    this.checkFrame = typeof this.win.requestAnimationFrame === 'function' ? this.win.requestAnimationFrame(run) : this.win.setTimeout(run, 0);
  }

  private cancelCheck(): void {
    if (this.checkFrame === null) return;
    if (typeof this.win.cancelAnimationFrame === 'function') this.win.cancelAnimationFrame(this.checkFrame);
    else this.win.clearTimeout(this.checkFrame);
    this.checkFrame = null;
  }

  /** いまの位置にまだ立てるかを、その場で確かめる (立てなければ即座に消えて出直す)。 */
  private checkNow(): void {
    if (this.destroyed || !this.placed || this.pauses.size > 0) return;
    const segment = this.currentSegment();
    if (!segment) {
      this.vanish(between(this.rng, this.timing.enterDelayMs));
      return;
    }
    if (this.x < segment.minX || this.x > segment.maxX) {
      this.x = clamp(this.x, segment.minX, segment.maxX);
      this.run({ action: 'idle', durationMs: between(this.rng, this.behavior.idleMs) });
      return;
    }
    // 止まっている間 (眠り・休みを含む) に画面が変わって、体が文字を隠し始めた: 上限の時間のうちに、次の行動を
    // 決め直して離れる (nextAction が文字を隠さない位置へ動かす)。
    const resting = ['idle', 'look', 'rest', 'sleep', 'groom', 'stretch'].includes(this.action ?? '');
    if (resting && !this.liveNow && this.textTimer === null && this.coversText(this.x, this.top)) {
      this.notePosition();
      const wait = Math.max(0, this.motion.textHoldMs - 1_500 - (this.now() - this.textHold!.since));
      this.textTimer = this.win.setTimeout(() => {
        this.textTimer = null;
        if (this.destroyed || !this.placed || this.pauses.size > 0 || this.airborne || this.liveNow) return;
        if (!['idle', 'look', 'rest', 'sleep', 'groom', 'stretch'].includes(this.action ?? '') || !this.coversText(this.x, this.top)) return;
        this.log('text:recheck');
        this.interrupt();
        this.nextAction();
      }, wait);
    }
    // エフェクトを出している途中に、画面が変わってエフェクトが見えている範囲で切れるようになったら、演出をやめる。
    const showing = this.liveNow?.id;
    if (showing && !this.reactionRoom(showing, this.dir)) {
      this.log('live:stopped:room');
      this.endLive();
    }
  }

  private currentSegment(): Segment | null {
    // 固定の足場に立っていれば固定の足場から探す (同じ高さに来た本文の足場に乗り移らない)。
    const fixed = this.segment?.fixed === true;
    this.survey();
    this.segment = (fixed ? findSegment(this.segments.filter((s) => s.fixed), this.top, this.x, SNAP_TOLERANCE) : null) ?? findSegment(this.segments, this.top, this.x, SNAP_TOLERANCE);
    // 小さなずれ (フォントの読み込み・端数・ホバーで浮くタイル) は、足元を新しい上辺に合わせ直す。
    if (this.segment) {
      // 段の高さ (最も高い上辺) ではなく、真下の足場の上辺に立つ。
      const top = this.footTop() ?? this.segment.top;
      if (top !== this.top) {
        this.top = top;
        if (this.placed) this.place();
      }
    }
    return this.segment;
  }

  /** 画面の入場アニメーション (有限のもの) が動いているか。動いている間の計測は位置がずれる。 */
  private animating(): boolean {
    const getAnimations = (this.root as Element & { getAnimations?: (o?: { subtree: boolean }) => Animation[] }).getAnimations;
    if (typeof getAnimations !== 'function') return false;
    return getAnimations.call(this.root, { subtree: true }).some((animation) => {
      const iterations = animation.effect?.getTiming().iterations;
      return animation.playState === 'running' && iterations !== Infinity;
    });
  }

  // ------------------------------------------------------------------ 登場・退場

  private scheduleEnter(delay: number): void {
    // 登場の途中は予約し直さない (古いタイマーで二重に登場しない)。
    if (this.destroyed || this.placed || this.entering) return;
    this.clearActionTimers();
    this.after(delay, () => this.tryEnter());
  }

  /** 計測して、足場の一覧・要素・箱・見えている範囲を覚える。 */
  private survey(): MeasuredTerrain {
    const terrain = this.measureFn(this.root, this.selector, this.win);
    if (!this.pinned) this.seenScroll = { x: this.win.scrollX, y: this.win.scrollY };
    this.view = terrain.view;
    this.platformEls = terrain.elements ?? [];
    this.containers = terrain.containers;
    this.segments = computeSegments(terrain);
    // 計測を差し替えたテストなど、箱のないときは上辺から下へ 60 px の箱とみなす。
    this.boxes = terrain.boxes ?? terrain.platforms.map((p) => ({ left: p.left, right: p.right, top: p.top, bottom: p.top + 60 }));
    this.docBottom = terrain.docBottom;
    return terrain;
  }

  /**
   * 画面の端から登場する。端は意図 (スクロールで抜けた端 / 前の画面から引き継いだ左右 / なし) で決め、その端から
   * 最初の足場までの安全な経路があるときだけ入る。なければ画面の外で待ち、スクロールの停止・リサイズ・DOM の変化で
   * もう一度確かめる (別の端や画面の中へ置き直さない)。
   */
  private tryEnter(): void {
    if (this.destroyed || this.placed || this.entering || this.blocked()) return;
    // スクロールの途中は始めない (止まったときに onScrollEnd が確かめ直す)。
    if (this.scrollTimer !== null) return;
    if (this.modalOpen()) {
      this.pause('modal');
      return;
    }
    if (this.animating() && this.animationWaits < MAX_ANIMATION_WAITS) {
      this.animationWaits += 1;
      this.after(300, () => this.tryEnter());
      return;
    }
    this.animationWaits = 0;
    // 引っ込んだ直後は、続けて出直さない。
    const wait = this.nextEntryAt - this.now();
    if (wait > 0) {
      this.after(wait, () => this.tryEnter());
      return;
    }
    const terrain = this.survey();
    const plan = this.planEntry(terrain);
    if (!plan) return;
    this.startEntry(plan);
  }

  /** 登場を試す端の順。 */
  private entryEdges(): Edge[] {
    const intent = this.intent;
    if (intent?.strict) return [intent.edge];
    const side: Edge = intent && (intent.edge === 'left' || intent.edge === 'right') ? intent.edge : this.rng() < 0.5 ? 'left' : 'right';
    const order: Edge[] = [side, side === 'left' ? 'right' : 'left'];
    // 引っ込んだ端など、意図の端 (上下を含む) があれば最初に試す。
    return intent ? [intent.edge, ...order.filter((e) => e !== intent.edge)] : order;
  }

  /**
   * 登場の経路を選ぶ (安全な経路のある最初の端から)。なければ null (記録だけ残す)。
   * PC (wide) の初回・画面遷移では、左右の端から本文の足場へ (なければ、そこから本文へ渡れる固定の足場へ) 入るのを
   * 優先し、それもなければ上端から本文の足場へ落ちて入る。どちらもなければ左右の端から固定の足場へ入る。
   */
  private planEntry(terrain: MeasuredTerrain): MovePlan | null {
    const view = terrain.view;
    const visible = visibleSegments(this.segments, view);
    const edges = this.entryEdges();
    // のぞく・立ち止まらず入る・のぞいて引っ込む (直前に引っ込んだときは引っ込まない)。
    const peek = this.rng() < this.motion.entryPeekChance;
    const retreat = peek && this.lastEntryMode !== 'retreat' && this.rng() < this.motion.entryRetreatChance;
    const holdMs = between(this.rng, this.motion.peekHoldMs);
    const walk = { speed: this.behavior.walkSpeed, frameMs: this.animation.walkFrameMs };
    const wide = this.wide();
    const take = (edge: Edge, targets = visible): { plan: MovePlan; margin: number; penalty: number }[] => {
      const dir: -1 | 1 = this.rng() < 0.5 ? -1 : 1;
      const plans = entryPlans(edge, targets, this.boxes, view, { mode: peek ? 'peek' : 'direct', holdMs, dir, docBottom: terrain.docBottom, walk }, DEFAULT_TERRAIN, this.motion);
      return this.safePlans(plans, { beyond: edge, docBottom: terrain.docBottom });
    };
    const choose = (safe: readonly { plan: MovePlan; margin: number; penalty: number }[]): MovePlan | null => {
      const chosen = pickPlan(this.rng, safe);
      return chosen ? (retreat ? retreatOf(chosen.plan) : chosen.plan) : null;
    };
    const sides = edges.filter((e) => e === 'left' || e === 'right');
    if (wide && sides.length === edges.length) {
      // PC: 左右の両方の候補を、本文 → 本文へ渡れる固定の足場 → (上端) → ほかの固定の足場の順に選ぶ (同じ順位では端の好み)。
      // 抜けた端の意図 (strict) があれば、その端だけ。
      const reach = new Map<Segment, boolean>();
      const reaches = (segment: Segment): boolean => reach.get(segment) ?? reach.set(segment, this.reachesContent(segment)).get(segment)!;
      const found = sides.map((edge) => {
        const safe = take(edge);
        const content = safe.filter((o) => !o.plan.end?.segment.fixed);
        const bars = safe.filter((o) => o.plan.end?.segment.fixed);
        const linked = content.length > 0 ? [] : bars.filter((o) => reaches(o.plan.end!.segment));
        return { content, linked, bars };
      });
      for (const tier of ['content', 'linked'] as const) {
        for (const f of found) {
          const plan = choose(f[tier]);
          if (plan) return plan;
        }
      }
      if (!this.intent?.strict) {
        const plan = choose(take('top', visible.filter((s) => !s.fixed)));
        if (plan) return plan;
      }
      for (const f of found) {
        const plan = choose(f.bars);
        if (plan) return plan;
      }
    } else {
      for (const edge of edges) {
        // 下端からは側面をよじ登る (その素材がなければ入らない)。上端・左右の素材がなくても、v0.2 のコマで描ける。
        if (edge === 'bottom' && !this.hasClips(['sideMount', 'sideClimb', 'sideLedge', 'climb'])) continue;
        const plan = choose(take(edge));
        if (plan) return plan;
      }
    }
    this.log(`enter:none:${edges.join('/')}`);
    return null;
  }

  /** PC: 固定の足場から、いま見えている本文の足場へ安全に渡れる経路 (歩いて寄ってからの移動) があるか。 */
  private reachesContent(segment: Segment): boolean {
    return this.safeMoves(segment).some((o) => o.plan.end && !o.plan.end.segment.fixed);
  }

  /**
   * 候補の経路のうち、全体が安全なもの (見えている範囲に収まり、文字・操作部品などに重ならない)。
   * 側面をつかむ経路は、その要素自身の面を数えない (中の文字・部品は数える)。ほかは、出発・着地の要素自身の
   * 背景・枠に decorAllowance だけ重なってよい。
   */
  private safePlans(plans: readonly MovePlan[], options: { beyond?: Edge; docBottom?: number }): { plan: MovePlan; margin: number; penalty: number }[] {
    const view = this.view;
    if (!view || plans.length === 0) return [];
    const out: { plan: MovePlan; margin: number; penalty: number }[] = [];
    const onwardCache = new Map<string, number>();
    // 障害物は、経路の組 (つかまる側面の要素・出発と着地の要素) ごとに 1 回だけ集める。出発・着地の要素を包む入れ物
    // (カードの中の枠など) の背景・枠は、その上に立っているときと同じく数えない (中の文字・部品は数える)。
    const groups = new Map<string, Rect[]>();
    const keyOf = (plan: MovePlan): string => (plan.wallBox !== null ? `w${plan.wallBox}` : `p${plan.fromBox ?? ''}:${plan.toBox ?? ''}`);
    for (const plan of plans) {
      const key = keyOf(plan);
      if (groups.has(key)) continue;
      const through = new Set<Element>();
      for (const index of [plan.fromBox, plan.toBox]) {
        const el = index !== null ? this.platformEls[index] : undefined;
        for (let node = el?.parentElement; node && node !== this.root; node = node.parentElement) if (this.containers?.has(node)) through.add(node);
      }
      // つかまる側面の要素は、その面 (背景色・枠) を数えない。操作部品 (ボタンなど) の面は数える (かぶりは decorAllowance まで)。
      const wallEl = plan.wallBox !== null ? this.platformEls[plan.wallBox] : undefined;
      if (wallEl && !wallEl.closest(CONTROL_SELECTOR)) through.add(wallEl);
      const regions = plans.filter((p) => keyOf(p) === key).map((p) => p.bounds);
      groups.set(key, this.obstaclesIn(this.root, regions, this.win, through.size > 0 ? through : undefined, this.containers));
    }
    for (const plan of plans) {
      // 候補の要素自身 (出発・着地・つかまる側面) の箱だけを decorAllowance だけ縮める (座標ではなく要素で見分ける)。
      const selfEls = new Set([plan.fromBox, plan.toBox, plan.wallBox].filter((i): i is number => i !== null).map((i) => this.platformEls[i]).filter(Boolean));
      const decor = this.motion.decorAllowance;
      // 体が重なってはいけないもの (hard) だけで安全を確かめる。文字・画像 (soft) には重なってよい (読みやすい経路を
      // 選びやすくするだけ)。
      const found = groups.get(keyOf(plan))!;
      const soft = found.filter((o) => obstacleKind(o) === 'soft');
      const obstacles = found.filter((o) => obstacleKind(o) === 'hard').map((o) => {
        const source = (o as Rect & { source?: Element }).source;
        return source && selfEls.has(source) && this.decorative(source) ? { left: o.left + decor, top: o.top, right: o.right - decor, bottom: o.bottom - decor } : o;
      });
      // 計測を差し替えたテストなど、要素の分からない障害物は、候補の箱と同じ座標のものを縮める (従来どおり)。
      const selfBoxes = selfEls.size === 0 ? [plan.fromBox, plan.toBox].filter((i): i is number => i !== null).map((i) => this.boxes[i]).filter(Boolean) : [];
      const clear = {
        view,
        beyond: options.beyond,
        docBottom: options.docBottom,
        overhang: plan.wallBox !== null ? this.motion.edgeOverhang : 0,
        selfBoxes,
        decor,
      };
      if (!stepsAreClear(plan.steps, obstacles, clear)) continue;
      // 選びやすさ: 往復の抑制、文字にかからない経路、着いた先で歩ける幅とその先へ進める経路。
      const readable = stepsTouching(plan.steps, soft) > 0 ? this.motion.textTouchWeight : 1;
      const penalty = this.pairPenalty(plan) * this.revisit(plan) * readable * this.onward(plan.end?.segment ?? null, onwardCache);
      out.push({ plan, margin: stepsMargin(plan.steps, obstacles, clear), penalty });
    }
    return out;
  }

  /** 体が重なってはいけないもの (hard: 入力欄・重要な表示・フォーカスの輪など)。文字・画像には体が重なってよい。 */
  private bodyObstacles(regions: readonly Rect[]): Rect[] {
    return this.obstaclesIn(this.root, regions, this.win, undefined, this.containers).filter((o) => obstacleKind(o) === 'hard');
  }

  /**
   * 着いた先の足場の選びやすさ: 歩ける幅と、その先へ移れる経路 (小ジャンプ・飛び降り・よじ登りの候補。安全の確認は
   * しない形だけの数) が多いほど大きい。幅いっぱいのカードの上辺など、着いたあと動けない足場を選びにくくする。
   */
  private onward(segment: Segment | null, cache: Map<string, number>): number {
    if (!segment || !this.view) return 1;
    const key = `${segment.top}:${segment.left}:${segment.right}`;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    const visible = visibleSegments(this.segments, this.view);
    const current = visible.find((s) => s.top === segment.top && s.left === segment.left && s.right === segment.right) ?? segment;
    const targets = new Set<string>();
    const plans = [
      ...hopPlans(current, visible, this.boxes, DEFAULT_TERRAIN, this.motion),
      ...dropPlans(current, visible, this.boxes, DEFAULT_TERRAIN, this.motion),
      ...climbPlans(current, visible, this.boxes, DEFAULT_TERRAIN, this.motion),
    ];
    for (const p of plans) if (p.end) targets.add(`${p.end.segment.top}:${p.end.segment.left}`);
    const width = Math.max(0, current.maxX - current.minX);
    const value = (0.4 + Math.min(width, 200) / 200) * (0.5 + Math.min(targets.size, 4) * 0.375);
    cache.set(key, value);
    return value;
  }

  /**
   * 要素の箱が背景色・枠だけの飾りか (かぶりを許してよいか)。操作部品 (中のラベル・アイコンを箱で数えている)・
   * 背景の画像・疑似要素の内容・フォーカスの輪がある要素は、箱を縮めずに数える。
   */
  private decorative(el: Element): boolean {
    if (el.closest(CONTROL_SELECTOR)) return false;
    // 直下に文字がある要素は、箱で文字を数えているので縮めない。
    if (Array.from(el.childNodes).some((node) => node.nodeType === 3 && node.textContent?.trim())) return false;
    const style = this.win.getComputedStyle(el);
    if (style.backgroundImage && style.backgroundImage !== 'none') return false;
    for (const pseudo of ['::before', '::after']) {
      try {
        const content = this.win.getComputedStyle(el, pseudo).content;
        if (content && content !== 'none' && content !== 'normal') return false;
      } catch {
        return false;
      }
    }
    return true;
  }

  /** 直前に渡った 2 つの要素の間の経路 (行き・帰り) なら、しばらく選びにくくする。 */
  private pairPenalty(plan: MovePlan): number {
    const pair = this.lastPair;
    if (!pair || this.now() - pair.at > this.motion.pairCooldownMs) return 1;
    const a = plan.fromBox !== null ? this.platformEls[plan.fromBox] ?? null : null;
    const b = plan.toBox !== null ? this.platformEls[plan.toBox] ?? null : null;
    const same = (a === pair.a && b === pair.b) || (a === pair.b && b === pair.a);
    return same && a !== null && b !== null ? this.motion.pairPenalty : 1;
  }

  /** PC: 最近着地した足場の要素へ戻る経路を選びにくくする (同じ段の往復を減らす。狭い場所では戻ってもよい)。 */
  private revisit(plan: MovePlan): number {
    const el = plan.toBox !== null ? this.platformEls[plan.toBox] : undefined;
    return this.wide() && el && this.recent.includes(el) ? this.motion.revisitPenalty : 1;
  }

  /** PC: 着地した足場の要素を覚える (直近 3 つ) と、来た足場 (着いた直後に戻らない)。 */
  private noteLanding(plan: MovePlan, fromSegment: Segment | null = null): void {
    const el = plan.toBox !== null ? this.platformEls[plan.toBox] : undefined;
    if (el) this.recent = [...this.recent.filter((e) => e !== el), el].slice(-3);
    this.landing = { from: plan.fromBox !== null ? (this.platformEls[plan.fromBox] ?? null) : null, fromSegment, started: false, acted: false };
  }

  /** PC: 候補の移動が、着いた直後に来た足場へ戻るものか (要素が同じか、着く区間が来た区間と同じ)。 */
  private goesBack(plan: MovePlan): boolean {
    const l = this.landing;
    if (!l) return false;
    const to = plan.toBox !== null ? this.platformEls[plan.toBox] : undefined;
    if (l.from && to === l.from) return true;
    const a = l.fromSegment;
    const b = plan.end?.segment;
    return !!a && !!b && !a.fixed && !b.fixed && Math.abs(a.top - b.top) <= 1 && Math.abs(a.left - b.left) <= 1 && Math.abs(a.right - b.right) <= 1;
  }

  /** 経路の座標系 (スクロールで続けられるか)。上下の端からの登場・固定と本文の足場をまたぐ経路は null。 */
  private frameOf(plan: MovePlan): 'fixed' | 'page' | null {
    if (plan.edge === 'top' || plan.edge === 'bottom') return null;
    const kinds = [plan.fromBox, plan.toBox, plan.wallBox].filter((i): i is number => i !== null).map((i) => !!(this.boxes[i] as (Rect & { fixed?: boolean }) | undefined)?.fixed);
    if (kinds.length === 0) return null;
    return kinds.every(Boolean) ? 'fixed' : kinds.some(Boolean) ? null : 'page';
  }

  /** 経路を再生し始める (座標系とスクロール位置を覚える)。takeoff = 踏み切る時刻 (それまでは出発の足場の上に立っている)。 */
  private beginPath(plan: MovePlan, takeoff = 0): void {
    this.path = { frame: this.frameOf(plan), sx: this.win.scrollX, sy: this.win.scrollY, plan, scrolled: false, takeoff };
  }

  /**
   * スクロールで続けている経路が、いまの画面でも体が重なってはいけないもの (hard) にかからないか。経路自身の足場の要素の
   * 箱は、計画のとき (safePlans) と同じく、背景色・枠だけの飾りなら decorAllowance だけ縮めて数える (重要な表示・
   * フォーカスの輪は縮めない)。見えている範囲は数えない (外へ出た部分は描かれない)。
   */
  private pathStillClear(): boolean {
    const p = this.path;
    if (!p) return true;
    const { dx, dy } = this.pathShift();
    const steps = dx === 0 && dy === 0 ? p.plan.steps : p.plan.steps.map((step) => ({ ...step, x: step.x + dx, y: step.y + dy }));
    const own = new Set([p.plan.fromBox, p.plan.toBox, p.plan.wallBox].filter((i): i is number => i !== null).map((i) => this.platformEls[i]));
    const decor = this.motion.decorAllowance;
    const obstacles = this.bodyObstacles([boundsOf(sweptBoxes(steps))]).map((o) => {
      const source = (o as Rect & { source?: Element }).source;
      return source && own.has(source) && this.decorative(source) ? { left: o.left + decor, top: o.top, right: o.right - decor, bottom: o.bottom - decor } : o;
    });
    const clear = stepsAreClear(steps, obstacles, { view: { top: -Infinity, bottom: Infinity, left: -Infinity, right: Infinity } });
    if (!clear) this.log('path:blocked');
    return clear;
  }

  /** 固定の足場の経路を再生している間にスクロールした量 (着いた先のページ座標をずらす)。 */
  private pathShift(): { dx: number; dy: number } {
    const p = this.path;
    return p?.frame === 'fixed' ? { dx: this.win.scrollX - p.sx, dy: this.win.scrollY - p.sy } : { dx: 0, dy: 0 };
  }

  private hasClips(ids: readonly ClipId[]): boolean {
    return ids.every((id) => this.sheets.has(id));
  }

  /** 登場を始める (端の向こうから。最初の数コマは描かれない位置なので、瞬間的に現れない)。 */
  private startEntry(plan: MovePlan): void {
    this.interrupt();
    this.pauses.delete('offscreen');
    this.entering = plan;
    // 実際に使う端を意図として残す (中断・引っ込みのあとも、その端だけから入り直す)。
    if (plan.edge) this.intent = { edge: plan.edge, strict: true };
    this.airborne = true;
    this.placed = false;
    this.segment = null;
    this.history = [];
    this.lift = 0;
    this.sink = 0;
    this.exitSeen = null;
    this.action = 'enter';
    this.log(`enter:${plan.edge}:${plan.mode}`);
    this.beginPath(plan);
    const client = this.path?.frame === 'fixed';
    const target = plan.toBox !== null ? this.platformEls[plan.toBox] : undefined;
    const held = target ? this.frameRect(target, client) : null;
    // 端から現れるときはフェードしない (見え始めた画素から連続して描く)。
    this.sprite.dataset.instant = 'true';
    this.setVisible(true);
    this.playSteps(plan.steps, () => this.finishEntry(plan), () => !target || !held || this.sameRect(target, held, client));
  }

  private finishEntry(plan: MovePlan): void {
    this.entering = null;
    this.airborne = false;
    this.abs = null;
    this.lastEntryMode = plan.mode ?? null;
    if (!plan.end) {
      // のぞいて引っ込んだ: 同じ端の意図のまま (実際にのぞいた端を最初に)、しばらく空けて出直す。
      if (plan.edge) this.intent = { edge: plan.edge, strict: true };
      this.setVisible(false);
      this.nextEntryAt = this.now() + between(this.rng, this.motion.retreatCooldownMs);
      this.scheduleEnter(this.nextEntryAt - this.now());
      return;
    }
    this.intent = null;
    this.placed = true;
    const { dx, dy } = this.pathShift();
    const scrolled = this.path?.scrolled === true;
    this.path = null;
    this.x = plan.end.x + dx;
    this.top = plan.end.top + dy;
    this.segment = shifted(plan.end.segment, dx, dy);
    this.top = this.footTop() ?? this.top;
    this.noteLanding(plan);
    this.action = 'idle';
    this.render(ROW.idle, IDLE_OPEN);
    this.idle(between(this.rng, this.behavior.idleMs));
    // スクロールしながら着いた: 止まった画面で立てるかを、次の描画の前に確かめる。
    if (scrolled) this.checkSoon();
  }

  private pageRect(el: Element): Rect {
    const r = el.getBoundingClientRect();
    return { left: r.left + this.win.scrollX, top: r.top + this.win.scrollY, right: r.right + this.win.scrollX, bottom: r.bottom + this.win.scrollY };
  }

  /** 要素の位置 (client = 画面の座標。固定の足場の経路で使う)。 */
  private frameRect(el: Element, client: boolean): Rect {
    if (!client) return this.pageRect(el);
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  }

  /** 要素がまだ同じ場所にあるか (経路の再生中、毎フレームに 1 要素だけ確かめる)。 */
  private sameRect(el: Element, rect: Rect, client = false): boolean {
    if (!el.isConnected) return false;
    const now = this.frameRect(el, client);
    return (
      now.right > now.left &&
      Math.abs(now.top - rect.top) <= 1 &&
      Math.abs(now.left - rect.left) <= 1 &&
      Math.abs(now.right - rect.right) <= 1 &&
      Math.abs(now.bottom - rect.bottom) <= 1
    );
  }

  /**
   * 経路 (段の並び) を再生する。時刻から段と途中の位置を求めて描く (コマは段が変わったときだけ切り替える)。
   * check が false を返したら (掴んでいる・着地する要素が消えた・動いた)、そこでやめて姿を消し、出直す。
   */
  private playSteps(steps: readonly Step[], done: () => void, check?: () => boolean, startedAt = this.now()): void {
    const starts: number[] = [];
    let total = 0;
    for (const step of steps) {
      starts.push(total);
      total += step.ms;
    }
    let shown = -1;
    const tick = (): void => {
      this.frame = null;
      if (check && !check()) {
        this.holdLost();
        return;
      }
      const elapsed = this.now() - startedAt;
      let i = steps.length - 1;
      while (i > 0 && starts[i] > elapsed) i -= 1;
      const step = steps[i];
      const t = step.ms > 0 ? (elapsed - starts[i]) / step.ms : 1;
      this.dir = step.dir;
      this.abs = stepAt(steps, i, t);
      if (i !== shown) {
        shown = i;
        this.drawPose(step.pose);
      } else {
        this.place();
      }
      if (elapsed >= total) {
        done();
        return;
      }
      this.frame = this.requestFrame(tick);
    };
    tick();
  }

  /** 経路のコマを描く。動作の画像を読み込めていなければ、v0.2 の近いコマで描く (足場・側面の動作は計画の時点で除く)。 */
  private drawPose(pose: Pose): void {
    if (pose.sheet === 'base') {
      this.render(pose.row as SpriteRow, pose.column);
      return;
    }
    if (this.sheets.has(pose.sheet)) {
      this.drawClip(pose.sheet, pose.frame);
      return;
    }
    const air = pose.sheet === 'jumpAir' || pose.sheet === 'dropAir';
    this.render(air ? ROW.walk : ROW.idle, air ? WALK_AIR : pose.sheet === 'lookDown' ? IDLE_LOOK : IDLE_OPEN);
  }

  /** 画面遷移のとき、次の画面で入りたい左右の端 (いまいる位置に近い側。いなければ意図の左右)。 */
  exitSide(): 'left' | 'right' | null {
    if (this.placed && this.view) return this.x + SPRITE.width / 2 < (this.view.left + this.view.right) / 2 ? 'left' : 'right';
    const edge = this.intent?.edge;
    return edge === 'left' || edge === 'right' ? edge : null;
  }

  /** 開発用: 登場・移動の調整値をその場で差し替える (プレビューで確率・間隔を調整する)。 */
  tune(partial: Partial<MotionParams>): MotionParams {
    this.motion = { ...this.motion, ...partial };
    return this.motion;
  }

  /**
   * 姿を消して、delay 後に安全な場所から出直す。待っている観戦の出来事も捨てる (別の場所で再生しない)。fade (スクロールで
   * 中断したとき) は、描いていた姿勢と位置のまま fadeMs で消す (その間は描き直さず、次の登場も始めない)。
   */
  private vanish(delay: number, fade = false): void {
    if (fade && this.sprite.dataset.visible === 'true') {
      this.fading = true;
      this.nextEntryAt = Math.max(this.nextEntryAt, this.now() + this.animation.fadeMs);
    }
    this.interrupt();
    this.dropPendingLive();
    // 登場の意図 (抜けた端・左右の好み) は保ったまま、端の向こうから出直す。
    this.setVisible(false, fade);
    this.placed = false;
    this.airborne = false;
    this.lift = 0;
    this.sink = 0;
    this.segment = null;
    this.after(this.animation.fadeMs + delay, () => this.tryEnter());
  }

  // ------------------------------------------------------------------ 行動

  /** いまの足場で、横方向に見えている範囲 (ピンチズーム) に収めた左端 x の範囲。見えなければ null。 */
  private walkBounds(segment: Segment): { minX: number; maxX: number } | null {
    const viewLeft = this.view?.left ?? -Infinity;
    const viewRight = this.view?.right ?? Infinity;
    const minX = Math.max(segment.minX, viewLeft - SPRITE.sideInset);
    const maxX = Math.min(segment.maxX, viewRight - SPRITE.width + SPRITE.sideInset);
    if (maxX < minX || this.x < minX - 1 || this.x > maxX + 1) return null;
    return { minX, maxX };
  }

  /** その場で跳ねる空き (頭の上 hopHeight + 2px に障害物がなく、見える範囲) があるか。 */
  private hopRoom(height = this.animation.hopHeight): boolean {
    const region: Rect = {
      left: this.x + SPRITE.sideInset,
      right: this.x + SPRITE.width - SPRITE.sideInset,
      top: this.top - SPRITE.height - height - 2,
      bottom: this.top - SPRITE.height,
    };
    if (!this.view) return false;
    return boxIsClear(region, this.bodyObstacles([region]), this.view);
  }

  /**
   * いまの足場から安全に移れる先 (横の小ジャンプ・飛び降り・側面のよじ登り)。経路の全体が見えている範囲に収まり、
   * 文字・操作部品などに重ならないものだけ。移動先は、いまの足場の端の近く (局所的)。素材のない動きは選ばない。
   */
  private safeMoves(segment: Segment): { plan: MovePlan; margin: number; penalty: number }[] {
    const view = this.view;
    if (!view) return [];
    const visible = visibleSegments(this.segments, view);
    const current = visible.find((s) => s.top === segment.top && s.left === segment.left && s.right === segment.right);
    if (!current) return [];
    const plans: MovePlan[] = [];
    // 小ジャンプ・飛び降りは、画像を読み込めていなければ v0.2 の近いコマで描く (drawPose)。側面の動きは画像が要る。
    plans.push(...hopPlans(current, visible, this.boxes, DEFAULT_TERRAIN, this.motion));
    plans.push(...dropPlans(current, visible, this.boxes, DEFAULT_TERRAIN, this.motion));
    if (this.hasClips(['sideMount', 'sideClimb', 'sideLedge', 'climb'])) {
      plans.push(...climbPlans(current, visible, this.boxes, DEFAULT_TERRAIN, this.motion, { speed: this.behavior.walkSpeed, frameMs: this.animation.walkFrameMs }, this.wide()));
    }
    return this.safePlans(plans, { docBottom: this.docBottom });
  }

  private nextAction(): void {
    if (this.destroyed || this.pauses.size > 0 || !this.placed) return;
    // 着いた段で始めた行動が終わった (次の行動を選ぶ): 来た足場へ戻ってよい。
    if (this.landing?.started) this.landing.acted = true;
    // 画面のアニメーション中は位置がずれて見えるので、最後に確かめた足場を使う。
    const segment = this.animating() ? this.segment : this.currentSegment();
    if (!segment) {
      this.vanish(between(this.rng, this.timing.enterDelayMs));
      return;
    }
    // ピンチズーム中は、横方向に見えている範囲の中だけを歩く。見えない位置にいれば休む (スクロールで再開)。
    const bounds = this.walkBounds(segment);
    if (!bounds) {
      this.pause('offscreen');
      return;
    }
    const input = {
      now: this.now(),
      lastActivityAt: this.lastActivityAt,
      history: this.history,
      x: this.x,
      minX: bounds.minX,
      maxX: bounds.maxX,
      canHop: this.available('hop') && this.hopRoom(),
      // カード裏に隠れて、同じ場所からのぞき直す (別のカードへは移らない)。
      canRelocate: this.available('hide'),
      available: this.available,
    };
    // 移動の経路の計測 (障害物の収集) は重いので、移動が選ばれうるときだけ行う。PC の固定の足場の上では、本文へ渡る
    // 機会を探すので、いつも計測する。
    const wide = this.wide();
    const jumpPossible = actionWeights({ ...input, canJump: true }, this.behavior).jump > 0;
    const allMoves = jumpPossible || (wide && segment.fixed) ? this.safeMoves(segment) : [];
    // PC: 着いた直後は、来た足場へ戻る候補を外す (その場の行動を一度挟んでから戻れる。ほかの足場へは移れる)。
    const holding = wide && this.landing !== null && !this.landing.acted;
    const moves = holding ? allMoves.filter((o) => !this.goesBack(o.plan)) : allMoves;
    // PC の固定の足場 (下部ナビ・固定操作バー) の上: 本文へ渡れる経路があれば、取り付く位置まで歩いて渡りやすくする。
    if (wide && segment.fixed && this.rng() < this.motion.fixedLeaveChance) {
      const chosen = pickPlan(this.rng, moves.filter((o) => o.plan.end && !o.plan.end.segment.fixed));
      if (chosen) {
        this.move(chosen.plan);
        return;
      }
    }
    // 安全な候補が少ない (直前に渡った組しかない) ときは、待機や別の行動を選びやすくする。PC で、最近行っていない
    // 足場への経路があれば、移動を選びやすくする (同じ段にとどまらない)。
    const score = moves.reduce((sum, o) => sum + o.penalty, 0);
    const fresh = wide && moves.some((o) => this.pairPenalty(o.plan) === 1 && this.revisit(o.plan) === 1);
    const jump = this.behavior.weights.jump * (score > 0 && score < 2 ? score / 2 : 1) * (fresh ? this.motion.wideJumpBoost : 1);
    const behavior = jump !== this.behavior.weights.jump ? { ...this.behavior, weights: { ...this.behavior.weights, jump } } : this.behavior;
    let decision = decideNext({ ...input, canJump: moves.length > 0 }, this.rng, behavior);
    // 同じ文字を長く隠し続けない: この位置に着いてからの時間を数え (文字があとから出てきても)、静かな行動は、離れる
    // 移動の時間を見込んだ上限の内側に収める。上限に届く・眠る・伏せて休むときは、文字を隠さない位置へ離れる。
    const t = this.now();
    this.notePosition();
    const still = !['walk', 'run', 'jump', 'hide'].includes(decision.action);
    if (still && this.coversText(this.x, this.top)) {
      const exit = this.textExit(bounds);
      const exitMs = exit ? exit.ms : 1_500;
      const left = this.motion.textHoldMs - (t - this.textHold!.since) - exitMs;
      const long = decision.action === 'sleep' || decision.action === 'rest';
      if (!long && left >= Math.min(decision.durationMs, 1_200)) decision = { ...decision, durationMs: Math.min(decision.durationMs, left) };
      else if (this.leaveText(exit, allMoves)) return;
    }
    if (decision.action === 'jump') {
      const chosen = pickPlan(this.rng, moves);
      if (chosen) {
        this.move(chosen.plan);
        return;
      }
    }
    this.run(decision);
  }

  /** 体 (見える部分) が文字の行にかかる位置か。集めた障害物を渡せば集め直さない。 */
  private coversText(x: number, top: number, found?: readonly Rect[]): boolean {
    const body: Rect = { left: x + SPRITE.sideInset, right: x + SPRITE.width - SPRITE.sideInset, top: top - SPRITE.height, bottom: top };
    const list = found ?? this.obstaclesIn(this.root, [body], this.win, undefined, this.containers);
    return list.some((o) => isTextRect(o) && intersects(body, o));
  }

  /** 同じ足場の中で、文字を隠さない近い位置と、そこまでの時間 (遠ければ駆け足)。なければ null。 */
  private textExit(bounds: { minX: number; maxX: number }): { x: number; ms: number; running: boolean } | null {
    const region: Rect = { left: bounds.minX, right: bounds.maxX + SPRITE.width, top: this.top - SPRITE.height, bottom: this.top };
    const found = this.obstaclesIn(this.root, [region], this.win, undefined, this.containers);
    for (let d = 6; d <= bounds.maxX - bounds.minX + 6; d += 6) {
      for (const x of [this.x - d, this.x + d]) {
        if (x < bounds.minX || x > bounds.maxX || this.coversText(x, this.top, found)) continue;
        const running = d > 30 && this.available('run');
        return { x, running, ms: (d / (running ? this.behavior.runSpeed : this.behavior.walkSpeed)) * 1000 };
      }
    }
    return null;
  }

  /**
   * 文字の上から離れる: 同じ足場の中の文字を隠さない近い位置へ歩く (遠ければ駆け足)。なければ、文字を隠さない
   * 着地点への移動。それもなければ隠れて端から出直す (同じ文字を長く隠し続けない)。
   */
  private leaveText(exit: { x: number; ms: number; running: boolean } | null, moves: readonly { plan: MovePlan; margin: number; penalty: number }[]): boolean {
    if (exit) {
      this.log('text:leave:walk');
      this.run({ action: exit.running ? 'run' : 'walk', durationMs: exit.ms, targetX: exit.x });
      return true;
    }
    const clear = moves.filter((o) => o.plan.end && !this.coversText(o.plan.end.x, o.plan.end.top));
    const chosen = pickPlan(this.rng, clear);
    if (chosen) {
      this.log('text:leave:move');
      this.move(chosen.plan, false);
      return true;
    }
    this.log('text:leave:hide');
    this.vanish(between(this.rng, this.timing.enterDelayMs));
    return true;
  }

  private recordAction(action: HarimaruAction): void {
    this.interrupt();
    this.action = action;
    this.history = [...this.history, action].slice(-HISTORY_LENGTH);
    this.log(`action:${action}`);
  }

  private run(decision: Decision): void {
    this.recordAction(decision.action);
    if (this.landing) this.landing.started = true;
    switch (decision.action) {
      case 'walk':
      case 'run': {
        const running = decision.action === 'run';
        this.walk(decision.targetX ?? this.x, running, () => {
          // 歩き終わりに、ときどきカードの縁で足を滑らせる (安全に滑れる場所だけ)。
          if (!running && this.rng() < this.behavior.slipChance && this.trySlip()) return;
          this.idle(between(this.rng, this.behavior.idleMs));
        });
        return;
      }
      case 'groom':
      case 'stretch':
        this.playClip(decision.action, () => this.idle(decision.durationMs));
        return;
      case 'sleep':
        this.sleep(decision.durationMs);
        return;
      case 'rest':
        this.rest(decision.durationMs);
        return;
      case 'look':
        this.look(decision.durationMs);
        return;
      case 'hop':
        this.hop(1, () => this.idle(between(this.rng, this.behavior.idleMs)));
        return;
      case 'hide':
        this.hideAndMove(decision.durationMs, decision.walkToEdge === true);
        return;
      default:
        this.idle(decision.durationMs);
    }
  }

  /** 立ち止まる (ときどき瞬き)。 */
  private idle(durationMs: number): void {
    this.render(ROW.idle, IDLE_OPEN);
    const blink = (): void => {
      this.after(between(this.rng, this.animation.blinkEveryMs), () => {
        this.render(ROW.idle, IDLE_BLINK);
        this.after(this.animation.blinkMs, () => {
          this.render(ROW.idle, IDLE_OPEN);
          blink();
        });
      });
    };
    blink();
    this.after(durationMs, () => this.nextAction());
  }

  /** 何もせず伏せて休む (目を開けたまま、ときどき瞬き)。 */
  private rest(durationMs: number): void {
    this.render(ROW.sleep, REST_OPEN);
    const blink = (): void => {
      this.after(between(this.rng, this.animation.blinkEveryMs), () => {
        this.render(ROW.sleep, REST_BLINK);
        this.after(this.animation.blinkMs * 2, () => {
          this.render(ROW.sleep, REST_OPEN);
          blink();
        });
      });
    };
    blink();
    this.after(durationMs, () => this.nextAction());
  }

  /** 周囲を見る (少し正面を向いたり、左右に向きを変えたり)。 */
  private look(durationMs: number): void {
    this.render(ROW.idle, IDLE_LOOK);
    const turn = (): void => {
      this.after(between(this.rng, this.animation.lookTurnMs), () => {
        if (this.rng() < 0.6) this.dir = this.dir > 0 ? -1 : 1;
        this.render(ROW.idle, this.rng() < 0.5 ? IDLE_LOOK : IDLE_OPEN);
        turn();
      });
    };
    turn();
    this.after(durationMs, () => this.nextAction());
  }

  /** 歩く・駆け足で targetX まで行き、done を呼ぶ。 */
  private walk(targetX: number, running: boolean, done: () => void): void {
    const startX = this.x;
    const distance = targetX - startX;
    if (Math.abs(distance) < 0.5) {
      done();
      return;
    }
    this.dir = distance > 0 ? 1 : -1;
    const speed = running ? this.behavior.runSpeed : this.behavior.walkSpeed;
    const frameMs = running ? this.animation.runFrameMs : this.animation.walkFrameMs;
    const durationMs = (Math.abs(distance) / speed) * 1000;
    if (running && this.sheets.has('run')) {
      // 駆け足は専用の走りコマ (v0.9) をループする。
      this.loopClip('run');
    } else {
      let column = 0;
      this.render(ROW.walk, column);
      const step = (): void => {
        this.after(frameMs, () => {
          column = (column + 1) % WALK_FRAMES;
          this.render(ROW.walk, column);
          step();
        });
      };
      step();
    }
    const startedAt = this.now();
    const tick = (): void => {
      const progress = Math.min(1, (this.now() - startedAt) / durationMs);
      const bounds = this.segment;
      this.x = startX + distance * progress;
      if (bounds) this.x = clamp(this.x, bounds.minX, bounds.maxX);
      // 歩いて浮いたタイルに乗り移るときも、足元をそのタイルの上辺に合わせる。
      this.followFeet();
      this.place();
      if (progress >= 1) {
        this.frame = null;
        this.clearActionTimers();
        done();
        return;
      }
      this.frame = this.requestFrame(tick);
    };
    this.frame = this.requestFrame(tick);
  }

  /**
   * その場で times 回跳ねて、done を呼ぶ (頭の上の空きは呼ぶ側で確かめる)。
   * keepFrame のときはコマを変えない (喜ぶ・驚くのコマを再生しながら跳ねる)。
   */
  private hop(times: number, done: () => void, keepFrame = false, height = this.animation.hopHeight): void {
    let count = 0;
    const once = (): void => {
      const startedAt = this.now();
      if (!keepFrame) this.render(ROW.idle, IDLE_OPEN);
      const tick = (): void => {
        const t = Math.min(1, (this.now() - startedAt) / this.animation.hopMs);
        this.lift = 4 * height * t * (1 - t);
        this.place();
        if (t >= 1) {
          this.lift = 0;
          this.place();
          this.frame = null;
          count += 1;
          if (count < times) once();
          else done();
          return;
        }
        this.frame = this.requestFrame(tick);
      };
      this.frame = this.requestFrame(tick);
    };
    once();
  }

  /**
   * 足場の間を移る (横の小ジャンプ・飛び降り・側面のよじ登り)。踏み切る位置まで歩き、出発位置・経路全体・着地点を
   * もう一度確かめてから再生する。再生中は着地・つかまる要素を毎フレーム確かめ、消えた・動いたら隠れて出直す。
   * ときどき準備の動き (縁を見る・踏み切りの構え) のあとで見送り、一歩戻るか伏せる。
   */
  private move(plan: MovePlan, mayReconsider = true): void {
    this.recordAction('jump');
    // 踏み切る位置まで歩く・見送って一歩戻る・伏せるのも、着いた段でのその場の行動 (移れたら、着地で記録を作り直す)。
    if (this.landing) this.landing.started = true;
    this.walk(plan.startX ?? this.x, false, () => {
      // 足場が動いている途中 (ホバーで浮く途中など) は、動いたあとの高さが分からないので移らない。
      if (this.platformsMoving()) {
        this.log('jump:skipped:moving');
        this.idle(between(this.rng, this.behavior.idleMs));
        return;
      }
      // 歩いている間に画面が変わったかもしれない: 経路をもう一度確かめる (同じ先へ。着地点の調整は変わってよい)。
      const current = this.currentSegment();
      const same = (p: MovePlan): boolean => p.kind === plan.kind && p.end?.segment.top === plan.end?.segment.top && p.end?.segment.left === plan.end?.segment.left;
      const options = current ? this.safeMoves(current).filter((o) => same(o.plan)) : [];
      const again = options.find((o) => Math.abs((o.plan.end?.x ?? 0) - (plan.end?.x ?? 0)) < 1) ?? options[0];
      if (!again) {
        this.log(`move:${plan.kind}:skipped:path`);
        this.idle(between(this.rng, this.behavior.idleMs));
        return;
      }
      const p = again.plan;
      // 出発の位置が変わった (出発のカードが広がった・縮んだ): 新しい角へ瞬間的に移らず、見送る。
      if (p.startX !== null && Math.abs(p.startX - this.x) > 1) {
        this.log(`move:${p.kind}:skipped:start`);
        this.idle(between(this.rng, this.behavior.idleMs));
        return;
      }
      if (mayReconsider && p.kind !== 'climb' && this.rng() < this.motion.reconsiderChance) {
        this.reconsider(p);
        return;
      }
      this.action = p.kind === 'hop' ? 'hopJump' : p.kind === 'drop' ? 'drop' : 'wallClimb';
      this.log(`move:${p.kind}`);
      this.airborne = true;
      // 小ジャンプ・飛び降りの最初の段 (縁を見る・構え) は、出発の位置のまま。よじ登りは最初から側面をつかむ。
      const ground = p.kind === 'climb' ? 0 : p.steps.findIndex((s) => s.tween !== 'hold');
      const startedAt = this.now();
      this.beginPath(p, startedAt + p.steps.slice(0, Math.max(0, ground)).reduce((sum, s) => sum + s.ms, 0));
      const client = this.path?.frame === 'fixed';
      const held = [p.fromBox, p.toBox, p.wallBox]
        .filter((i): i is number => i !== null && this.platformEls[i] !== undefined)
        .map((i) => [this.platformEls[i], this.frameRect(this.platformEls[i], client)] as const);
      this.playSteps(p.steps, () => this.finishMove(p), () => held.every(([el, rect]) => this.sameRect(el, rect, client)), startedAt);
    });
  }

  private finishMove(plan: MovePlan): void {
    const end = plan.end!;
    const { dx, dy } = this.pathShift();
    const scrolled = this.path?.scrolled === true;
    // 出発した足場の区間 (本文の足場はページ座標で変わらない。固定の足場は要素で見分ける)。
    const fromSegment = this.segment;
    this.path = null;
    this.airborne = false;
    this.abs = null;
    this.x = end.x + dx;
    this.top = end.top + dy;
    this.segment = shifted(end.segment, dx, dy);
    this.top = this.footTop() ?? this.top;
    this.noteLanding(plan, fromSegment);
    this.lastPair = {
      a: plan.fromBox !== null ? this.platformEls[plan.fromBox] ?? null : null,
      b: plan.toBox !== null ? this.platformEls[plan.toBox] ?? null : null,
      at: this.now(),
    };
    this.action = 'idle';
    this.render(ROW.idle, IDLE_OPEN);
    this.idle(between(this.rng, this.behavior.idleMs));
    // ときどき着地に失敗して転ぶ (横の小ジャンプだけ。素材がなければ記録だけ)。
    if (plan.kind === 'hop' && this.rng() < MISHAP_CHANCE) this.react('tumble');
    // スクロールしながら着いた: 止まった画面で立てるかを、次の描画の前に確かめる。
    if (scrolled) this.checkSoon();
  }

  /** 準備の動き (縁を見る・踏み切りの構え) のあとで移動を見送り、同じ足場の上で一歩戻るか、その場に伏せる。 */
  private reconsider(plan: MovePlan): void {
    const prep = plan.steps.slice(0, 2).map((s) => ({ ...s }));
    const last = prep[prep.length - 1];
    prep.push({ ...last, pose: { sheet: 'base', row: 0, column: 0 }, ms: 0, tween: 'hold' });
    this.action = plan.kind === 'drop' ? 'drop' : 'hopJump';
    this.playSteps(prep, () => {
      this.abs = null;
      const segment = this.segment;
      if (segment && this.rng() < 0.5) {
        this.log('move:reconsidered:back');
        // 来た方へ一歩戻る (同じ足場の立てる範囲の中で向きを変える)。
        const back = clamp(this.x - last.dir * between(this.rng, [6, 14]), segment.minX, segment.maxX);
        this.action = 'walk';
        this.walk(back, false, () => this.idle(between(this.rng, this.behavior.idleMs)));
        return;
      }
      this.log('move:reconsidered:rest');
      this.action = 'rest';
      this.rest(between(this.rng, this.behavior.restMs));
    });
  }

  /** カード上辺の線より下へ沈む (下の部分は切り取って見せない = カードの裏に隠れる)。 */
  private sinkTo(target: number, durationMs: number, done: () => void): void {
    const from = this.sink;
    const startedAt = this.now();
    const tick = (): void => {
      const t = durationMs > 0 ? Math.min(1, (this.now() - startedAt) / durationMs) : 1;
      // ゆっくり始まり、ゆっくり止まる。
      const eased = t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t);
      this.sink = from + (target - from) * eased;
      this.place();
      if (t >= 1) {
        this.frame = null;
        done();
        return;
      }
      this.frame = this.requestFrame(tick);
    };
    this.frame = this.requestFrame(tick);
  }

  /** カード裏に隠れて、別の安全な場所から顔を出す。端まで歩いてから隠れることもある (画面の外へ消えるように)。 */
  private hideAndMove(hiddenMs: number, walkToEdge: boolean): void {
    const segment = this.segment;
    const go = (): void => {
      this.render(ROW.idle, IDLE_OPEN);
      this.sinkTo(SPRITE.height + 2, this.animation.sinkMs, () => {
        this.after(hiddenMs, () => this.reappear());
      });
    };
    if (walkToEdge && segment) {
      const edge = this.x - segment.minX < segment.maxX - this.x ? segment.minX : segment.maxX;
      this.walk(edge, false, () => {
        // 端でときどき足を滑らせて、縁にしがみつく (安全に滑れないときは、そのまま隠れる)。
        if (this.rng() < MISHAP_CHANCE && this.trySlip()) return;
        go();
      });
      return;
    }
    go();
  }

  /**
   * 隠れた同じ場所から、また耳と目を出してのぞき直す (隠れている間に離れたカードへは移らない)。near があれば、同じ
   * 足場の近くの位置 (カーソル・タップの近く) へ。いまの足場がなくなっていれば、端の向こうから出直す。
   */
  private reappear(near?: number): void {
    if (this.destroyed || this.pauses.size > 0) return;
    const current = this.currentSegment();
    if (!current) {
      this.vanish(between(this.rng, this.timing.enterDelayMs));
      return;
    }
    if (near !== undefined) {
      this.x = clamp(near - SPRITE.width / 2, current.minX, current.maxX);
      this.top = this.footTop() ?? current.top;
      this.dir = this.rng() < 0.5 ? -1 : 1;
      this.place();
    }
    this.peekThenEmerge();
  }

  /** 耳と目だけを出してしばらく様子を見て、出てくる (たまにまた引っ込む)。 */
  private peekThenEmerge(): void {
    this.action = 'peek';
    this.log('action:peek');
    this.render(ROW.idle, IDLE_LOOK);
    this.sinkTo(SPRITE.height - this.animation.peekVisible, this.animation.sinkMs / 2, () => {
      this.after(between(this.rng, [800, 2_200]), () => {
        if (this.rng() < 0.6) this.dir = this.dir > 0 ? -1 : 1;
        this.render(ROW.idle, IDLE_OPEN);
        this.after(between(this.rng, [400, 1_200]), () => this.emerge());
      });
    });
  }

  /** カード裏から出てくる (沈んだ深さ → 0)。 */
  private emerge(): void {
    this.render(ROW.idle, IDLE_OPEN);
    this.sinkTo(0, this.animation.sinkMs, () => {
      this.sink = 0;
      this.action = 'idle';
      this.place();
      this.idle(between(this.rng, this.behavior.idleMs));
    });
  }

  private sleep(durationMs: number): void {
    this.wakeRolled = false;
    let column = 0;
    this.render(ROW.sleep, column);
    const curl = (): void => {
      if (column >= SLEEP_FRAMES - 1) {
        // 眠っている途中で、ときどき寝ぼけて縁から落ちそうになる (1 回の眠りに 1 回まで。安全なときだけ)。
        const latest = durationMs - 1_500;
        if (latest > 2_500 && this.available('sleepyFall') && this.rng() < this.behavior.sleepyFallChance) {
          this.after(between(this.rng, [2_500, Math.min(latest, 12_000)]), () => {
            if (!this.trySleepyFall()) this.log('sleepyFall:skipped');
          });
        }
        return;
      }
      this.after(this.animation.sleepFrameMs, () => {
        column += 1;
        this.render(ROW.sleep, column);
        curl();
      });
    };
    curl();
    this.after(durationMs, () => this.wake());
  }

  private wake(): void {
    if (this.destroyed || this.pauses.size > 0) return;
    this.clearActionTimers();
    this.action = 'sleep';
    this.log('wake');
    let column = SLEEP_FRAMES - 1;
    this.render(ROW.sleep, column);
    const uncurl = (): void => {
      this.after(this.animation.wakeFrameMs, () => {
        column -= 1;
        if (column < 0) {
          // 目覚めた直後は様子を見る (history の末尾が sleep なので、すぐには眠り直さない)。
          this.nextAction();
          return;
        }
        this.render(ROW.sleep, column);
        uncurl();
      });
    };
    uncurl();
  }

  // ------------------------------------------------------------------ 触れ合い

  /** 押し始め: 指の数と、押した要素が操作部品かを覚える。 */
  private onPointerDown(event: PointerEvent): void {
    this.activePointers.add(event.pointerId);
    // クリック・ドラッグが始まったら、カーソルにぶら下がっていても放す (操作の邪魔をしない)。
    this.releaseCursor();
    if (this.gesture) {
      this.gesture.pointers = Math.max(this.gesture.pointers, this.activePointers.size);
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    this.gesture = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      t: this.now(),
      maxMove: 0,
      pointers: this.activePointers.size,
      cancelled: false,
      secondary: event.pointerType === 'mouse' && event.button !== 0,
      onControl: !!target?.closest(CONTROL_SELECTOR),
    };
  }

  private onPointerMove(event: PointerEvent): void {
    if (this.gesture && event.pointerId === this.gesture.id) {
      this.gesture.maxMove = Math.max(this.gesture.maxMove, Math.hypot(event.clientX - this.gesture.x, event.clientY - this.gesture.y));
    }
    if (event.pointerType === 'mouse' && this.finePointer) this.trackCursor(event);
  }

  private onPointerCancel(event: PointerEvent): void {
    this.activePointers.delete(event.pointerId);
    if (this.gesture && event.pointerId === this.gesture.id) this.gesture.cancelled = true;
    if (this.activePointers.size === 0) this.gesture = null;
  }

  /** 離したとき: 短いタップ・クリックだけを採用して、触れた場所に応じて反応する。 */
  private onPointerUp(event: PointerEvent): void {
    this.activePointers.delete(event.pointerId);
    const gesture = this.gesture;
    if (!gesture || event.pointerId !== gesture.id) return;
    this.gesture = null;
    const rejected = classifyGesture(
      {
        durationMs: this.now() - gesture.t,
        maxMove: Math.max(gesture.maxMove, Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y)),
        pointers: gesture.pointers,
        cancelled: gesture.cancelled,
        secondaryButton: gesture.secondary,
        onControl: gesture.onControl,
        selectedText: !!this.win.getSelection?.()?.toString().trim(),
      },
      this.interaction,
    );
    if (rejected) {
      this.log(`tap:ignored:${rejected}`);
      return;
    }
    this.onTap({ x: event.clientX + this.win.scrollX, y: event.clientY + this.win.scrollY });
  }

  /** 採用したタップ (ページ座標)。 */
  private onTap(point: { x: number; y: number }): void {
    // 跳ねている・飛んでいる・沈んでいる間は、描かれている位置と足場の位置がずれるので反応しない。
    // 観戦リアクションの途中は、触れ合いより観戦の出来事を優先する (一度に 1 つ)。
    if (this.liveNow) return;
    if (!this.placed || this.pauses.size > 0 || this.airborne || this.sink > 0 || this.lift > 0 || this.poseX !== 0 || this.poseY !== 0) return;
    const zone = touchZone(point, { x: this.x, top: this.top, dir: this.dir }, this.interaction);
    if (zone === null) return;
    // 見えている体の外 (近く・背後、体の周りの余裕の部分) へのタップは、文字・操作部品・色の付いた要素
    // (足元のカード面など) のない余白で成立したものだけ。
    const box = spriteBox(this.x, this.top);
    const onBody = point.x >= box.left && point.x <= box.right && point.y >= box.top && point.y <= box.bottom;
    if (!onBody && !this.emptySpace(point)) {
      this.log('tap:ignored:content');
      return;
    }
    const t = this.now();
    if (zone !== 'near') this.touches = [...recentTimes(this.touches, t, this.interaction.fleeWindowMs), t];
    if (t - this.lastReactionAt < this.interaction.reactionCooldownMs) return;
    // 眠っていたら、触れると目を覚ます (反応はそのあと)。
    if (this.action === 'sleep' && zone !== 'near') {
      this.log('tap:wake');
      this.lastReactionAt = t;
      this.interrupt();
      this.wake();
      return;
    }
    const reaction = reactionFor(zone, this.touches.length, this.rng, this.interaction);
    if (!reaction) return;
    this.lastReactionAt = t;
    this.react(reaction, point.x);
  }

  /** ページ座標の点の周り (指の幅 ±6px) が、文字・操作部品・色の付いた要素のない余白か。 */
  private emptySpace(point: { x: number; y: number }): boolean {
    const region: Rect = { left: point.x - 6, right: point.x + 6, top: point.y - 6, bottom: point.y + 6 };
    return this.obstaclesIn(this.root, [region], this.win).every(
      (o) => !(o.right > region.left && o.left < region.right && o.bottom > region.top && o.top < region.bottom),
    );
  }

  /** 反応を始める。素材のない反応・安全にできない反応は見送る (記録だけ残す)。始めたら true。 */
  private react(
    reaction: Exclude<Reaction, null> | 'tumble' | 'peekNear' | 'lookUp' | 'play' | 'cursorHang',
    pointX?: number,
  ): boolean {
    // 背後から触れたときの「驚く」は、画像を読み込めていなければ振り向く反応にする。
    let chosen: string = reaction;
    if (reaction === 'surprise' && !this.available('surprise')) {
      this.log('react:surprise:pending-asset');
      chosen = 'turn';
    }
    const motion: MotionId = chosen === 'peekNear' ? 'peek' : (chosen as MotionId);
    if (!this.available(motion)) {
      this.log(`react:${chosen}:pending-asset`);
      return false;
    }
    if (chosen === 'cursorHang') return this.cursor !== null && this.tryCursorHang(this.cursor);
    if (chosen === 'tumble') return this.tumble();
    this.log(`react:${chosen}`);
    this.interrupt();
    this.lift = 0;
    const settle = (): void => {
      this.stopHop();
      this.action = 'idle';
      this.idle(between(this.rng, this.behavior.idleMs));
    };
    /** 触れた点・カーソルの方を向く。 */
    const face = (): void => {
      if (pointX !== undefined) this.dir = pointX > this.x + SPRITE.width / 2 ? 1 : -1;
    };
    switch (chosen) {
      case 'happy':
        this.action = 'happy';
        if (this.sheets.has('happy')) {
          // 喜ぶコマ (目を細めて笑う) を再生しながら、上に空きがあれば小さく 2 回跳ねる。
          if (this.hopRoom()) this.hop(2, () => undefined, true);
          this.playClip('happy', settle);
        } else if (this.hopRoom()) this.hop(2, settle);
        else settle();
        return true;
      case 'surprise': {
        this.action = 'surprise';
        // 驚いて小さく跳び上がり (上に空きがあれば)、落ち着いたら触れた方へ振り向く。
        if (this.hopRoom(4)) this.hop(1, () => undefined, true, 4);
        this.playClip('surprise', () => {
          this.stopHop();
          this.dir = this.dir > 0 ? -1 : 1;
          this.render(ROW.idle, IDLE_OPEN);
          this.after(400, settle);
        });
        return true;
      }
      case 'turn':
        this.action = 'turn';
        this.dir = this.dir > 0 ? -1 : 1;
        this.render(ROW.idle, IDLE_OPEN);
        this.after(500, settle);
        return true;
      case 'lookUp':
      case 'tilt':
      case 'play':
        // 見上げる・首をかしげる・じゃれる: カーソル (触れた点) の方を向いて、その場で 1 回。
        this.action = chosen;
        face();
        this.playClip(chosen, settle);
        return true;
      case 'flee': {
        this.action = 'flee';
        this.touches = [];
        const segment = this.segment;
        if (!segment) {
          settle();
          return true;
        }
        // 触れた側と反対の端へ駆けていき、カード裏に隠れて別の場所へ。
        const away = pointX !== undefined && pointX > this.x + SPRITE.width / 2 ? segment.minX : segment.maxX;
        this.walk(away, true, () => {
          this.render(ROW.idle, IDLE_OPEN);
          this.sinkTo(SPRITE.height + 2, this.animation.sinkMs / 2, () => this.after(between(this.rng, this.behavior.hiddenMs), () => this.reappear()));
        });
        return true;
      }
      case 'approach': {
        this.action = 'approach';
        const segment = this.segment;
        if (!segment || pointX === undefined) {
          settle();
          return true;
        }
        // 少し手前で止まって、そちらを向く。
        const center = this.x + SPRITE.width / 2;
        const stop = pointX > center ? pointX - SPRITE.width - 6 : pointX + 6;
        const target = clamp(stop, segment.minX, segment.maxX);
        this.walk(target, false, () => {
          this.dir = pointX > this.x + SPRITE.width / 2 ? 1 : -1;
          this.render(ROW.idle, IDLE_LOOK);
          this.after(between(this.rng, this.behavior.idleMs), () => this.nextAction());
        });
        return true;
      }
      case 'peekNear':
        this.action = 'peek';
        this.render(ROW.idle, IDLE_OPEN);
        this.sinkTo(SPRITE.height + 2, this.animation.sinkMs, () => this.after(600, () => this.reappear(pointX)));
        return true;
      default:
        settle();
        return true;
    }
  }

  /** 並行して跳ねている途中なら、足元へ戻して止める。 */
  private stopHop(): void {
    if (this.lift === 0) return;
    this.cancelFrame();
    this.lift = 0;
    this.place();
  }

  // ------------------------------------------------------------------ 観戦リアクション (PR3)

  /**
   * n01 観戦の出来事に反応する (判定は liveReactions.ts。ここは演出だけ)。始めたら true。
   * - 休止中 (タブ非表示・モーダル・入力中・画面外など)・登場前は捨てる (あとでまとめて再生しない)。
   * - 一度に 1 つだけ。再生中の反応より優先度の高い出来事だけが割り込む (同じか低いものは捨てる)。
   * - 通常の得点 (優先度 5) は、前の得点の反応から scoreCooldownMs の間は捨てる。重要な出来事 (勝敗・180・逆転・
   *   Leg やゲームの結果) には効かない。
   * - 足場の外 (ジャンプ・しがみつき・ぶら下がり)・カード裏・跳ねている途中では、重要な出来事だけ少し待つ
   *   (pendingMs まで。途中で休止したら捨てる)。
   * - 体とエフェクトは文字・ボタンなどほかの UI に重なってよい。見えている範囲に収まらない (固定ヘッダー・下部ナビ・
   *   画面の端で切れる) ときは、振り向く・近くへ歩いて収める。収まらなければ・画像を読み込めていなければ演出しない。
   */
  reactLive(kind: LiveReaction): boolean {
    if (this.destroyed) return false;
    const priority = LIVE_PRIORITY[kind];
    // 周りの要素が動いている間 (shift) だけの休止は一時的: 重要な出来事は待つ。ほかの休止 (タブ非表示・モーダル・
    // 入力中・画面外) では捨てる。
    const onlyShift = this.pauses.size === 1 && this.pauses.has('shift');
    if (this.placed && onlyShift && priority <= IMPORTANT_PRIORITY) {
      this.waitLive(kind);
      return false;
    }
    if (!this.placed || this.pauses.size > 0) {
      this.log(`live:${kind}:dropped:paused`);
      return false;
    }
    if (this.liveNow) {
      if (priority >= this.liveNow.priority) {
        this.log(`live:${kind}:dropped:busy`);
        return false;
      }
    } else if (priority > IMPORTANT_PRIORITY && this.now() - this.lastScoreAt < this.liveParams.scoreCooldownMs) {
      this.log(`live:${kind}:dropped:cooldown`);
      return false;
    }
    // 体が足場の外・カード裏・宙・ずれた姿勢の途中 (再生中のリアクションの姿勢を除く)、スクロールの途中では、すぐには始めない。
    const unsettled =
      this.airborne || this.sink > 0 || this.lift > 0 || this.scrollTimer !== null || (!this.liveNow && (this.poseX !== 0 || this.poseY !== 0));
    if (unsettled) {
      if (priority <= IMPORTANT_PRIORITY) this.waitLive(kind);
      else this.log(`live:${kind}:dropped:busy`);
      return false;
    }
    return this.playLive(kind);
  }

  /**
   * 観戦の対象が変わった・観戦画面を離れた: 待っている出来事を捨て、演出中のリアクションを (エフェクトを残さずに)
   * やめて待機に戻る。演出していなければ何もしない。
   */
  cancelLive(): void {
    if (this.destroyed) return;
    this.dropPendingLive();
    if (this.liveNow && this.placed) {
      this.log('live:cancelled');
      this.endLive();
    }
  }

  private waitLive(kind: LiveReaction): void {
    const held = this.pendingLive;
    if (held && LIVE_PRIORITY[held.kind] <= LIVE_PRIORITY[kind]) return;
    this.pendingLive = { kind, until: this.now() + this.liveParams.pendingMs };
    this.log(`live:${kind}:waiting`);
    if (this.pendingTimer !== null) return;
    const check = (): void => {
      this.pendingTimer = null;
      const pending = this.pendingLive;
      if (!pending || this.destroyed) return;
      if (this.now() > pending.until) {
        this.log(`live:${pending.kind}:dropped:expired`);
        this.pendingLive = null;
        return;
      }
      const ready =
        this.placed && this.pauses.size === 0 && !this.airborne && this.sink === 0 && this.lift === 0 && this.scrollTimer === null && this.poseX === 0 && this.poseY === 0;
      if (ready) {
        this.pendingLive = null;
        this.reactLive(pending.kind);
        return;
      }
      this.pendingTimer = this.win.setTimeout(check, this.liveParams.pendingCheckMs);
    };
    this.pendingTimer = this.win.setTimeout(check, this.liveParams.pendingCheckMs);
  }

  private dropPendingLive(): void {
    this.pendingLive = null;
    if (this.pendingTimer !== null) this.win.clearTimeout(this.pendingTimer);
    this.pendingTimer = null;
  }

  /** 出来事 → 演出。PR3 の素材のある 6 種は本体とエフェクト、逆転・Leg やゲームの結果は PR2 の動作を組み合わせる。 */
  private playLive(kind: LiveReaction): boolean {
    const priority = LIVE_PRIORITY[kind];
    switch (kind) {
      case 'victory':
      case 'frustrated':
      case 'surprise180':
      case 'cheer':
      case 'panic':
      case 'anxious':
        return this.playReaction(kind, kind, priority);
      case 'comeback':
      case 'gameWin':
      case 'legWin': {
        // 喜ぶコマ (読み込めていなければ待機コマ) で、上に空きがあれば跳ねる。Leg は控えめに跳ねない。
        // 逆転は 2 回跳ねたあと、もう一度跳ねる。
        const hops = kind === 'legWin' ? 0 : 2;
        const room = hops > 0 && this.hopRoom();
        this.startLive(kind, priority, null);
        const settle = (): void => {
          this.stopHop();
          if (kind === 'comeback' && room) {
            this.render(ROW.idle, IDLE_OPEN);
            this.hop(1, () => this.endLive());
            return;
          }
          this.endLive();
        };
        if (this.sheets.has('happy')) {
          if (room) this.hop(hops, () => undefined, true);
          this.playClip('happy', settle);
        } else if (room) this.hop(hops, settle);
        else {
          this.render(ROW.idle, IDLE_LOOK);
          this.after(600, settle);
        }
        return true;
      }
      case 'gameLoss':
        // 個別のゲームを落としたとき: 大きな敗北の演出はせず、首をかしげるだけ (画像がなければ何もしない)。
        if (!this.sheets.has('tilt') && !this.available('tilt')) {
          this.log('live:gameLoss:skipped:asset');
          return false;
        }
        this.startLive(kind, priority, null);
        this.playClip('tilt', () => this.endLive());
        return true;
      default:
        return false;
    }
  }

  private startLive(kind: LiveReaction, priority: number, id: ReactionId | null): void {
    this.interrupt();
    this.lift = 0;
    this.action = `live:${kind}`;
    this.liveNow = { kind, priority, id };
    this.log(`live:${kind}`);
  }

  /** リアクションの画像 (本体・エフェクト) を 1 回再生する。安全な余白・画像がなければ演出しない。 */
  private playReaction(kind: LiveReaction, id: ReactionId, priority: number): boolean {
    if (!this.sheets.has(`rx:${id}`) || !this.effectSheets.has(id)) {
      this.log(`live:${kind}:skipped:asset`);
      return false;
    }
    if (!this.reactionRoom(id, this.dir)) {
      // 向きを変えれば収まる: 振り向いてから演出する (180 のボードは右向きでも反転しない)。
      if (this.reactionRoom(id, this.dir > 0 ? -1 : 1)) {
        this.dir = this.dir > 0 ? -1 : 1;
      } else {
        // 重要な出来事は、同じ足場の近くで体とエフェクトが収まる位置へ歩いてから演出する (待てる時間の中で 1 回だけ)。
        const spot = priority <= IMPORTANT_PRIORITY && !this.seekingRoom ? this.roomSpot(id) : null;
        if (!spot) {
          this.log(`live:${kind}:skipped:room`);
          return false;
        }
        this.log(`live:${kind}:seeking`);
        const until = this.now() + this.liveParams.pendingMs;
        this.interrupt();
        this.seekingRoom = true;
        this.action = 'walk';
        this.walk(spot.x, false, () => {
          this.seekingRoom = false;
          if (this.now() > until) {
            this.log(`live:${kind}:dropped:expired`);
            this.nextAction();
            return;
          }
          this.dir = spot.dir;
          this.place();
          if (!this.reactLive(kind)) this.nextAction();
        });
        return false;
      }
    }
    this.seekingRoom = false;
    this.startLive(kind, priority, id);
    const spec = REACTIONS[id];
    let frame = 0;
    const next = (): void => {
      this.after(spec.durationsMs[frame], () => {
        frame += 1;
        if (frame >= spec.frameCount) {
          this.endLive();
          return;
        }
        this.drawReaction(id, frame);
        next();
      });
    };
    this.drawReaction(id, 0);
    next();
    return true;
  }

  /**
   * スクロール・リサイズ・見えている範囲 (visualViewport) が変わったら、出しているエフェクトをすぐにやめる。
   * 動いている間は、文字・操作部品に重ならないことを確かめられないため (止まったあとに出し直しはしない)。
   */
  private stopLiveOnViewChange(): void {
    if (!this.liveNow?.id) return;
    this.log('live:stopped:view');
    this.endLive();
  }

  /** リアクションを終えて (途中で終えても) 待機に戻る。エフェクトの残像を残さない。 */
  private endLive(): void {
    const ending = this.liveNow;
    this.clearActionTimers();
    this.stopHop();
    this.hideEffect();
    this.poseX = 0;
    this.poseY = 0;
    this.liveNow = null;
    if (ending && ending.priority > IMPORTANT_PRIORITY) this.lastScoreAt = this.now();
    this.action = 'idle';
    this.render(ROW.idle, IDLE_OPEN);
    this.idle(between(this.rng, this.behavior.idleMs));
  }

  /**
   * リアクションを出す余白: 全コマの本体 (移動を含む) とエフェクトの描かれる範囲を包む矩形が、見えている範囲に
   * 収まり、文字・操作部品・色の付いた要素に重ならないか。範囲の下端は足場の上辺 (エフェクトは足元より下に出ない)。
   */
  /** いまの足場の上で、体とエフェクトが収まる近い位置と向き (左右 roomSearchPx 以内、近い順)。なければ null。 */
  private roomSpot(id: ReactionId): { x: number; dir: -1 | 1 } | null {
    const segment = this.currentSegment();
    if (!segment) return null;
    const bounds = this.walkBounds(segment);
    if (!bounds) return null;
    const range = this.liveParams.roomSearchPx;
    const xs: number[] = [];
    for (let d = 6; d <= range; d += 6) xs.push(this.x - d, this.x + d);
    for (const x of xs) {
      if (x < bounds.minX || x > bounds.maxX) continue;
      for (const dir of [this.dir, this.dir > 0 ? -1 : 1] as const) if (this.reactionRoom(id, dir, x, this.top)) return { x, dir };
    }
    return null;
  }

  private reactionRoom(id: ReactionId, dir: -1 | 1, atX = this.x, atTop = this.top): boolean {
    const view = this.view;
    if (!view || !this.placed) return false;
    const spec = REACTIONS[id];
    const top = atTop - SPRITE.height;
    // 本体: 枠いっぱい (1x の縮小のにじみ・画素への丸めを含めて左右 1px の余裕) を、移動量ごとに包む。
    let left = Infinity;
    let right = -Infinity;
    let upper = Infinity;
    for (const [ox, oy] of spec.bodyOffsets) {
      const dx = dir < 0 ? ox : -ox;
      left = Math.min(left, atX + dx - 1);
      right = Math.max(right, atX + dx + SPRITE.width + 1);
      upper = Math.min(upper, top + oy - 1);
    }
    // エフェクト: 右向きでは本体の中心 (x = 15) で左右反転する。文字のあるものは反転せずにずらす。
    const box = spec.effectBox;
    const shift = spec.textShift !== undefined && dir > 0 ? spec.textShift : 0;
    const mirror = dir > 0 && spec.textShift === undefined;
    const effectLeft = (mirror ? SPRITE.width - box.right : box.left) + shift;
    const effectRight = (mirror ? SPRITE.width - box.left : box.right) + shift;
    left = Math.min(left, atX + effectLeft - 1);
    right = Math.max(right, atX + effectRight + 1);
    upper = Math.min(upper, top + box.top - 1);
    // 体とエフェクトは、文字・ボタンなどほかの UI に重なってよい。画面の見えている範囲 (固定ヘッダー・下部ナビの内側、
    // 左右の端) に収まって、ボード・エフェクトが切れずに全部見えることだけを確かめる。
    if (!boxIsClear({ left, right, top: upper, bottom: atTop - 0.5 }, [], view)) return false;
    // 足元より下に出るエフェクト (敗北の砂ぼこり) も、見えている範囲に収まること。
    if (box.bottom > SPRITE.height && atTop + (box.bottom - SPRITE.height) + 1 > view.bottom) return false;
    return true;
  }

  // ------------------------------------------------------------------ 縁・転ぶ・寝ぼける (v0.9)

  /**
   * カードの縁の下 (カードの内側) に体を出しても安全か。
   * - 表示枠の左端 x が、どのコマでもいまの足場の立てる範囲 (と、見えている範囲) に収まる。
   * - 体を出す範囲 (縁の線から depth + 余白の深さ) が、足元のカード 1 枚の上辺の直線部分 (角丸を除く) の中にあり、
   *   カードの中の文字・スコア・操作部品・色の付いた要素に重ならず、見えている範囲に収まる。
   * - 足元のカードそのものが操作部品 (ボタン・リンク) ではない。
   */
  private edgeClear(lefts: readonly number[], depth: number): Element | null {
    const segment = this.segment;
    const view = this.view;
    if (!segment || !view) return null;
    const bounds = this.walkBounds(segment);
    if (!bounds || lefts.some((left) => left < bounds.minX - 0.5 || left > bounds.maxX + 0.5)) return null;
    const box: Rect = {
      left: Math.min(...lefts) + SPRITE.sideInset,
      right: Math.max(...lefts) + SPRITE.width - SPRITE.sideInset,
      top: this.top,
      bottom: this.top + depth + EDGE_CLEARANCE,
    };
    return this.cardBelowClear(box);
  }

  /**
   * 足場の上辺より下 (カードの面) の範囲 box が、足元のカード 1 枚の上辺の直線部分 (角丸を除く) の中にあり、
   * カードの中の文字・スコア・操作部品・色の付いた要素に重ならず、見えている範囲に収まるか。そのカード (なければ null)。
   * 足場そのものが操作部品 (ボタンのタイルなど) なら null。
   */
  private cardBelowClear(box: Rect, footTop = this.top): Element | null {
    const view = this.view;
    if (!view || box.bottom > view.bottom) return null;
    const sx = this.win.scrollX;
    const sy = this.win.scrollY;
    const card = this.platformEls.find((el) => {
      const rect = el.getBoundingClientRect();
      if (Math.abs(rect.top + sy - footTop) > 1) return false;
      const inset = Math.max(DEFAULT_TERRAIN.cornerInset, topCornerRadius(el, this.win));
      return rect.left + sx + inset <= box.left && box.right <= rect.right + sx - inset && rect.bottom + sy >= box.bottom + 1;
    });
    // 足場そのものが操作部品 (ボタンのタイル・リンクのカードなど) なら、その面に体を重ねない。
    if (!card || card.closest(CONTROL_SELECTOR)) return null;
    return this.obstaclesIn(this.root, [box], this.win, card, this.containers).every((o) => !intersects(box, o)) ? card : null;
  }

  /**
   * 掴んでいるカードが、掴んだときと同じ場所にまだあるか (コマごとに確かめる)。DOM の構造が変わらない消え方
   * (スタイルだけで隠れる・動く) でも、カードの上辺がずれたら false。
   */
  private holdIntact(card: Element, top: number, left: number): boolean {
    if (!card.isConnected) return false;
    const rect = card.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    return Math.abs(rect.top + this.win.scrollY - top) <= 1 && Math.abs(rect.left + this.win.scrollX - left) <= 1;
  }

  /** 縁の下に体を出している間、毎フレーム (描画の前に) 掴んでいるカードを確かめる。 */
  private watchHold(card: Element, top: number, left: number): void {
    const step = (): void => {
      this.frame = null;
      if (!this.holdIntact(card, top, left)) {
        this.holdLost();
        return;
      }
      this.frame = this.requestFrame(step);
    };
    this.frame = this.requestFrame(step);
  }

  /** 縁の下に体を出す動作の途中で、掴んでいる足場が消えた・動いた: 即座に隠れて安全な場所から出直す。 */
  private holdLost(): false {
    this.log('hold:lost');
    // スクロールで足場がずれた (通知の前でも): 描いていた姿のままフェードで消す。
    const scrolled = this.lastScroll !== null || this.win.scrollX !== this.seenScroll.x || this.win.scrollY !== this.seenScroll.y;
    this.vanish(between(this.rng, this.timing.enterDelayMs), scrolled);
    return false;
  }

  /** 基準点を使う動作のコマの描く位置 (立っている位置 this.x / this.top からのずれ)。grip = 縁の線の上の掴む点の x。 */
  private poseAt(id: ClipId, frame: number, gripX: number, gripY = this.top): { dx: number; dy: number } {
    const o = clipOffset(id, frame, this.dir);
    return { dx: gripX + o.dx - this.x, dy: gripY + o.dy - (this.top - SPRITE.height) };
  }

  /**
   * 縁で足を滑らせ (slip)、前足で縁にしがみついて後ろ足をバタバタさせ (hang)、よじ登って (climb) 立つ。
   * 掴む点 (縁の線の上) をコマごとの基準点に合わせて描くので、コマが変わっても前足の位置は跳ねない。
   * 最初のコマ (待機コマ 1) はいまの立ち姿と同じ位置、最後のコマ (待機コマ 1) は掴む点の上に立つ位置。
   * 安全に滑れない場所 (カードの角丸・下に文字や操作部品・見えない範囲) では何もしないで false。
   */
  private trySlip(): boolean {
    if (!this.available('slip') || !this.available('hang') || !this.available('climb')) return false;
    if (this.airborne || this.platformsMoving()) return false;
    // 掴む点: 最初のコマがいまの立ち姿にぴったり重なる位置。
    const gripX = this.x - clipOffset('slip', 0, this.dir).dx;
    const frames: [ClipId, number][] = [];
    for (const id of ['slip', 'hang', 'climb'] as const) for (let k = 0; k < CLIPS[id].frameCount; k += 1) frames.push([id, k]);
    const poses = frames.map(([id, k]) => this.poseAt(id, k, gripX));
    const depth = Math.max(...poses.map((p) => p.dy));
    const card = this.edgeClear(poses.map((p) => this.x + p.dx), depth);
    if (!card) return false;
    const held = card.getBoundingClientRect();
    const holdTop = held.top + this.win.scrollY;
    const holdLeft = held.left + this.win.scrollX;
    this.interrupt();
    this.action = 'slip';
    this.log('action:slip');
    this.airborne = true;
    this.watchHold(card, holdTop, holdLeft);
    const pose = (id: ClipId) => (frame: number): boolean => {
      if (!this.holdIntact(card, holdTop, holdLeft)) return this.holdLost();
      const p = this.poseAt(id, frame, gripX);
      this.poseX = p.dx;
      this.poseY = p.dy;
      return true;
    };
    this.playClip('slip', () => {
      this.action = 'hang';
      this.log('action:hang');
      this.loopClip('hang', pose('hang'));
      this.after(between(this.rng, this.animation.hangMs), () => {
        this.clearActionTimers();
        this.action = 'climb';
        this.log('action:climb');
        this.playClip('climb', () => {
          // 最後のコマ (待機コマ 1) の位置に立つ。
          const last = this.poseAt('climb', CLIPS.climb.frameCount - 1, gripX);
          this.cancelFrame();
          this.x += last.dx;
          this.poseX = 0;
          this.poseY = 0;
          this.airborne = false;
          this.action = 'idle';
          this.render(ROW.idle, IDLE_OPEN);
          this.idle(between(this.rng, this.behavior.idleMs));
        }, pose('climb'));
      });
    }, pose('slip'));
    return true;
  }

  /** 転んで起き上がる (着地の失敗・速いスクロールのあと)。前へ転がるぶんの足場がなければ見送る。 */
  private tumble(): boolean {
    const segment = this.segment;
    const bounds = segment ? this.walkBounds(segment) : null;
    if (!bounds || this.airborne) return false;
    const base = clipOffset('tumble', 0, this.dir).dx;
    const offsets = Array.from({ length: CLIPS.tumble.frameCount }, (_, k) => clipOffset('tumble', k, this.dir).dx - base);
    if (offsets.some((dx) => this.x + dx < bounds.minX || this.x + dx > bounds.maxX)) {
      this.log('tumble:skipped:room');
      return false;
    }
    this.interrupt();
    this.action = 'tumble';
    this.log('react:tumble');
    this.playClip('tumble', () => {
      this.x += offsets[offsets.length - 1];
      this.poseX = 0;
      this.action = 'idle';
      this.render(ROW.idle, IDLE_OPEN);
      this.idle(between(this.rng, this.behavior.idleMs));
    }, (frame) => {
      this.poseX = offsets[frame];
    });
    return true;
  }

  /** 眠ったまま縁でぐらっと傾き、はっと目を開けて踏みとどまる。そのあと伏せて目覚める。 */
  private trySleepyFall(): boolean {
    if (!this.available('sleepyFall') || this.airborne) return false;
    const gripX = this.x - clipOffset('sleepyFall', 0, this.dir).dx;
    const poses = Array.from({ length: CLIPS.sleepyFall.frameCount }, (_, k) => this.poseAt('sleepyFall', k, gripX));
    const depth = Math.max(...poses.map((p) => p.dy));
    const card = this.edgeClear(poses.map((p) => this.x + p.dx), depth);
    if (!card) return false;
    const held = card.getBoundingClientRect();
    const holdTop = held.top + this.win.scrollY;
    const holdLeft = held.left + this.win.scrollX;
    this.interrupt();
    this.action = 'sleepyFall';
    this.log('action:sleepyFall');
    this.watchHold(card, holdTop, holdLeft);
    this.playClip('sleepyFall', () => {
      this.cancelFrame();
      this.poseX = 0;
      this.poseY = 0;
      // 目を開けて伏せた姿 (休むコマ) で少し様子を見てから起きる。
      this.action = 'sleep';
      this.render(ROW.sleep, REST_OPEN);
      this.after(700, () => {
        this.log('wake');
        this.nextAction();
      });
    }, (frame) => {
      if (!this.holdIntact(card, holdTop, holdLeft)) return this.holdLost();
      const p = poses[frame];
      this.poseX = p.dx;
      this.poseY = p.dy;
      return true;
    });
    return true;
  }

  // ------------------------------------------------------------------ カーソルにぶら下がる (v0.9, PC)

  /**
   * カーソルの先端に跳びついてぶら下がれるか (位置と安全)。ぶら下がりのコマは左右反転して、体を先端の左に出す。
   * 先端が頭の少し上にあり、跳びつく経路とぶら下がる姿の全体が文字・操作部品に重ならず、見えている範囲に収まること。
   */
  private cursorHangPlan(cursor: CursorState): { dx: number; dy: number }[] | null {
    if (!this.placed || this.airborne || !this.view || this.sink > 0 || this.lift > 0) return null;
    // 押している・ドラッグ中・操作部品の上・文字の選択中は跳びつかない。
    if (cursor.onControl || cursor.buttons !== 0 || this.activePointers.size > 0) return null;
    if (this.win.getSelection?.()?.toString().trim()) return null;
    const flipped = 1 as const;
    const poses = Array.from({ length: CLIPS.cursorHang.frameCount }, (_, k) => {
      const o = clipOffset('cursorHang', k, flipped);
      return { dx: cursor.x + o.dx - this.x, dy: cursor.y + o.dy - (this.top - SPRITE.height) };
    });
    const lefts = poses.map((p) => this.x + p.dx);
    const tops = poses.map((p) => this.top - SPRITE.height + p.dy);
    const hangBox: Rect = {
      left: Math.min(...lefts) + SPRITE.sideInset,
      right: Math.max(...lefts) + SPRITE.width - SPRITE.sideInset,
      top: Math.min(...tops),
      bottom: Math.max(...tops) + SPRITE.height,
    };
    // 足元の段より上で、跳びつける高さ (2〜28px 上) と横のずれ (24px 以内)。
    const rise = this.top - hangBox.bottom;
    if (rise < 2 || rise > 28 || Math.abs(lefts[0] - this.x) > 24) return null;
    const stand = spriteBox(this.x, this.top);
    const path: Rect = {
      left: Math.min(stand.left, hangBox.left),
      right: Math.max(stand.right, hangBox.right),
      top: hangBox.top,
      bottom: this.top,
    };
    // 経路の下端は足場の上辺 (足場そのものとは重ならない)。
    const obstacles = this.bodyObstacles([path]);
    if (!boxIsClear({ ...path, bottom: this.top - 0.5 }, obstacles, this.view)) return null;
    return poses;
  }

  private tryCursorHang(cursor: CursorState): boolean {
    if (!this.available('cursorHang')) return false;
    const poses = this.cursorHangPlan(cursor);
    if (!poses) return false;
    this.interrupt();
    this.action = 'cursorHang';
    this.log('react:cursorHang');
    this.airborne = true;
    this.grip = { x: cursor.x, y: cursor.y };
    this.dir = 1;
    // 跳びつく (空中のコマで、立ち姿の位置からぶら下がる位置へ)。
    this.render(ROW.walk, WALK_AIR);
    this.tween(poses[0], this.animation.cursorLeapMs, () => {
      this.loopClip('cursorHang', (frame) => {
        this.poseX = poses[frame].dx;
        this.poseY = poses[frame].dy;
      });
      this.after(between(this.rng, this.animation.cursorHangMs), () => this.releaseCursor());
    });
    return true;
  }

  /** カーソルを放して、立っていた位置へ降りる (同じ経路を戻る)。ぶら下がっていなければ何もしない。 */
  private releaseCursor(): void {
    if (this.action !== 'cursorHang' || !this.airborne) return;
    this.clearActionTimers();
    this.cancelFrame();
    this.grip = null;
    this.action = 'idle';
    this.log('cursorHang:release');
    this.render(ROW.walk, WALK_AIR);
    this.tween({ dx: 0, dy: 0 }, this.animation.cursorLeapMs, () => {
      this.airborne = false;
      this.render(ROW.idle, IDLE_OPEN);
      this.idle(between(this.rng, this.behavior.idleMs));
    });
  }

  /** 描く位置のずれを、いまの値から to へなめらかに動かす。 */
  private tween(to: { dx: number; dy: number }, durationMs: number, done: () => void): void {
    const fromX = this.poseX;
    const fromY = this.poseY;
    const startedAt = this.now();
    const tick = (): void => {
      const t = durationMs > 0 ? Math.min(1, (this.now() - startedAt) / durationMs) : 1;
      const eased = t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t);
      this.poseX = fromX + (to.dx - fromX) * eased;
      this.poseY = fromY + (to.dy - fromY) * eased;
      this.place();
      if (t >= 1) {
        this.frame = null;
        done();
        return;
      }
      this.frame = this.requestFrame(tick);
    };
    this.frame = this.requestFrame(tick);
  }

  /** PC のカーソル: 位置と速さを覚え、近くにいる間だけ低い頻度で反応を考える。 */
  private trackCursor(event: PointerEvent): void {
    const t = this.now();
    const x = event.clientX + this.win.scrollX;
    const y = event.clientY + this.win.scrollY;
    const previous = this.cursor;
    let speed = 0;
    if (previous && t > previous.t) speed = (Math.hypot(x - previous.x, y - previous.y) / (t - previous.t)) * 1000;
    const moved = !previous || Math.hypot(x - previous.x, y - previous.y) > 2;
    const target = event.target instanceof Element ? event.target : null;
    this.cursor = {
      x,
      y,
      t,
      stillSince: moved ? t : previous.stillSince,
      // なめらかにした速さ (ぶれを抑える)。
      speed: previous ? previous.speed * 0.6 + speed * 0.4 : speed,
      onControl: !!target?.closest(CONTROL_SELECTOR),
      buttons: event.buttons ?? 0,
    };
    // ぶら下がっている間にカーソルが動いた (急に動いた・操作部品へ向かった・ドラッグを始めた): 放して降りる。
    if (this.grip && (Math.hypot(x - this.grip.x, y - this.grip.y) > this.interaction.cursorReleaseMove || this.cursor.buttons !== 0)) {
      this.releaseCursor();
    }
    if (this.cursorTimer === null && this.placed && this.pauses.size === 0) {
      this.cursorTimer = this.win.setTimeout(() => this.considerCursor(), this.interaction.cursorCheckMs);
    }
  }

  private considerCursor(): void {
    this.cursorTimer = null;
    const cursor = this.cursor;
    if (!cursor || this.destroyed || !this.placed || this.pauses.size > 0 || this.airborne || this.sink > 0 || this.poseX !== 0 || this.poseY !== 0) return;
    const t = this.now();
    // カーソルが 10 秒動かなければ見張りをやめる (次に動いたら再開)。
    const stillMs = t - cursor.stillSince;
    if (stillMs > 10_000) return;
    const centerX = this.x + SPRITE.width / 2;
    const centerY = this.top - SPRITE.height / 2;
    const distance = Math.hypot(cursor.x - centerX, cursor.y - centerY);
    // 静かな行動の間だけ、気まぐれに反応する (歩いている途中や反応の直後は見送る)。
    const calm = this.action === 'idle' || this.action === 'look' || this.action === 'rest';
    if (calm && t - this.lastReactionAt >= this.interaction.reactionCooldownMs * 3) {
      const near = distance <= 48 && stillMs >= this.interaction.cursorStillMs;
      const reaction = cursorReaction(
        {
          distance,
          stillMs,
          speed: cursor.speed,
          above: cursor.y < this.top - SPRITE.height,
          // 跳びつけるか (経路の障害物の計測) は、すぐ近くで止まっているときだけ確かめる。
          canHang: near && this.available('cursorHang') && this.cursorHangPlan(cursor) !== null,
          available: (id) => (id === 'peekNear' ? this.available('peek') && this.available('hide') : this.available(id)),
        },
        this.rng,
        this.interaction,
      );
      // 足場の段から縦に離れたカーソルには近づかない (横に寄るだけ)。
      if (reaction && this.react(reaction, cursor.x)) {
        this.lastReactionAt = t;
        return;
      }
    }
    this.cursorTimer = this.win.setTimeout(() => this.considerCursor(), this.interaction.cursorCheckMs);
  }

  private stopCursorWatch(): void {
    if (this.cursorTimer !== null) this.win.clearTimeout(this.cursorTimer);
    this.cursorTimer = null;
  }

  // ------------------------------------------------------------------ 描画

  private render(row: SpriteRow, column: number): void {
    this.useSheet('base');
    this.sprite.style.backgroundPosition = framePosition(row, column);
    this.sprite.dataset.action = this.action ?? 'idle';
    this.sprite.dataset.frame = `base:${row}:${column}`;
    this.place();
  }

  /** v0.9 の動作のコマを描く。 */
  private drawClip(id: ClipId, frame: number): void {
    this.useSheet(id);
    this.sprite.style.backgroundPosition = clipFramePosition(frame);
    this.sprite.dataset.action = this.action ?? 'idle';
    this.sprite.dataset.frame = `${id}:${frame}`;
    this.place();
  }

  /** 描く画像を切り替える (読み込み済みの画像だけを使うので、切り替えでちらつかない)。 */
  private useSheet(key: SheetKey): void {
    if (this.sheetKey === key) return;
    this.sheetKey = key;
    const url = this.sheets.get(key);
    if (url) this.sprite.style.backgroundImage = `url("${url}")`;
    this.sprite.style.backgroundSize =
      key === 'base'
        ? BACKGROUND_SIZE
        : key.startsWith('rx:')
          ? `${REACTIONS[key.slice(3) as ReactionId].frameCount * SPRITE.width}px ${SPRITE.height}px`
          : clipBackgroundSize(key as ClipId);
  }

  /**
   * 動作のコマを 1 回再生して done を呼ぶ。pose は各コマを描く前に呼ぶ (描く位置のずれを決める)。
   * pose が false を返したら (足場が消えたなど)、そこで再生をやめる (呼ぶ側が姿を消している)。
   */
  private playClip(id: ClipId, done: () => void, pose?: (frame: number) => boolean | void): void {
    const spec = CLIPS[id];
    let frame = 0;
    const show = (): boolean => {
      if (pose?.(frame) === false) return false;
      this.drawClip(id, frame);
      return true;
    };
    const next = (): void => {
      this.after(spec.durationsMs[frame], () => {
        frame += 1;
        if (frame >= spec.frameCount) {
          done();
          return;
        }
        if (show()) next();
      });
    };
    if (show()) next();
  }

  /** 動作のコマを止められるまでループする (しがみつき・ぶら下がり・駆け足)。pose の扱いは playClip と同じ。 */
  private loopClip(id: ClipId, pose?: (frame: number) => boolean | void): void {
    const spec = CLIPS[id];
    let frame = 0;
    const show = (): boolean => {
      if (pose?.(frame) === false) return false;
      this.drawClip(id, frame);
      return true;
    };
    const next = (): void => {
      this.after(spec.durationsMs[frame], () => {
        frame = (frame + 1) % spec.frameCount;
        if (show()) next();
      });
    };
    if (show()) next();
  }

  /** 描いている位置が変わったら、その位置に着いた時刻を記録する (同じ文字を隠し続けた時間を数える)。 */
  private notePosition(): void {
    const key = `${Math.round(this.x)}:${this.top}`;
    if (!this.textHold || this.textHold.key !== key) this.textHold = { key, since: this.now() };
  }

  private place(): void {
    // フェードで消している間は、描いていた姿勢と位置のまま (別の場所に描き直さない)。
    if (this.fading) return;
    const dpr = this.win.devicePixelRatio || 1;
    this.notePosition();
    // 経路の再生中 (登場・小ジャンプ・飛び降り・よじ登り) は、段の位置 (セルの左上) に描く。
    const x = Math.round((this.abs ? this.abs.x : this.x + this.poseX) * dpr) / dpr;
    // 足元が足場に食い込まないよう、上側の画素へ寄せる (食い込みは 0.3px まで: 切り捨てだけだと最大 1px 浮く)。
    // 跳ねている間は lift だけ上、沈んでいる間は sink だけ下。
    // 縁にしがみつく・ぶら下がるなどの間は、コマの基準点に合わせたずれ (poseX / poseY) だけ動かす。
    const y = Math.floor((this.abs ? this.abs.y : this.top - SPRITE.height - this.lift + this.sink + this.poseY) * dpr + FOOT_SNAP) / dpr;
    // 元の絵は左向き。右へ向くときだけ左右反転する。画面に固定された足場 (下部ナビ・固定操作バー) の上に立っている間と、
    // 固定の足場だけの経路の間は、画面に固定して描く (スクロールの始まりに、通知より先に本文と一緒に動いて見えない)。
    const onPath = this.abs !== null && this.path?.frame === 'fixed';
    const fixed = onPath || (this.placed && this.abs === null && !!this.segment?.fixed);
    this.sprite.style.position = fixed ? 'fixed' : '';
    const fx = fixed ? x - (onPath ? this.path!.sx : this.win.scrollX) : x;
    const fy = fixed ? y - (onPath ? this.path!.sy : this.win.scrollY) : y;
    this.sprite.style.transform = `translate3d(${fx}px, ${fy}px, 0) scaleX(${this.dir > 0 ? -1 : 1})`;
    // カードの裏に沈んでいる部分 (足場の上辺より下) は描かない。
    const hidden = Math.min(SPRITE.height, Math.max(0, this.sink));
    this.sprite.style.clipPath = hidden > 0 ? `inset(0 0 ${hidden.toFixed(2)}px 0)` : '';
    this.sprite.dataset.sunk = hidden >= SPRITE.height ? 'true' : 'false';
    this.placeEffect();
  }

  /**
   * エフェクトの位置: 本体の動く前の左上から (-11, -18)。右向きでは本体の中心で左右反転する (52 px の枠の中心 =
   * 本体の中心)。文字のあるリアクション (180) は本体だけを反転し、ボードは反転せずに textShift だけずらす。
   */
  private placeEffect(): void {
    const effect = this.effect;
    if (!effect || !this.effectOn) return;
    const dpr = this.win.devicePixelRatio || 1;
    const spec = REACTIONS[this.effectOn.id];
    // 文字のあるエフェクト (180 のボード) は反転せず、右向きでは本体の中心で折り返した位置へずらす。
    const keepText = spec.textShift !== undefined;
    const shift = keepText && this.dir > 0 ? spec.textShift! : 0;
    const x = Math.round(this.x * dpr) / dpr + EFFECT_CELL.offsetX + shift;
    const y = Math.floor((this.top - SPRITE.height) * dpr + 1e-6) / dpr + EFFECT_CELL.offsetY;
    effect.style.transform = `translate3d(${x}px, ${y}px, 0) scaleX(${this.dir > 0 && !keepText ? -1 : 1})`;
  }

  /** fade = 見えていれば fadeMs で消す (スクロールで中断したとき)。それ以外は即座に (フェードの途中でも打ち切る)。 */
  private setVisible(visible: boolean, fade = false): void {
    this.fading = !visible && fade && this.sprite.dataset.visible === 'true';
    if (this.fading) this.sprite.dataset.fading = 'true';
    else delete this.sprite.dataset.fading;
    this.sprite.dataset.visible = visible ? 'true' : 'false';
    if (!visible) {
      this.hideEffect();
      delete this.sprite.dataset.instant;
    }
  }

  private hideEffect(): void {
    this.effectOn = null;
    if (!this.effect) return;
    this.effect.dataset.active = 'false';
    this.effect.dataset.frame = '';
  }

  /** リアクションのコマ (本体とエフェクト) を描く。 */
  private drawReaction(id: ReactionId, frame: number): void {
    const spec = REACTIONS[id];
    const [ox, oy] = spec.bodyOffsets[frame] ?? [0, 0];
    // 本体の移動量は左向きの値。右向きでは横の向きを反転する。
    this.poseX = this.dir < 0 ? ox : -ox;
    this.poseY = oy;
    this.useSheet(`rx:${id}`);
    this.sprite.style.backgroundPosition = clipFramePosition(frame);
    this.sprite.dataset.action = this.action ?? 'idle';
    this.sprite.dataset.frame = `rx:${id}:${frame}`;
    const effect = this.effect;
    if (effect) {
      const url = this.effectSheets.get(id);
      if (this.effectOn?.id !== id) {
        if (url) effect.style.backgroundImage = `url("${url}")`;
        effect.style.backgroundSize = `${spec.frameCount * EFFECT_CELL.width}px ${EFFECT_CELL.height}px`;
        effect.dataset.front = spec.effectsInFront ? 'true' : 'false';
      }
      effect.style.backgroundPosition = `${-frame * EFFECT_CELL.width}px 0px`;
      effect.dataset.frame = `${id}:${frame}`;
      effect.dataset.active = 'true';
    }
    this.effectOn = { id, frame };
    this.place();
  }

  // ------------------------------------------------------------------ タイマー

  private after(ms: number, fn: () => void): void {
    const id = this.win.setTimeout(() => {
      this.actionTimers.delete(id);
      if (!this.destroyed) fn();
    }, Math.max(0, ms));
    this.actionTimers.add(id);
  }

  private requestFrame(fn: () => void): number {
    return typeof this.win.requestAnimationFrame === 'function'
      ? this.win.requestAnimationFrame(() => fn())
      : this.win.setTimeout(fn, 16);
  }

  private cancelFrame(): void {
    if (this.frame === null) return;
    if (typeof this.win.cancelAnimationFrame === 'function') this.win.cancelAnimationFrame(this.frame);
    else this.win.clearTimeout(this.frame);
    this.frame = null;
  }

  private clearActionTimers(): void {
    for (const id of this.actionTimers) this.win.clearTimeout(id);
    this.actionTimers.clear();
  }

  /**
   * いまの行動を止める (タイマー・フレームを残さない)。跳ねた高さ・沈んだ深さ・描く位置のずれ・空中の状態も戻す。
   * 足場の外に出ていた途中で止めるときは、呼ぶ側が姿を消す (vanish・pause)。
   */
  private interrupt(): void {
    this.clearActionTimers();
    this.cancelFrame();
    this.grip = null;
    this.seekingRoom = false;
    this.hideEffect();
    this.liveNow = null;
    // 途中の経路 (登場など) をやめる。登場の意図は残す (呼ぶ側が姿を消して、同じ端から出直す)。
    this.entering = null;
    this.abs = null;
    this.path = null;
    if (this.lift !== 0 || this.sink !== 0 || this.poseX !== 0 || this.poseY !== 0 || this.airborne) {
      this.lift = 0;
      this.sink = 0;
      this.poseX = 0;
      this.poseY = 0;
      this.airborne = false;
      if (this.placed) this.place();
    }
  }

  private clearTimer(kind: 'remeasure' | 'scroll' | 'shift'): void {
    const id = kind === 'remeasure' ? this.remeasureTimer : kind === 'scroll' ? this.scrollTimer : this.shiftTimer;
    if (id !== null) this.win.clearTimeout(id);
    if (kind === 'remeasure') this.remeasureTimer = null;
    else if (kind === 'scroll') this.scrollTimer = null;
    else this.shiftTimer = null;
  }

  private clearAuxTimers(): void {
    this.clearTimer('remeasure');
    this.clearTimer('scroll');
    this.clearTimer('shift');
  }
}

/** 足場をずらした写し (画面に固定された足場の上で、スクロールした量だけページ座標を合わせる)。 */
function shifted(s: Segment, dx: number, dy: number): Segment {
  return dx === 0 && dy === 0 ? s : { ...s, top: s.top + dy, left: s.left + dx, right: s.right + dx, minX: s.minX + dx, maxX: s.maxX + dx };
}
