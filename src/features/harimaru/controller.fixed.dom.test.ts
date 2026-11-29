import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { seededRng } from './behavior';
import { HarimaruController } from './controller';
import { DEFAULT_BEHAVIOR, DEFAULT_MOTION, DEFAULT_TIMING, SPRITE, type MotionParams } from './params';
import { CLIP_IDS } from './sprite';
import type { Rect } from './terrain';
import type { MeasuredTerrain } from './terrainDom';

/**
 * 画面に固定された下部ナビの上辺を足場にする。座標は計測したときのスクロール位置でのページ座標。ナビの上に立っている
 * 間にスクロールしたら、体を画面に対して止め (描画は position: fixed)、ページ座標の足元をナビの上辺に合わせる。
 * jsdom の画面は 1024×768。下部ナビは画面の 700〜768 (画面の座標)。
 */

let now = 0;
let scrollY = 0;
let navTop = 700;
let navShown = true;
let root: HTMLElement;
let app: HTMLElement;
let sprite: HTMLElement;
let nav: HTMLElement;
let controller: HarimaruController;
/** 本文のカード (ページ座標)。要素の位置はスクロールに合わせて画面の座標で返す。 */
let cards: { box: Rect; el: HTMLElement }[] = [];
/** 体が重なってはいけないもの (入力欄など。種類の印のない矩形は hard)。 */
let hard: Rect[] = [];

function card(box: Rect): void {
  const el = document.createElement('div');
  el.getBoundingClientRect = () => ({ left: box.left, right: box.right, top: box.top - scrollY, bottom: box.bottom - scrollY, width: box.right - box.left, height: box.bottom - box.top, x: box.left, y: box.top - scrollY, toJSON: () => ({}) }) as DOMRect;
  root.append(el);
  cards.push({ box, el });
}

const terrain = (): MeasuredTerrain => {
  const top = navTop + scrollY;
  const platforms = [...cards.map((c) => ({ left: c.box.left, right: c.box.right, top: c.box.top, inset: 0 })), ...(navShown ? [{ left: 0, right: 1_024, top, inset: 0, fixed: true }] : [])];
  return {
    platforms,
    boxes: [...cards.map((c) => c.box), ...(navShown ? [{ left: 0, right: 1_024, top, bottom: top + 68, fixed: true } as Rect] : [])],
    elements: [...cards.map((c) => c.el), ...(navShown ? [nav] : [])],
    obstacles: [],
    bounds: { left: 4, right: 1_020 },
    view: { top: scrollY, bottom: scrollY + navTop, left: 0, right: 1_024 },
    docBottom: 5_000,
  };
};

const calm: typeof DEFAULT_BEHAVIOR = {
  ...DEFAULT_BEHAVIOR,
  weights: { idle: 1, rest: 0, look: 0, walk: 0, run: 0, hop: 0, jump: 0, hide: 0, sleep: 0, groom: 0, stretch: 0 },
  sleepWhenInactive: 0,
};

function advance(ms: number): void {
  for (let t = 0; t < ms; t += 16) {
    now += 16;
    vi.advanceTimersByTime(16);
  }
}

function untilPlaced(maxMs = 20_000): void {
  for (let t = 0; t < maxMs && !(controller.snapshot().placed && controller.snapshot().action !== 'enter'); t += 16) advance(16);
}

function scrollTo(y: number): void {
  scrollY = y;
  window.dispatchEvent(new Event('scroll'));
}

const drawnY = (): number => Number(/translate3d\([-\d.]+px, ([-\d.]+)px/.exec(sprite.style.transform)?.[1] ?? NaN);

beforeEach(() => {
  vi.useFakeTimers();
  now = 0;
  scrollY = 0;
  navTop = 700;
  navShown = true;
  vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => scrollY);
  app = document.createElement('div');
  root = document.createElement('main');
  app.append(root);
  nav = document.createElement('nav');
  nav.className = 'tab-bar';
  nav.getBoundingClientRect = () =>
    (navShown ? { left: 0, right: 1_024, top: navTop, bottom: 768, width: 1_024, height: 768 - navTop, x: 0, y: navTop, toJSON: () => ({}) } : { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
  document.body.append(app, nav);
  sprite = document.createElement('div');
  document.body.append(sprite);
  cards = [];
  hard = [];
  controller = new HarimaruController({
    sprite,
    root,
    watch: app,
    platformSelector: '.x',
    rng: seededRng(1),
    now: () => now,
    measure: () => terrain(),
    obstaclesIn: () => hard,
    behavior: calm,
    finePointer: false,
    motion: { ...DEFAULT_MOTION, entryRetreatChance: 0 },
  });
  controller.setSheet('base', 'base.png');
});

/** PC (wide) の作り直し。sheets で動作の画像 (側面のよじ登りなど) を読み込めた状態にする。 */
function remake(options: { wide?: boolean; sheets?: boolean; seed?: number; motion?: Partial<MotionParams>; entryFrom?: 'left' | 'right'; behavior?: typeof DEFAULT_BEHAVIOR } = {}): void {
  controller.destroy();
  controller = new HarimaruController({
    sprite,
    root,
    watch: app,
    platformSelector: '.x',
    rng: seededRng(options.seed ?? 1),
    now: () => now,
    measure: () => terrain(),
    obstaclesIn: () => hard,
    behavior: options.behavior ?? calm,
    finePointer: false,
    wide: () => options.wide ?? true,
    entryFrom: options.entryFrom ?? null,
    motion: { ...DEFAULT_MOTION, entryRetreatChance: 0, ...options.motion },
  });
  controller.setSheet('base', 'base.png');
  if (options.sheets) for (const id of CLIP_IDS) controller.setSheet(id, `${id}.png`);
}

const landedOn = (): string => {
  const s = controller.snapshot();
  return s.top === navTop + scrollY ? 'nav' : `card:${s.top}`;
};

afterEach(() => {
  controller?.destroy();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('下部ナビの上辺の足場', () => {
  it('ナビの上辺しか足場がなくても、左右の端から歩いて入り、ナビの上辺に立つ', () => {
    controller.start();
    untilPlaced();
    const state = controller.snapshot();
    expect(state.placed).toBe(true);
    expect(state.top).toBe(700);
    expect(controller.snapshot().events.find((e) => e.startsWith('enter:') && !e.startsWith('enter:none'))).toMatch(/^enter:(left|right):/);
  });

  it('ナビの上に立っている間は、スクロールの前後も画面に固定して描き (始まり・止まりで動かない)、足元をナビの上辺に合わせる', () => {
    controller.start();
    untilPlaced();
    // スクロールの通知より先に描画がスクロールしても、ナビから浮かない (立っている間はいつも画面に固定)。
    expect(sprite.style.position).toBe('fixed');
    expect(drawnY()).toBe(700 - SPRITE.height);
    scrollTo(120);
    expect(sprite.style.position).toBe('fixed');
    // 画面の座標で同じ高さ。ページ座標の足元はナビの上辺 (700 + 120)。
    expect(drawnY()).toBe(700 - SPRITE.height);
    expect(controller.snapshot().top).toBe(820);
    expect(sprite.dataset.visible).toBe('true');
    scrollTo(300);
    expect(controller.snapshot().top).toBe(1_000);
    advance(DEFAULT_TIMING.scrollIdleMs + 50);
    expect(sprite.style.position).toBe('fixed');
    expect(drawnY()).toBe(700 - SPRITE.height);
    expect(sprite.dataset.visible).toBe('true');
    expect(controller.snapshot().placed).toBe(true);
  });

  it('画面の高さが変わってナビが動いたら足元を合わせ、ナビが見えなくなったら隠れて出直す', () => {
    controller.start();
    untilPlaced();
    navTop = 650;
    scrollTo(10);
    expect(controller.snapshot().top).toBe(660);
    navShown = false;
    scrollTo(20);
    expect(sprite.dataset.visible).toBe('false');
    expect(controller.snapshot().placed).toBe(false);
  });
});

describe('PC の登場の優先順 (左右の端 → 上端 → 固定の足場)', () => {
  it('左右の端の近くに本文のカードがあれば、ナビではなくカードに入る (乱数によらない)', () => {
    for (let seed = 1; seed <= 6; seed += 1) {
      cards = [];
      card({ left: 16, right: 400, top: 400, bottom: 520 });
      remake({ seed });
      controller.start();
      untilPlaced();
      expect(landedOn(), `seed ${seed}`).toBe('card:400');
    }
  });

  it('左右から入れるのが本文へつながらないナビだけなら、上端から本文のカードへ落ちて入る', () => {
    card({ left: 300, right: 700, top: 200, bottom: 320 });
    remake();
    controller.start();
    untilPlaced();
    expect(landedOn()).toBe('card:200');
    expect(controller.snapshot().events.find((e) => /^enter:(left|right|top):/.test(e))).toMatch(/^enter:top:/);
  });

  it('上端からも届かなければ、左右の端からナビに入る。スマホ (wide でない) は従来どおり左右の端からナビに入る', () => {
    card({ left: 300, right: 700, top: 500, bottom: 620 });
    for (const wide of [true, false]) {
      remake({ wide });
      controller.start();
      untilPlaced();
      expect(landedOn(), `wide ${wide}`).toBe('nav');
    }
  });

  it('先に試す端 (左) にはナビ (本文へよじ登れる) しかなくても、反対の端 (右) から本文のカードへ直接入れるならそちらに入る', () => {
    card({ left: 80, right: 480, top: 560, bottom: 700 });
    card({ left: 700, right: 1_010, top: 400, bottom: 520 });
    for (let seed = 1; seed <= 4; seed += 1) {
      remake({ sheets: true, seed, entryFrom: 'left' });
      controller.start();
      untilPlaced();
      expect(landedOn(), `seed ${seed}`).toBe('card:400');
      expect(controller.snapshot().events.find((e) => /^enter:(left|right|top):/.test(e)), `seed ${seed}`).toMatch(/^enter:right:/);
    }
  });

  it('ナビから本文のカードへよじ登れるなら左右の端からナビに入り、取り付く位置まで歩いて、側面をよじ登ってカードの上辺に着地する', () => {
    // カードの下端はナビの上辺 (側面が前足を掛ける高さまで下りている)。左右の端からは遠い。上端からは落ちる高さが足りない。
    card({ left: 80, right: 480, top: 560, bottom: 700 });
    remake({ sheets: true, motion: { reconsiderChance: 0 } });
    controller.start();
    untilPlaced();
    expect(landedOn()).toBe('nav');
    for (let t = 0; t < 60_000 && landedOn() === 'nav'; t += 16) advance(16);
    for (let t = 0; t < 10_000 && controller.snapshot().airborne; t += 16) advance(16);
    const s = controller.snapshot();
    expect(s.events, JSON.stringify(s.events)).toContain('move:climb');
    expect(s.placed).toBe(true);
    expect(landedOn()).toBe('card:560');
    expect(s.x).toBeGreaterThanOrEqual(80);
    expect(s.x + SPRITE.width).toBeLessThanOrEqual(480 + 1);
  });
});

describe('固定の足場とスクロール', () => {
  it('ナビへの登場の途中にスクロールしても、画面に固定したまま続けてナビの上辺に着地する', () => {
    controller.start();
    for (let t = 0; t < 10_000 && !controller.snapshot().entering; t += 16) advance(16);
    advance(100);
    const before = drawnY();
    scrollTo(150);
    expect(sprite.dataset.visible).toBe('true');
    expect(controller.snapshot().entering).not.toBeNull();
    expect(sprite.style.position).toBe('fixed');
    expect(drawnY()).toBe(before);
    untilPlaced();
    expect(controller.snapshot().top).toBe(850);
    expect(drawnY()).toBe(700 - SPRITE.height);
    expect(controller.snapshot().events).not.toContain('jump:faded');
  });

  it('ナビから本文へよじ登る途中にスクロールしたら短くフェードで消え、フェードの途中でもモーダルが開けば即座に消す', async () => {
    card({ left: 80, right: 480, top: 560, bottom: 700 });
    remake({ sheets: true, motion: { reconsiderChance: 0 } });
    controller.start();
    untilPlaced();
    for (let t = 0; t < 60_000 && controller.snapshot().action !== 'wallClimb'; t += 16) advance(16);
    advance(300);
    expect(controller.snapshot().airborne).toBe(true);
    scrollTo(30);
    expect(sprite.dataset.fading).toBe('true');
    expect(sprite.dataset.visible).toBe('false');
    expect(controller.snapshot().events).toContain('jump:faded');
    const modal = document.createElement('div');
    modal.setAttribute('aria-modal', 'true');
    app.append(modal);
    await Promise.resolve();
    expect(sprite.dataset.fading).toBeUndefined();
    expect(sprite.dataset.visible).toBe('false');
    expect(controller.snapshot().paused).toContain('modal');
  });

  it('ナビの上でスクロールしている間にナビが狭まって足元の下になくなったら、フェードで消えて出直す。モーダルで休止したら固定の描画を残さない', async () => {
    let navRight = 1_024;
    nav.getBoundingClientRect = () => ({ left: 0, right: navRight, top: navTop, bottom: 768, width: navRight, height: 768 - navTop, x: 0, y: navTop, toJSON: () => ({}) }) as DOMRect;
    controller.start();
    untilPlaced();
    const x = controller.snapshot().x;
    navRight = Math.max(8, x - 10);
    scrollTo(20);
    expect(sprite.dataset.fading).toBe('true');
    expect(controller.snapshot().placed).toBe(false);
    // 出直してナビに立ち、スクロールの途中でモーダルが開く: 固定の追従を解く。
    navRight = 1_024;
    advance(DEFAULT_TIMING.scrollIdleMs + 50);
    untilPlaced();
    scrollTo(60);
    const modal = document.createElement('div');
    modal.setAttribute('aria-modal', 'true');
    app.append(modal);
    await Promise.resolve();
    expect(sprite.dataset.visible).toBe('false');
    expect((controller as unknown as { pinned: boolean }).pinned).toBe(false);
  });

  it('ナビへの登場を続けている途中に、スクロールで本文の入力欄が経路にかかってきたら、姿のままフェードで消える (始めた直後のスクロールでも)', () => {
    for (const wait of [0, 150]) {
      remake({ wide: false });
      scrollY = 0;
      hard = [];
      controller.start();
      for (let t = 0; t < 10_000 && !controller.snapshot().entering; t += 16) advance(16);
      advance(wait);
      const pose = sprite.style.transform;
      // スクロールのあとの画面で、ナビの上辺のすぐ上 (経路の通る帯) に入力欄が来る (ページ座標)。
      hard = [{ left: 0, right: 1_024, top: 150 + 700 - 30, bottom: 150 + 700 - 2 }];
      scrollTo(150);
      expect(controller.snapshot().events, `wait ${wait}`).toContain('path:blocked');
      expect(sprite.dataset.fading).toBe('true');
      expect(sprite.style.transform).toBe(pose);
      expect(controller.snapshot().entering).toBeNull();
      advance(DEFAULT_TIMING.scrollIdleMs + 50);
    }
  });
});

/** 行動の重み (同じ行動・動いたあとの抑制は従来の値)。 */
const weighted = (weights: Partial<typeof DEFAULT_BEHAVIOR.weights>): typeof DEFAULT_BEHAVIOR => ({
  ...DEFAULT_BEHAVIOR,
  weights: { idle: 0, rest: 0, look: 0, walk: 0, run: 0, hop: 0, jump: 0, hide: 0, sleep: 0, groom: 0, stretch: 0, ...weights },
  sleepWhenInactive: 0,
});

/** 記録 (log) をすべて集める (snapshot の events は直近 20 件だけ)。 */
function collect(): string[] {
  const out: string[] = [];
  const target = controller as unknown as { log: (event: string) => void };
  const original = target.log.bind(controller);
  target.log = (event: string) => {
    out.push(event);
    original(event);
  };
  return out;
}

/** 足場の間の移動 (move:hop / move:drop / move:climb) と、その間に選んだその場の行動 (action:jump 以外)。 */
function legs(events: readonly string[]): { move: string; between: string[] }[] {
  const out: { move: string; between: string[] }[] = [];
  let between: string[] = [];
  for (const e of events) {
    if (/^move:(hop|drop|climb)$/.test(e)) {
      out.push({ move: e, between });
      between = [];
    } else if (e.startsWith('action:') && e !== 'action:jump') between.push(e);
  }
  return out;
}

describe('PC: 2 段だけのときの短い往復', () => {
  it('ナビ → カードへ渡った直後は戻らず、着いた段でその場の行動を一度挟んでから戻る (戻れることも確かめる)', () => {
    // ナビとその上のカードの 2 段だけ (カードの下端はナビの上辺。カードから飛び降り・ナビからよじ登り)。
    card({ left: 80, right: 480, top: 600, bottom: 700 });
    remake({ sheets: true, motion: { reconsiderChance: 0 }, behavior: weighted({ jump: 1, walk: 0.3, look: 0.3, idle: 0.2 }) });
    const events = collect();
    controller.start();
    for (let t = 0; t < 180_000 && legs(events).length < 4; t += 16) advance(16);
    const list = legs(events);
    expect(list.length, JSON.stringify(list)).toBeGreaterThanOrEqual(4);
    // 最初の移動 (登場のあと、ナビ → カード) は、その場の行動を挟まなくてよい。2 回目以降 (どれも来た足場へ戻る移動) の前には、
    // 着いた段でその場の行動が少なくとも 1 回ある。
    expect(list[0].move).toBe('move:climb');
    for (const leg of list.slice(1)) expect(leg.between.length, JSON.stringify(list)).toBeGreaterThanOrEqual(1);
    expect(list.some((l) => l.move === 'move:drop')).toBe(true);
  });

  it('固定バーから本文へ必ず渡る設定 (fixedLeaveChance 1) でも、カードからナビへ戻った直後に同じカードへ登り直さない', () => {
    card({ left: 80, right: 480, top: 600, bottom: 700 });
    remake({ sheets: true, motion: { reconsiderChance: 0, fixedLeaveChance: 1 }, behavior: weighted({ jump: 1, walk: 0.3, look: 0.3, idle: 0.2 }) });
    const events = collect();
    controller.start();
    for (let t = 0; t < 180_000 && legs(events).length < 4; t += 16) advance(16);
    const list = legs(events);
    expect(list.length, JSON.stringify(list)).toBeGreaterThanOrEqual(4);
    for (const leg of list.slice(1)) expect(leg.between.length, JSON.stringify(list)).toBeGreaterThanOrEqual(1);
    // ナビへ戻った (飛び降りた) あとの登り直しの前にも、その場の行動がある。
    const again = list.findIndex((l, i) => i > 0 && l.move === 'move:climb' && list[i - 1].move === 'move:drop');
    expect(again, JSON.stringify(list)).toBeGreaterThan(0);
  });

  it('複数の要素の上辺がつながった下段 (1 つの箱で包めない) から登ったときも、着いた直後に同じ下段へ飛び降りない', () => {
    navShown = false;
    // 下段: 隣り合う 2 枚のカードの上辺がつながった足場 (左は画面の端から 16px)。上段: 下段の上に立つ高いカード。
    card({ left: 16, right: 300, top: 600, bottom: 700 });
    card({ left: 240, right: 600, top: 600, bottom: 700 });
    card({ left: 360, right: 520, top: 520, bottom: 600 });
    // 移動の重みだけ (戻りを外さなければ、着いた直後に飛び降りる)。
    remake({ sheets: true, motion: { reconsiderChance: 0 }, behavior: weighted({ jump: 1, idle: 0.0001 }) });
    const events = collect();
    controller.start();
    for (let t = 0; t < 180_000 && legs(events).length < 3; t += 16) advance(16);
    const list = legs(events);
    expect(list.length, JSON.stringify(list)).toBeGreaterThanOrEqual(2);
    const drop = list.findIndex((l, i) => i > 0 && l.move === 'move:drop' && list[i - 1].move === 'move:climb');
    expect(drop, JSON.stringify(list)).toBeGreaterThan(0);
    expect(list[drop].between.length, JSON.stringify(list)).toBeGreaterThanOrEqual(1);
  });

  it('3 つ目の安全な足場があれば、着いた直後でもそちらへは移れる (来た足場へ戻る候補だけを外す)', () => {
    card({ left: 80, right: 480, top: 600, bottom: 700 });
    card({ left: 500, right: 900, top: 600, bottom: 700 });
    remake({ sheets: true, motion: { reconsiderChance: 0, fixedLeaveChance: 1 }, behavior: weighted({ jump: 1, idle: 0.0001 }) });
    const events = collect();
    controller.start();
    for (let t = 0; t < 120_000 && legs(events).length < 2; t += 16) advance(16);
    const list = legs(events);
    expect(list.length, JSON.stringify(list)).toBeGreaterThanOrEqual(2);
    expect(list[0].move).toBe('move:climb');
    // 2 回目は、もう一枚のカードへの小ジャンプ (ナビへは戻らない)。その場の行動を挟まずに移れる。
    expect(list[1]).toEqual({ move: 'move:hop', between: [] });
  });

  it('着いた段でその場でできるのが待機だけ (狭いカード) でも、待機を 1 回挟んだら戻る (止まり続けない)', () => {
    card({ left: 200, right: 262, top: 600, bottom: 700 });
    remake({ sheets: true, motion: { reconsiderChance: 0 }, behavior: weighted({ jump: 1, walk: 1, idle: 0.0001 }) });
    const events = collect();
    controller.start();
    for (let t = 0; t < 120_000 && legs(events).length < 2; t += 16) advance(16);
    const list = legs(events);
    expect(list.length, JSON.stringify(list)).toBeGreaterThanOrEqual(2);
    expect(list[0].move).toBe('move:climb');
    expect(list[1]).toEqual({ move: 'move:drop', between: ['action:idle'] });
  });

  it('スマホ (wide でない) は従来どおり (着いた直後の戻りを外さない)', () => {
    card({ left: 80, right: 480, top: 600, bottom: 700 });
    remake({ wide: false, sheets: true, motion: { reconsiderChance: 0 }, behavior: weighted({ jump: 1, idle: 0.0001 }) });
    const events = collect();
    controller.start();
    // スマホはナビから本文へ優先して渡らないので、移動の重みで渡る。着いた直後でも、戻る移動を選べる。
    for (let t = 0; t < 120_000 && legs(events).length < 2; t += 16) advance(16);
    const list = legs(events);
    expect(list.length, JSON.stringify(list)).toBeGreaterThanOrEqual(2);
    expect(list[1].between).toEqual([]);
  });
});
