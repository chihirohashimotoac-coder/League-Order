import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ArrangePage, { SLOW_LOAD_MS } from './ArrangePage';

/**
 * 01AS を独立オリジンに置いたとき (docs/ARRANGE_ISOLATION.md)。中の DOM は読めないので、起動とテーマは
 * 01AS からの通知だけで決める。通知はオリジン・送信元・形式がすべて合うものだけを使う。
 */
const ORIGIN = 'https://arrange.example';
vi.mock('./config', () => ({ ARRANGE_APP_URL: 'https://arrange.example/', ARRANGE_ORIGIN: 'https://arrange.example' }));

const READY = { protocol: 'oas-app', version: 1, type: 'ready', theme: { background: '#eef1f5', color: '#101418' } };
const frame = (): HTMLIFrameElement => screen.getByTestId('arrange-frame');
const waiting = (): boolean => document.querySelector('.arrange-loading') !== null;
const background = (): string => screen.getByTestId('arrange-page').style.getPropertyValue('--arrange-bg');
const post = (data: unknown, origin = ORIGIN, source: Window | null = frame().contentWindow): void =>
  act(() => void window.dispatchEvent(new MessageEvent('message', { data, origin, source })));

beforeEach(() => {
  vi.useFakeTimers();
  render(<ArrangePage onLeave={() => undefined} />);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('独立オリジンの 01AS', () => {
  it('ページが読めただけでは起動したとみなさず、起動の通知とテーマを受け取って表示する', () => {
    const sent = vi.spyOn(frame().contentWindow!, 'postMessage').mockImplementation(() => undefined);
    fireEvent.load(frame());
    expect(waiting()).toBe(true);
    // 先に起動していて通知を聞き逃したときのために、こちらからも呼びかける。宛先のオリジンを指定する。
    expect(sent).toHaveBeenCalledWith({ protocol: 'oas-app', version: 1, type: 'ping' }, ORIGIN);
    post(READY);
    expect(waiting()).toBe(false);
    expect(background()).toBe('#eef1f5');
    post({ ...READY, type: 'theme', theme: { background: '#0c1017', color: '#e7e9ec' } });
    expect(background()).toBe('#0c1017');
    act(() => void vi.advanceTimersByTime(SLOW_LOAD_MS * 2));
    expect(screen.queryByTestId('arrange-load-error')).toBeNull();
  });

  it('起動の通知がなければ、時間切れで理由と単体アプリへの経路を示す。遅れて届けば取り消す', () => {
    fireEvent.load(frame());
    act(() => void vi.advanceTimersByTime(SLOW_LOAD_MS));
    expect(screen.getByTestId('arrange-load-error')).toBeTruthy();
    expect(screen.getByRole('link', { name: /単体アプリで開く/ }).getAttribute('href')).toBe('https://arrange.example/');
    post(READY);
    expect(screen.queryByTestId('arrange-load-error')).toBeNull();
  });

  it('配色の通知だけでは起動したことにしない (配色は変える)', () => {
    fireEvent.load(frame());
    post({ ...READY, type: 'theme', theme: { background: '#0c1017', color: '#e7e9ec' } });
    expect(background()).toBe('#0c1017');
    expect(waiting()).toBe(true);
    act(() => void vi.advanceTimersByTime(SLOW_LOAD_MS));
    expect(screen.getByTestId('arrange-load-error')).toBeTruthy();
    post({ ...READY, type: 'theme' });
    expect(screen.getByTestId('arrange-load-error')).toBeTruthy();
    post(READY);
    expect(screen.queryByTestId('arrange-load-error')).toBeNull();
  });

  it.each<[string, unknown, string?, (() => Window | null)?]>([
    ['別のオリジン', READY, 'https://evil.example'],
    ['不透明なオリジン', READY, 'null'],
    ['別のフレーム', READY, ORIGIN, () => window],
    ['送信元なし', READY, ORIGIN, () => null],
    ['評価エンジンのプロトコル', { ...READY, protocol: 'oas-engine' }],
    ['対応していない版', { ...READY, version: 2 }],
    ['知らない種類', { ...READY, type: 'close' }],
    ['色でない値', { ...READY, theme: { background: 'url(https://evil.example/)', color: '#ffffff' } }],
    ['テーマなし', { protocol: 'oas-app', version: 1, type: 'ready' }],
    ['文字列', JSON.stringify(READY)],
    ['null', null],
  ])('%s のメッセージでは、状態もテーマも変えない', (_name, data, origin = ORIGIN, source = () => frame().contentWindow) => {
    fireEvent.load(frame());
    const before = background();
    post(data, origin, source());
    expect(waiting()).toBe(true);
    expect(background()).toBe(before);
  });
});
