import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ARRANGE_ENGINE_VERSION_URL, ARRANGE_ORIGIN } from './config';
import { EngineError, PUBLISHED_CHECK_MS, READY_TIMEOUT_MS, REQUEST_TIMEOUT_MS, requestEngine, resetEngineForTests } from './engineClient';

const ENGINE = { name: '01ArrangementSupport', appVersion: 'v1.8.0', commit: 'abc', protocolVersion: 1 };

/** The hidden engine iframe, with what League Order sends to it and a way to answer. */
function engineFrame(index = 0) {
  const frame = document.querySelectorAll<HTMLIFrameElement>('iframe.arrange-engine-frame')[index];
  if (!frame?.contentWindow) throw new Error('no engine frame');
  const sent: { message: Record<string, unknown>; origin: string }[] = [];
  vi.spyOn(frame.contentWindow, 'postMessage').mockImplementation(((message: Record<string, unknown>, origin: string) => {
    sent.push({ message, origin });
  }) as typeof window.postMessage);
  const reply = (data: unknown, origin = ARRANGE_ORIGIN, source: Window | null = frame.contentWindow): void => {
    window.dispatchEvent(new MessageEvent('message', { data, origin, source }));
  };
  return { frame, sent, reply };
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** What 01 Arrangement Support has published (`engine-version.json`); `null` = not reachable. */
let published: Record<string, unknown> | null = { protocol: 'oas-engine', appVersion: 'v1.8.0', commit: 'abc', supportedVersions: [1] };
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  expect(url).toBe(ARRANGE_ENGINE_VERSION_URL);
  expect(init?.cache).toBe('no-cache');
  if (!published) throw new TypeError('Failed to fetch');
  return new Response(JSON.stringify(published), { status: 200 });
});

beforeEach(() => {
  published = { protocol: 'oas-engine', appVersion: 'v1.8.0', commit: 'abc', supportedVersions: [1] };
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetEngineForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('engine client (01 Arrangement Support protocol v1)', () => {
  it('loads the engine only when asked, sends to its exact origin and reads only its answers', async () => {
    expect(document.querySelector('iframe.arrange-engine-frame')).toBeNull();
    const pending = requestEngine('evaluate-rounds', 'r1', { rules: { out: 'double', bull: 'separate' }, rounds: [] });
    await flush();
    const { frame, sent, reply } = engineFrame();
    // The published commit is in the address: the HTTP cache cannot hand back an older page.
    expect(frame.src).toMatch(/engine\.html\?v=abc$/u);
    reply({ protocol: 'oas-engine', type: 'ready', engine: ENGINE, supportedVersions: [1] });
    await flush();
    expect(sent).toHaveLength(1);
    expect(sent[0].origin).toBe(ARRANGE_ORIGIN);
    expect(sent[0].message).toMatchObject({ protocol: 'oas-engine', version: 1, type: 'evaluate-rounds', requestId: 'r1' });
    // Another origin, or another window, is ignored.
    reply({ protocol: 'oas-engine', version: 1, type: 'result', requestId: 'r1', engine: ENGINE, rounds: ['forged'] }, 'https://evil.example');
    reply({ protocol: 'oas-engine', version: 1, type: 'result', requestId: 'r1', engine: ENGINE, rounds: ['forged'] }, ARRANGE_ORIGIN, window);
    reply({ protocol: 'oas-engine', version: 1, type: 'result', requestId: 'r1', engine: ENGINE, rounds: [] });
    const { data, engine, latest } = await pending;
    expect(data.rounds).toEqual([]);
    expect(engine.appVersion).toBe('v1.8.0');
    expect(latest).toBe(true);
  });

  it('別のオリジン・別のフレーム・別のプロトコルの起動通知では、つながらない', async () => {
    const pending = requestEngine('evaluate-rounds', 'forged-ready', { rounds: [] });
    await flush();
    const { sent, reply } = engineFrame();
    const ready = { protocol: 'oas-engine', type: 'ready', engine: ENGINE, supportedVersions: [1] };
    reply(ready, 'https://evil.example');
    reply(ready, 'null');
    reply(ready, ARRANGE_ORIGIN, window);
    reply({ ...ready, protocol: 'oas-app' });
    await flush();
    expect(sent).toEqual([]);
    reply(ready);
    await flush();
    expect(sent).toHaveLength(1);
    reply({ protocol: 'oas-engine', version: 1, type: 'result', requestId: 'forged-ready', engine: ENGINE, rounds: [] });
    await pending;
  });

  it('shares a request already on its way instead of sending it twice', async () => {
    const a = requestEngine('standard-routes', 'same');
    const b = requestEngine('standard-routes', 'same');
    await flush();
    const { sent, reply } = engineFrame();
    reply({ protocol: 'oas-engine', type: 'ready', engine: ENGINE, supportedVersions: [1] });
    await flush();
    expect(sent).toHaveLength(1);
    reply({ protocol: 'oas-engine', version: 1, type: 'standard-routes', requestId: 'same', engine: ENGINE, table: {} });
    expect((await a).data).toBe((await b).data);
  });

  it('reports an engine without protocol v1 as a version mismatch', async () => {
    const pending = requestEngine('standard-routes', 'v');
    await flush();
    engineFrame().reply({ protocol: 'oas-engine', type: 'ready', engine: { ...ENGINE, protocolVersion: 2 }, supportedVersions: [2] });
    await expect(pending).rejects.toMatchObject({ code: 'UNSUPPORTED_VERSION' });
    expect(document.querySelector('iframe.arrange-engine-frame')).toBeNull();
  });

  it('turns an error answer into an EngineError', async () => {
    const pending = requestEngine('evaluate-rounds', 'e');
    await flush();
    const { reply } = engineFrame();
    reply({ protocol: 'oas-engine', type: 'ready', engine: ENGINE, supportedVersions: [1] });
    await flush();
    reply({ protocol: 'oas-engine', type: 'error', requestId: 'e', code: 'INVALID_MESSAGE', message: 'bad', engine: ENGINE });
    await expect(pending).rejects.toBeInstanceOf(EngineError);
  });

  it('times out without ready, and without an answer drops the engine so the next call reloads it', async () => {
    vi.useFakeTimers();
    const silent = requestEngine('standard-routes', 't1');
    await vi.advanceTimersByTimeAsync(0);
    engineFrame();
    const check = expect(silent).rejects.toMatchObject({ code: 'TIMEOUT' });
    await vi.advanceTimersByTimeAsync(READY_TIMEOUT_MS);
    await check;
    expect(document.querySelector('iframe.arrange-engine-frame')).toBeNull();

    const unanswered = requestEngine('standard-routes', 't2');
    await vi.advanceTimersByTimeAsync(0);
    engineFrame().reply({ protocol: 'oas-engine', type: 'ready', engine: ENGINE, supportedVersions: [1] });
    const check2 = expect(unanswered).rejects.toMatchObject({ code: 'TIMEOUT' });
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    await check2;
    expect(document.querySelector('iframe.arrange-engine-frame')).toBeNull();
  });

  it('rejects an answer of the wrong type or version for the request', async () => {
    const pending = requestEngine('evaluate-rounds', 'w');
    await flush();
    const { reply } = engineFrame();
    reply({ protocol: 'oas-engine', type: 'ready', engine: ENGINE, supportedVersions: [1] });
    await flush();
    reply({ protocol: 'oas-engine', version: 1, type: 'standard-routes', requestId: 'w', engine: ENGINE, table: {} });
    await expect(pending).rejects.toMatchObject({ code: 'BAD_RESPONSE' });
    const other = requestEngine('evaluate-rounds', 'w2');
    await flush();
    reply({ protocol: 'oas-engine', version: 2, type: 'result', requestId: 'w2', engine: ENGINE, rounds: [] });
    await expect(other).rejects.toMatchObject({ code: 'BAD_RESPONSE' });
  });

  it('an answer must come from the engine that was asked', async () => {
    const pending = requestEngine('evaluate-rounds', 'x');
    await flush();
    const { reply } = engineFrame();
    reply({ protocol: 'oas-engine', type: 'ready', engine: ENGINE, supportedVersions: [1] });
    await flush();
    reply({ protocol: 'oas-engine', version: 1, type: 'result', requestId: 'x', engine: { ...ENGINE, commit: 'zzz' }, rounds: [] });
    await expect(pending).rejects.toMatchObject({ code: 'BAD_RESPONSE' });
  });

  it('a newly published 01 Arrangement Support replaces the engine; a request on the old one finishes there', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const old = requestEngine('evaluate-rounds', 'old');
    await flush();
    const first = engineFrame();
    first.reply({ protocol: 'oas-engine', type: 'ready', engine: ENGINE, supportedVersions: [1] });
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 01 Arrangement Support is published again (League Order is not rebuilt).
    published = { ...published, appVersion: 'v1.8.1', commit: 'def' };
    now.mockReturnValue(1_000_000 + PUBLISHED_CHECK_MS);
    const fresh = requestEngine('evaluate-rounds', 'fresh');
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const second = engineFrame(1);
    expect(second.frame.src).toMatch(/engine\.html\?v=def$/u);
    // The old engine is kept until its own request is answered, then removed.
    expect(first.frame.isConnected).toBe(true);
    first.reply({ protocol: 'oas-engine', version: 1, type: 'result', requestId: 'old', engine: ENGINE, rounds: [] });
    await expect(old).resolves.toMatchObject({ engine: { commit: 'abc' }, latest: true });
    expect(first.frame.isConnected).toBe(false);

    const NEW = { ...ENGINE, appVersion: 'v1.8.1', commit: 'def' };
    second.reply({ protocol: 'oas-engine', type: 'ready', engine: NEW, supportedVersions: [1] });
    await flush();
    second.reply({ protocol: 'oas-engine', version: 1, type: 'result', requestId: 'fresh', engine: NEW, rounds: [] });
    await expect(fresh).resolves.toMatchObject({ engine: { commit: 'def' }, latest: true });
    // Within a minute the published version is not read again.
    void requestEngine('standard-routes', 'again').catch(() => undefined);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('an older engine than the published one (a slow network, the service worker answered from its cache) is loaded again on the next request', async () => {
    published = { ...published, appVersion: 'v1.8.1', commit: 'def' };
    const stale = requestEngine('evaluate-rounds', 'stale');
    await flush();
    const first = engineFrame();
    expect(first.frame.src).toMatch(/engine\.html\?v=def$/u);
    first.reply({ protocol: 'oas-engine', type: 'ready', engine: ENGINE, supportedVersions: [1] });
    await flush();
    first.reply({ protocol: 'oas-engine', version: 1, type: 'result', requestId: 'stale', engine: ENGINE, rounds: [] });
    await expect(stale).resolves.toMatchObject({ engine: { commit: 'abc' }, latest: false });

    const retry = requestEngine('evaluate-rounds', 'retry');
    await flush();
    expect(first.frame.isConnected).toBe(false);
    const second = engineFrame();
    expect(second.frame.src).toMatch(/engine\.html\?v=def$/u);
    const NEW = { ...ENGINE, appVersion: 'v1.8.1', commit: 'def' };
    second.reply({ protocol: 'oas-engine', type: 'ready', engine: NEW, supportedVersions: [1] });
    await flush();
    second.reply({ protocol: 'oas-engine', version: 1, type: 'result', requestId: 'retry', engine: NEW, rounds: [] });
    await expect(retry).resolves.toMatchObject({ engine: { commit: 'def' }, latest: true });
  });

  it('offline, the engine at hand answers and says it could not be checked', async () => {
    published = null;
    const pending = requestEngine('evaluate-rounds', 'off');
    await flush();
    const { frame, reply } = engineFrame();
    expect(frame.src).toMatch(/engine\.html$/u);
    reply({ protocol: 'oas-engine', type: 'ready', engine: ENGINE, supportedVersions: [1] });
    await flush();
    reply({ protocol: 'oas-engine', version: 1, type: 'result', requestId: 'off', engine: ENGINE, rounds: [] });
    await expect(pending).resolves.toMatchObject({ latest: false });
  });

  it('a published version that does not speak protocol v1 is a version mismatch, without loading it', async () => {
    published = { ...published, supportedVersions: [2] };
    await expect(requestEngine('evaluate-rounds', 'v2')).rejects.toMatchObject({ code: 'UNSUPPORTED_VERSION' });
    expect(document.querySelector('iframe.arrange-engine-frame')).toBeNull();
  });
});
