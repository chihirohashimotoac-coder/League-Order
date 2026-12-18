import { useCallback, useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

/**
 * トーナメント表 (横・縦にスクロールする枠の中の表) だけの拡大・縮小。
 *
 * - スマホ: 枠の中の 2 本指のピンチ。指の間の点を中心に拡大・縮小し、2 本指のまま動かせば表も一緒に動く。
 *   1 本指の縦横スクロールはブラウザのまま (枠に touch-action は付けない)。枠の外のピンチ (ページ全体の
 *   拡大) は止めない。ピンチの直後に指を離したときの「タップ」は試合を開かない (誤遷移の防止)。
 * - PC など: 縮小・倍率 (押すと 100% に戻す)・拡大のボタン。枠にフォーカスがあるときは + / - / 0 キー。
 *   Ctrl + ホイール (ブラウザの拡大) は横取りしない。
 * - 倍率は CSS の `zoom` で表 (`.draw-grid`) にだけ掛ける: スクロールできる範囲・位置の計算 (getBoundingClientRect)
 *   がそのまま合う。倍率は画面を離れて戻っても保つ (DrawView が残っている間)。
 */

export const ZOOM_MIN = 0.5;
export const ZOOM_MAX = 2;
/** ボタンで選ぶ倍率。 */
export const ZOOM_STEPS = [0.5, 0.67, 0.8, 1, 1.25, 1.5, 2] as const;
/** ピンチの指を離してから、タップを試合を開く操作として受け付けない時間。 */
export const PINCH_CLICK_GUARD_MS = 400;

export const clampZoom = (zoom: number): number => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(zoom * 100) / 100));

/** 今の倍率から、ボタンの一段上 (`+1`)・一段下 (`-1`) の倍率。 */
export function stepZoom(zoom: number, direction: 1 | -1): number {
  if (direction > 0) return ZOOM_STEPS.find((step) => step > zoom + 0.001) ?? ZOOM_MAX;
  return [...ZOOM_STEPS].reverse().find((step) => step < zoom - 0.001) ?? ZOOM_MIN;
}

/**
 * 表の上の点 `point` (倍率 1 の座標) を、枠の左上から `focus` px の位置に置くスクロール量。
 */
export const scrollToKeep = (point: number, zoom: number, focus: number): number => Math.max(0, point * zoom - focus);

const distance = (touches: ArrayLike<Touch>): number => Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
const middle = (touches: ArrayLike<Touch>): { x: number; y: number } => ({ x: (touches[0].clientX + touches[1].clientX) / 2, y: (touches[0].clientY + touches[1].clientY) / 2 });

export interface BracketZoom {
  zoom: number;
  /** ボタン・キー: 枠の中央を中心に一段。 */
  zoomBy: (direction: 1 | -1) => void;
  reset: () => void;
  /** 枠の click (キャプチャ): ピンチの直後のタップを止める。 */
  onClickCapture: (event: React.MouseEvent) => void;
  /** 枠の keydown: + / - / 0 (枠そのものにフォーカスがあるときだけ)。 */
  onKeyDown: (event: React.KeyboardEvent) => void;
}

/** `active`: 表 (枠) を表示しているとき。 */
export function useBracketZoom(scroller: RefObject<HTMLDivElement | null>, grid: RefObject<HTMLDivElement | null>, active: boolean): BracketZoom {
  const [zoom, setZoom] = useState(1);
  const current = useRef(1);
  const guardUntil = useRef(0);
  const pinching = useRef(false);

  /** 倍率を `next` に。`point` (表の点、倍率 1 の座標。省略時は `focus` の下の点) を、枠の左上から `focus` px に置く。 */
  const apply = useCallback(
    (next: number, point: { x: number; y: number } | null, focus: { x: number; y: number } | null): void => {
      const box = scroller.current;
      const inner = grid.current;
      if (!box || !inner) return;
      const to = clampZoom(next);
      const from = current.current;
      const at = focus ?? { x: box.clientWidth / 2, y: box.clientHeight / 2 };
      const kept = point ?? { x: (box.scrollLeft + at.x) / from, y: (box.scrollTop + at.y) / from };
      if (to !== from) {
        inner.style.zoom = String(to);
        current.current = to;
      }
      box.scrollLeft = scrollToKeep(kept.x, to, at.x);
      box.scrollTop = scrollToKeep(kept.y, to, at.y);
    },
    [scroller, grid],
  );

  useEffect(() => {
    const box = scroller.current;
    if (!box || !active) return;
    let start: { ids: [number, number]; distance: number; zoom: number; point: { x: number; y: number } } | null = null;
    /** 開始した 2 本の指 (3 本目が加わっても、この組だけを見る)。崩れたら null。 */
    const pair = (touches: TouchList): [Touch, Touch] | null => {
      if (!start) return null;
      const found = start.ids.map((id) => Array.from(touches).find((touch) => touch.identifier === id));
      return found[0] && found[1] ? [found[0], found[1]] : null;
    };
    const local = (touches: ArrayLike<Touch>): { x: number; y: number } => {
      const rect = box.getBoundingClientRect();
      const mid = middle(touches);
      return { x: mid.x - rect.left - box.clientLeft, y: mid.y - rect.top - box.clientTop };
    };
    const onStart = (event: TouchEvent): void => {
      // 2 本とも枠の中で始まったときだけ (1 本でも枠の外ならページ全体の拡大としてブラウザに任せる)。
      if (event.touches.length !== 2 || !Array.from(event.touches).every((touch) => touch.target instanceof Node && box.contains(touch.target))) return;
      event.preventDefault();
      const at = local(event.touches);
      start = { ids: [event.touches[0].identifier, event.touches[1].identifier], distance: Math.max(1, distance(event.touches)), zoom: current.current, point: { x: (box.scrollLeft + at.x) / current.current, y: (box.scrollTop + at.y) / current.current } };
      pinching.current = true;
    };
    const onMove = (event: TouchEvent): void => {
      const touches = pair(event.touches);
      if (!start || !touches) return;
      event.preventDefault();
      apply(start.zoom * (distance(touches) / start.distance), start.point, local(touches));
    };
    const onEnd = (event: TouchEvent): void => {
      if (!start || pair(event.touches)) return;
      start = null;
      pinching.current = false;
      guardUntil.current = performance.now() + PINCH_CLICK_GUARD_MS;
      setZoom(current.current);
    };
    // Safari: gesturestart は 2 本目の touchstart より先に届く。ジェスチャーの中心 (2 本の指の間) が枠の中なら
    // ページ全体の拡大を止め、枠の外なら止めない。座標がなければ、受け付けたピンチのときだけ止める。
    // shortcut: 枠の端をまたぐピンチの扱いは中心の位置で決まる。iOS 実機で確かめたら見直す。
    const onGesture = (event: Event): void => {
      const { clientX, clientY } = event as Event & { clientX?: number; clientY?: number };
      if (typeof clientX !== 'number' || typeof clientY !== 'number') {
        if (start) event.preventDefault();
        return;
      }
      const rect = box.getBoundingClientRect();
      if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) event.preventDefault();
    };
    box.addEventListener('touchstart', onStart, { passive: false });
    box.addEventListener('touchmove', onMove, { passive: false });
    box.addEventListener('touchend', onEnd);
    box.addEventListener('touchcancel', onEnd);
    box.addEventListener('gesturestart', onGesture);
    return () => {
      // ピンチの途中で表を離れたら、そこまでの倍率で確定する。
      if (start) setZoom(current.current);
      start = null;
      pinching.current = false;
      box.removeEventListener('touchstart', onStart);
      box.removeEventListener('touchmove', onMove);
      box.removeEventListener('touchend', onEnd);
      box.removeEventListener('touchcancel', onEnd);
      box.removeEventListener('gesturestart', onGesture);
    };
  }, [scroller, active, apply]);

  const set = (next: number): void => {
    apply(next, null, null);
    setZoom(current.current);
  };

  return {
    zoom,
    zoomBy: (direction) => set(stepZoom(current.current, direction)),
    reset: () => set(1),
    onClickCapture: (event) => {
      // 止めるのは指のタップだけ (キーボード = detail 0、マウス・ペンは止めない)。
      const pointer = (event.nativeEvent as PointerEvent).pointerType;
      if (event.detail !== 0 && pointer !== 'mouse' && pointer !== 'pen' && (pinching.current || performance.now() < guardUntil.current)) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    onKeyDown: (event) => {
      if (event.target !== event.currentTarget || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === '+' || event.key === '=') set(stepZoom(current.current, 1));
      else if (event.key === '-') set(stepZoom(current.current, -1));
      else if (event.key === '0') set(1);
      else return;
      event.preventDefault();
    },
  };
}
