import { afterEach, describe, expect, it, vi } from 'vitest';
import { ARRANGE_ORIGIN } from './config';
import { EngineError, READY_TIMEOUT_MS, REQUEST_TIMEOUT_MS, dropEngine, dropIdleEngine, engineGeneration, requestEngine, resetEngineForTests } from './engineClient';

const ENGINE = { name: '01ArrangementSupport', appVersion: 'v1.8.0', commit: 'abc', protocolVersion: 1 };

/** The hidden engine iframe, with what League Order sends to it and a way to answer. */
function engineFrame() {
  const frame = document.querySelector<HTMLIFrameElement>('iframe.arrange-engine-frame');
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

afterEach(() => {
  resetEngineForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('engine client (01 Arrangement Support protocol v1)', () => {
  it('loads the engine only when asked, sends to its exact origin and reads only its answers', async () => {
    expect(document.querySelector('iframe.arrange-engine-frame')).toBeNull();
    const pending = requestEngine('evaluate-rounds', 'r1', { rules: { out: 'double', bull: 'separate' }, rounds: [] });
    const { sent, reply } = engineFrame();
    reply({ protocol: 'oas-engine', type: 'ready', engine: ENGINE, supportedVersions: [1] });
    await flush();
    expect(sent).toHaveLength(1);
    expect(sent[0].origin).toBe(ARRANGE_ORIGIN);
    expect(sent[0].message).toMatchObject({ protocol: 'oas-engine', version: 1, type: 'evaluate-rounds', requestId: 'r1' });
    // Another origin, or another window, is ignored.
    reply({ protocol: 'oas-engine', version: 1, type: 'result', requestId: 'r1', engine: ENGINE, rounds: ['forged'] }, 'https://evil.example');
    reply({ protocol: 'oas-engine', version: 1, type: 'result', requestId: 'r1', engine: ENGINE, rounds: ['forged'] }, ARRANGE_ORIGIN, window);
    reply({ protocol: 'oas-engine', version: 1, type: 'result', requestId: 'r1', engine: ENGINE, rounds: [] });
    const { data, engine } = await pending;
    expect(data.rounds).toEqual([]);
    expect(engine.appVersion).toBe('v1.8.0');
  });

  it('shares a request already on its way instead of sending it twice', async () => {
    const a = requestEngine('standard-routes', 'same');
    const b = requestEngine('standard-routes', 'same');
    const { sent, reply } = engineFrame();
    reply({ protocol: 'oas-engine', type: 'ready', engine: ENGINE, supportedVersions: [1] });
    await flush();
    expect(sent).toHaveLength(1);
    reply({ protocol: 'oas-engine', version: 1, type: 'standard-routes', requestId: 'same', engine: ENGINE, table: {} });
    expect((await a).data).toBe((await b).data);
  });

  it('reports an engine without protocol v1 as a version mismatch', async () => {
    const pending = requestEngine('standard-routes', 'v');
    engineFrame().reply({ protocol: 'oas-engine', type: 'ready', engine: { ...ENGINE, protocolVersion: 2 }, supportedVersions: [2] });
    await expect(pending).rejects.toMatchObject({ code: 'UNSUPPORTED_VERSION' });
    expect(document.querySelector('iframe.arrange-engine-frame')).toBeNull();
  });

  it('turns an error answer into an EngineError', async () => {
    const pending = requestEngine('evaluate-rounds', 'e');
    const { reply } = engineFrame();
    reply({ protocol: 'oas-engine', type: 'ready', engine: ENGINE, supportedVersions: [1] });
    await flush();
    reply({ protocol: 'oas-engine', type: 'error', requestId: 'e', code: 'INVALID_MESSAGE', message: 'bad', engine: ENGINE });
    await expect(pending).rejects.toBeInstanceOf(EngineError);
  });

  it('times out without ready, and without an answer drops the engine so the next call reloads it', async () => {
    vi.useFakeTimers();
    const silent = requestEngine('standard-routes', 't1');
    engineFrame();
    const check = expect(silent).rejects.toMatchObject({ code: 'TIMEOUT' });
    await vi.advanceTimersByTimeAsync(READY_TIMEOUT_MS);
    await check;
    expect(document.querySelector('iframe.arrange-engine-frame')).toBeNull();

    const unanswered = requestEngine('standard-routes', 't2');
    engineFrame().reply({ protocol: 'oas-engine', type: 'ready', engine: ENGINE, supportedVersions: [1] });
    const check2 = expect(unanswered).rejects.toMatchObject({ code: 'TIMEOUT' });
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    await check2;
    expect(document.querySelector('iframe.arrange-engine-frame')).toBeNull();
  });

  it('rejects an answer of the wrong type or version for the request', async () => {
    const pending = requestEngine('evaluate-rounds', 'w');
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

  it('a dropped engine fails every request still waiting, and the next request loads it afresh', async () => {
    const a = requestEngine('evaluate-rounds', 'a');
    const b = requestEngine('evaluate-rounds', 'b');
    const first = engineFrame();
    first.reply({ protocol: 'oas-engine', type: 'ready', engine: ENGINE, supportedVersions: [1] });
    await flush();
    const before = engineGeneration();
    dropIdleEngine(); // requests are waiting: kept
    expect(engineGeneration()).toBe(before);
    dropEngine();
    await expect(a).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    await expect(b).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    expect(engineGeneration()).toBe(before + 1);
    expect(document.querySelector('iframe.arrange-engine-frame')).toBeNull();
    void requestEngine('standard-routes', 'c').catch(() => undefined);
    expect(engineFrame().frame).not.toBe(first.frame);
  });
});
