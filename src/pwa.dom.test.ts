import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * PWA update flow (MASTER SPEC Phase 6 §9 "update"): a new build is announced, never
 * applied behind the captain's back; applying it is the captain's explicit action.
 */

const registerSW = vi.fn();
vi.mock('virtual:pwa-register', () => ({ registerSW }));

let updateSW: ReturnType<typeof vi.fn>;
let options: { onNeedRefresh?: () => void; onOfflineReady?: () => void; immediate?: boolean };

beforeEach(() => {
  vi.resetModules();
  updateSW = vi.fn();
  registerSW.mockReset();
  registerSW.mockImplementation((given) => {
    options = given;
    return updateSW;
  });
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: new EventTarget() });
});

afterEach(() => {
  Reflect.deleteProperty(navigator, 'serviceWorker');
});

describe('service worker updates', () => {
  it('registers immediately so the app is cached for offline use at once', async () => {
    const pwa = await import('./pwa');
    pwa.initServiceWorker();
    expect(registerSW).toHaveBeenCalledTimes(1);
    expect(options.immediate).toBe(true);
    expect(pwa.isOfflineReady()).toBe(false);
    options.onOfflineReady?.();
    expect(pwa.isOfflineReady()).toBe(true);
  });

  it('announces a waiting update and applies it only when asked', async () => {
    const pwa = await import('./pwa');
    pwa.initServiceWorker();
    const seen: (() => void)[] = [];
    pwa.onUpdateAvailable((apply) => seen.push(apply));
    options.onNeedRefresh?.();
    expect(seen).toHaveLength(1);
    expect(updateSW).not.toHaveBeenCalled();
    seen[0]();
    expect(updateSW).toHaveBeenCalledWith(true);
  });

  it('tells a screen that subscribes later about an update that is already waiting', async () => {
    const pwa = await import('./pwa');
    pwa.initServiceWorker();
    options.onNeedRefresh?.();
    const late = vi.fn();
    const unsubscribe = pwa.onUpdateAvailable(late);
    expect(late).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it('別のタブが更新したとき、この画面を勝手に再読み込みせず、更新の案内を出す', async () => {
    // vite-plugin-pwa (workbox-window) は、待機中の更新を知った全タブを controllerchange で再読み込みする。
    const reload = vi.fn();
    registerSW.mockImplementation((given) => {
      options = given;
      navigator.serviceWorker.addEventListener('controllerchange', reload);
      return updateSW;
    });
    const pwa = await import('./pwa');
    pwa.initServiceWorker();
    const seen: (() => void)[] = [];
    pwa.onUpdateAvailable((apply) => seen.push(apply));
    options.onNeedRefresh?.();
    navigator.serviceWorker.dispatchEvent(new Event('controllerchange'));
    expect(reload).not.toHaveBeenCalled();
    // もう待機中の版はないので、案内のボタンは再読み込みに替わる。
    expect(seen).toHaveLength(2);
    expect(updateSW).not.toHaveBeenCalled();
  });

  it('この画面で更新を選んだときは、新しい版に切り替わったら再読み込みする', async () => {
    const reload = vi.fn();
    registerSW.mockImplementation((given) => {
      options = given;
      navigator.serviceWorker.addEventListener('controllerchange', reload);
      return updateSW;
    });
    const pwa = await import('./pwa');
    pwa.initServiceWorker();
    let apply = (): void => undefined;
    pwa.onUpdateAvailable((next) => (apply = next));
    options.onNeedRefresh?.();
    apply();
    navigator.serviceWorker.dispatchEvent(new Event('controllerchange'));
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
