import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

/**
 * Keeps a live score sheet's own scroll box on its newest row — only while the viewer is
 * looking at the newest row (re-audit U02).
 *
 * - **Following** is decided from where the viewer is, never from what changed: at (or within
 *   about one row of) the bottom of the box, the sheet follows; scrolled further up to read the
 *   history, it does not. The box only scrolls when someone scrolls it, so new rows growing the
 *   content below never read as "the viewer scrolled up". Scrolling up by hand stops following at
 *   once (a key or wheel as it is pressed, before the box has moved), and back down to within
 *   about a row of the bottom it follows again. Rows removed (an undo) pulling the position in
 *   are not the viewer scrolling up.
 * - On every update while following (a new visit, a changed cell in the same row, a corrected or
 *   removed visit), the box is set to its newest row before the browser paints, with no
 *   animation — nothing to pile up, nothing to tone down for reduced motion.
 * - While not following, nothing is moved: the row being read stays put (a box that got shorter
 *   is clamped by the browser to the nearest valid position).
 * - Back at the bottom by hand (mouse, touch, keyboard), it follows again; {@link resume} (the
 *   「最新へ」 button) does the same in one step.
 * - A new game (`game`) starts following again at its newest row; a new leg keeps the viewer's
 *   choice — following goes to the new leg's newest row, reading the history stays reading.
 * - A resize (a phone turned, a PC window widened) keeps a following box on its newest row.
 *
 * Only this element's `scrollTop` is set: the page and any outer sheet never move (no
 * `scrollIntoView`). No timer and no polling: it reacts to the box's own scroll events, to the
 * updates it is given, to the box's size and to resizes of the window.
 */
export interface FollowLatest<T extends HTMLElement> {
  ref: React.RefObject<T | null>;
  following: boolean;
  /** Back to the newest row, following again. */
  resume: () => void;
}

/** The viewer is "at the newest row" within this much of the bottom (about one row). */
function slack(element: HTMLElement): number {
  const row = element.querySelector('tbody tr:last-child');
  const height = row ? row.getBoundingClientRect().height : 0;
  return Math.max(24, height) + 2;
}

/** Keys that scroll the box up (towards the earlier rounds). */
const UP_KEYS = new Set(['Home', 'PageUp', 'ArrowUp']);

export function atBottom(element: HTMLElement): boolean {
  return element.scrollHeight - element.clientHeight - element.scrollTop <= slack(element);
}

export function useFollowLatest<T extends HTMLElement>(options: {
  /** Off: the box is left alone (Cricket's fixed board, a finished leg shown as history). */
  enabled: boolean;
  /** The game: a new one starts following again. */
  game: string;
  /**
   * Changes with every update of the sheet's content, and only then (compared with `Object.is`:
   * pass a value such as a string built from the content, not an object rebuilt on every read).
   */
  update: unknown;
}): FollowLatest<T> {
  const { enabled, game, update } = options;
  const ref = useRef<T | null>(null);
  const [following, setFollowingState] = useState(true);
  const followingRef = useRef(true);
  const setFollowing = useCallback((value: boolean) => {
    if (followingRef.current === value) return;
    followingRef.current = value;
    setFollowingState(value);
  }, []);

  // A new game: follow again (decided during render, so the first paint is already right).
  const [shownGame, setShownGame] = useState(game);
  if (shownGame !== game) {
    setShownGame(game);
    followingRef.current = true;
    setFollowingState(true);
  }

  // Where the box was last seen (its own scroll events and its own moves): what "up" is measured from.
  const lastTop = useRef(0);

  const toLatest = useCallback(() => {
    const element = ref.current;
    if (!element) return;
    // `instant` also cancels a scroll animation still running in the box (a keyboard Home/End).
    if (typeof element.scrollTo === 'function') element.scrollTo({ top: element.scrollHeight, behavior: 'instant' });
    else element.scrollTop = element.scrollHeight;
    lastTop.current = element.scrollTop;
  }, []);

  // Each update (and the first render, and a new game): to the newest row while following.
  useLayoutEffect(() => {
    if (enabled && followingRef.current) toLatest();
  }, [enabled, game, update, toLatest]);

  // The viewer's own scrolling decides; a resize keeps a following box at the bottom. A scroll
  // event that comes with a change of the box's size (the browser clamping or anchoring the
  // position as the window is resized) is the resize, not the viewer: it never stops following.
  // The same holds for a scroll that arrives with a resize of the window even when the box's
  // size looks unchanged: the window can be resized and resized back between two frames (the
  // box grown, its position clamped, the box shrunk again), and the clamped position's scroll
  // event then arrives with the window's resize event, at the old size — not the viewer either.
  useEffect(() => {
    const element = ref.current;
    if (!enabled || !element) return;
    const sizeOf = (): string => `${element.clientWidth}x${element.clientHeight}`;
    let size = sizeOf();
    lastTop.current = element.scrollTop;
    // Set by a resize of the window until the end of the next frame (resize events run before
    // scroll events in a frame; one more frame of margin for a scroll event dispatched late).
    let windowResized = false;
    let frame = 0;
    const onWindowResize = (): void => {
      windowResized = true;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          windowResized = false;
        });
      });
    };
    const onScroll = (): void => {
      const now = sizeOf();
      const resized = now !== size || windowResized;
      size = now;
      // Up by the viewer: above where the box was, that place pulled in to the new end when rows
      // were removed (an undo moves the position, the viewer does not). 1 px for fractional
      // positions against the whole-pixel scrollHeight.
      const up = element.scrollTop < Math.min(lastTop.current, element.scrollHeight - element.clientHeight) - 1;
      lastTop.current = element.scrollTop;
      if (resized && followingRef.current) {
        toLatest();
        return;
      }
      // Moving up stops following at once, even within a row of the end (the first frames of a
      // smooth Home/wheel, a finger starting to drag): an update arriving then would pull the box
      // back down. Moving down to within a row of the end follows again.
      if (up && !resized) {
        setFollowing(false);
        return;
      }
      setFollowing(atBottom(element));
    };
    // Scrolling up by key or wheel stops following at once, before the box has moved: an update
    // arriving then would pull the box back down and cut the scroll short.
    const onUp = (event: KeyboardEvent | WheelEvent): void => {
      const up = event instanceof WheelEvent ? event.deltaY < 0 && !event.ctrlKey : UP_KEYS.has(event.key);
      if (up && !event.defaultPrevented && element.scrollTop > 0) setFollowing(false);
    };
    element.addEventListener('scroll', onScroll, { passive: true });
    element.addEventListener('keydown', onUp);
    element.addEventListener('wheel', onUp, { passive: true });
    window.addEventListener('resize', onWindowResize);
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        size = sizeOf();
        if (followingRef.current) toLatest();
      });
      observer.observe(element);
    }
    return () => {
      element.removeEventListener('scroll', onScroll);
      element.removeEventListener('keydown', onUp);
      element.removeEventListener('wheel', onUp);
      window.removeEventListener('resize', onWindowResize);
      cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, [enabled, game, setFollowing, toLatest]);

  const resume = useCallback(() => {
    setFollowing(true);
    toLatest();
  }, [setFollowing, toLatest]);

  return { ref, following: enabled ? following : true, resume };
}
