import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { useFollowLatest } from './useFollowLatest';

/**
 * The live score sheet's box follows the newest row only while the viewer is at it (re-audit
 * U02). jsdom has no layout: the box's heights and scroll position are set by hand here, the
 * way the browser would lay them out (one box per test).
 */

const layout = { clientHeight: 418, scrollHeight: 789, scrollTop: 0 };
const keys = ['clientHeight', 'clientWidth', 'scrollHeight', 'scrollTop', 'scrollTo'] as const;
const saved = new Map<string, PropertyDescriptor | undefined>();

beforeEach(() => {
  Object.assign(layout, { clientHeight: 418, scrollHeight: 789, scrollTop: 0 });
  for (const key of keys) saved.set(key, Object.getOwnPropertyDescriptor(HTMLElement.prototype, key));
  Object.defineProperties(HTMLElement.prototype, {
    clientHeight: { configurable: true, get: () => layout.clientHeight },
    clientWidth: { configurable: true, get: () => 600 },
    scrollHeight: { configurable: true, get: () => layout.scrollHeight },
    scrollTop: {
      configurable: true,
      get: () => layout.scrollTop,
      // The browser keeps the position within the content.
      set: (value: number) => {
        layout.scrollTop = Math.max(0, Math.min(value, layout.scrollHeight - layout.clientHeight));
      },
    },
    scrollTo: {
      configurable: true,
      value(this: HTMLElement, options?: ScrollToOptions) {
        this.scrollTop = options?.top ?? 0;
      },
    },
  });
});

afterEach(() => {
  cleanup();
  for (const key of keys) {
    const descriptor = saved.get(key);
    if (descriptor) Object.defineProperty(HTMLElement.prototype, key, descriptor);
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key];
  }
});

function Sheet({ update = 0 }: { update?: unknown }): React.JSX.Element {
  const follow = useFollowLatest<HTMLDivElement>({ enabled: true, game: 'g1', update });
  return <div ref={follow.ref} data-testid="box" data-following={follow.following ? 'true' : 'false'} />;
}

function mount(): { box: HTMLElement; following: () => string | null; scroll: (top: number) => void } {
  const box = render(<Sheet />).getByTestId('box');
  return {
    box,
    following: () => box.getAttribute('data-following'),
    // The viewer moves the position: the browser fires `scroll`.
    scroll: (top) =>
      act(() => {
        box.scrollTop = top;
        box.dispatchEvent(new Event('scroll'));
      }),
  };
}

const gap = (): number => layout.scrollHeight - layout.clientHeight - layout.scrollTop;

describe('useFollowLatest', () => {
  it('opens at the newest row and stops following when the viewer scrolls up', () => {
    const { following, scroll } = mount();
    expect(gap()).toBe(0);
    expect(following()).toBe('true');
    scroll(100);
    expect(following()).toBe('false');
    expect(layout.scrollTop).toBe(100);
  });

  it('a window resized and resized back between two frames does not stop following', () => {
    const { box, following } = mount();
    expect(layout.scrollTop).toBe(371);
    // Widened: the box grew to 522 px and the browser clamped the position to the new end
    // (371 → 267)…
    layout.clientHeight = 522;
    box.scrollTop = 267;
    // …then, before any frame, the window is back to its size: the box is 418 px again, and the
    // clamp's scroll event arrives with the window's resize event, at a size that looks unchanged.
    layout.clientHeight = 418;
    act(() => {
      window.dispatchEvent(new Event('resize'));
      box.dispatchEvent(new Event('scroll'));
    });
    expect(following()).toBe('true');
    expect(gap()).toBe(0);
  });

  it('while reading the history, a resize of the window does not pull the box to the end', () => {
    const { box, following, scroll } = mount();
    scroll(100);
    expect(following()).toBe('false');
    act(() => {
      window.dispatchEvent(new Event('resize'));
      box.dispatchEvent(new Event('scroll'));
    });
    expect(following()).toBe('false');
    expect(layout.scrollTop).toBe(100);
  });

  it('moves the box only when the update value changes, not when the same value comes again', () => {
    // LiveSheet passes a key built from the sheet's content: n01 rebuilds the leg on every read,
    // and a move on an unchanged read cancels a keyboard scroll the viewer has just started.
    const { rerender, getByTestId } = render(<Sheet update="visits:24" />);
    const box = getByTestId('box');
    let moves = 0;
    const scrollTo = box.scrollTo.bind(box);
    Object.defineProperty(box, 'scrollTo', {
      configurable: true,
      value: (options?: ScrollToOptions) => {
        moves += 1;
        scrollTo(options);
      },
    });
    // The viewer has started a scroll up but is still within one row of the end (still following).
    layout.scrollTop = 360;
    rerender(<Sheet update="visits:24" />);
    expect(moves).toBe(0);
    expect(layout.scrollTop).toBe(360);
    rerender(<Sheet update="visits:25" />);
    expect(moves).toBe(1);
    expect(gap()).toBe(0);
  });

  it('a key or wheel that scrolls up stops following before the box moves, so a new visit does not cut it short', () => {
    const cases: [string, Event][] = [
      ['Home', new KeyboardEvent('keydown', { key: 'Home', bubbles: true })],
      ['PageUp', new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true })],
      ['ArrowUp', new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })],
      ['wheel up', new WheelEvent('wheel', { deltaY: -100, bubbles: true })],
    ];
    for (const [name, event] of cases) {
      const { rerender, getByTestId, unmount } = render(<Sheet update="visits:24" />);
      const box = getByTestId('box');
      expect(box.getAttribute('data-following'), name).toBe('true');
      // Pressed at the newest row; the smooth scroll has not moved the box yet when a visit comes.
      act(() => {
        box.dispatchEvent(event);
      });
      expect(box.getAttribute('data-following'), name).toBe('false');
      // The first frames of the smooth scroll, still within a row of the end: not following again.
      for (const top of [366, 360]) {
        act(() => {
          box.scrollTop = top;
          box.dispatchEvent(new Event('scroll'));
        });
        expect(box.getAttribute('data-following'), name).toBe('false');
      }
      rerender(<Sheet update="visits:25" />);
      expect(layout.scrollTop, name).toBe(360);
      // Back down to the end by hand: following again.
      act(() => {
        box.scrollTop = 371;
        box.dispatchEvent(new Event('scroll'));
      });
      expect(box.getAttribute('data-following'), name).toBe('true');
      unmount();
      layout.scrollTop = 0;
    }
  });

  it('a finger starting to drag up stops following even within a row of the end; back down follows again', () => {
    const { rerender, getByTestId } = render(<Sheet update="visits:24" />);
    const box = getByTestId('box');
    const scroll = (top: number): void =>
      act(() => {
        box.scrollTop = top;
        box.dispatchEvent(new Event('scroll'));
      });
    scroll(366); // 5 px up, no key or wheel (touch)
    expect(box.getAttribute('data-following')).toBe('false');
    rerender(<Sheet update="visits:25" />);
    expect(layout.scrollTop).toBe(366);
    scroll(369); // down, within a row of the end
    expect(box.getAttribute('data-following')).toBe('true');
  });

  it('rows removed by an undo pulling the position in to the end are not the viewer scrolling up: following again', () => {
    const { rerender, getByTestId } = render(<Sheet update="visits:24" />);
    const box = getByTestId('box');
    act(() => {
      box.scrollTop = 330; // reading, 41 px above the end
      box.dispatchEvent(new Event('scroll'));
    });
    expect(box.getAttribute('data-following')).toBe('false');
    // The last row is removed: the content is 43 px shorter and the browser clamps the position.
    layout.scrollHeight = 746;
    act(() => {
      box.scrollTop = 330;
      box.dispatchEvent(new Event('scroll'));
    });
    expect(layout.scrollTop).toBe(328);
    expect(box.getAttribute('data-following')).toBe('true');
    layout.scrollHeight = 789;
    rerender(<Sheet update="visits:23+" />);
    expect(gap()).toBe(0);
  });

  it('a finger moving up right after the box moved itself to a new row stops following', () => {
    const { rerender, getByTestId } = render(<Sheet update="visits:24" />);
    const box = getByTestId('box');
    expect(layout.scrollTop).toBe(371);
    // A new row: the box moves itself to 414 before its scroll event is seen…
    layout.scrollHeight = 832;
    rerender(<Sheet update="visits:25" />);
    expect(layout.scrollTop).toBe(414);
    // …and the finger is already 5 px up when the event comes (still above 371).
    act(() => {
      box.scrollTop = 409;
      box.dispatchEvent(new Event('scroll'));
    });
    expect(box.getAttribute('data-following')).toBe('false');
    rerender(<Sheet update="visits:25*" />);
    expect(layout.scrollTop).toBe(409);
  });

  it('an undo and a move up seen in the same scroll event: still the viewer moving up', () => {
    const { getByTestId } = render(<Sheet update="visits:24" />);
    const box = getByTestId('box');
    act(() => {
      box.scrollTop = 330;
      box.dispatchEvent(new Event('scroll'));
    });
    expect(box.getAttribute('data-following')).toBe('false');
    // The content is 43 px shorter (the end is now 328) and the viewer is at 323, above it.
    layout.scrollHeight = 746;
    act(() => {
      box.scrollTop = 323;
      box.dispatchEvent(new Event('scroll'));
    });
    expect(box.getAttribute('data-following')).toBe('false');
  });

  it('keys and wheel that do not scroll up, and a box at its start, keep following', () => {
    const { box, following } = mount();
    for (const event of [
      new KeyboardEvent('keydown', { key: 'End', bubbles: true }),
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
      new WheelEvent('wheel', { deltaY: 100, bubbles: true }),
      new WheelEvent('wheel', { deltaY: -100, ctrlKey: true, bubbles: true }),
    ]) {
      act(() => {
        box.dispatchEvent(event);
      });
      expect(following()).toBe('true');
    }
    // Content shorter than the box: nothing above to read, Home changes nothing.
    layout.scrollTop = 0;
    act(() => {
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    });
    expect(following()).toBe('true');
  });
});
