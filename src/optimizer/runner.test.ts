import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { games, orderInput, sampleRoster } from '../test/factories';
import { generateOrder } from './generateOrder';
import { createRunner } from './runner';
import type { WorkerRequest } from './order.worker';

/** 応答を手で決められる Worker。ブラウザーと同じく、読み込みの失敗は後から error イベントで届く。 */
class FakeWorker {
  static all: FakeWorker[] = [];
  static onCreate: (worker: FakeWorker) => void = () => undefined;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { message?: string; preventDefault?: () => void }) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  terminated = false;
  received: WorkerRequest[] = [];
  constructor() {
    FakeWorker.all.push(this);
    FakeWorker.onCreate(this);
  }
  postMessage(request: WorkerRequest): void {
    this.received.push(request);
  }
  terminate(): void {
    this.terminated = true;
  }
  answer(index = 0): void {
    const { id, input, options } = this.received[index];
    this.onmessage?.({ data: { id, ok: true, result: generateOrder(input, options) } });
  }
}

const INPUT = orderInput(sampleRoster(), games([{ id: 'g1', name: 'Singles', kinds: ['SINGLES'], playerCount: 1 }]), {
  settings: { timeLimitMs: 100 },
});
const FAST = { candidateCount: 1 };

/** 決着しない Promise で止まらないように、決着の種類だけを見る。 */
const settled = (promise: Promise<unknown>): Promise<string> =>
  Promise.race([
    promise.then(
      () => 'resolved',
      (error: Error) => `rejected: ${error.message}`,
    ),
    new Promise<string>((resolve) => setTimeout(() => resolve('pending'), 400)),
  ]);

beforeEach(() => {
  FakeWorker.all = [];
  FakeWorker.onCreate = () => undefined;
  vi.stubGlobal('Worker', FakeWorker);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('オーダー生成の Worker', () => {
  it('Worker を読み込めなければ、待っている要求も次の要求も、同じ画面の中で計算して返す', async () => {
    const runner = createRunner();
    const first = runner.generate(INPUT, FAST);
    FakeWorker.all[0].onerror?.({ message: 'Failed to fetch module' });
    expect(await settled(first)).toBe('resolved');

    expect(await settled(runner.generate(INPUT, FAST))).toBe('resolved');
    expect(FakeWorker.all).toHaveLength(1);
    expect(FakeWorker.all[0].terminated).toBe(true);
    expect(FakeWorker.all[0].received).toHaveLength(1);
  });

  it('要求の前に読み込みが失敗していても、最初の要求が止まらない', async () => {
    const runner = createRunner();
    FakeWorker.all[0].onerror?.({ message: 'Failed to fetch module' });
    expect(await settled(runner.generate(INPUT, FAST))).toBe('resolved');
  });

  it('応答がなければ理由を示して終わり、次の要求は新しい Worker で計算する', async () => {
    vi.useFakeTimers();
    const runner = createRunner();
    const outcome = runner.generate(INPUT, FAST).then(
      () => 'resolved',
      (error: Error) => error.message,
    );
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(await Promise.race([outcome, Promise.resolve('pending')])).toContain('応答がありません');
    expect(FakeWorker.all[0].terminated).toBe(true);
    vi.useRealTimers();

    const second = runner.generate(INPUT, FAST);
    expect(FakeWorker.all).toHaveLength(2);
    FakeWorker.all[1].answer();
    expect(await settled(second)).toBe('resolved');
  });

  it('前の要求の計算が長引いても、後の要求を応答なしと数え始めない', async () => {
    vi.useFakeTimers();
    const runner = createRunner();
    const slow = { ...INPUT, settings: { ...INPUT.settings, timeLimitMs: 60_000 } };
    const first = settledLater(runner.generate(slow));
    await vi.advanceTimersByTimeAsync(5_000);
    const second = settledLater(runner.generate(INPUT, FAST));
    await vi.advanceTimersByTimeAsync(55_000);
    expect(second.state).toBe('pending');
    FakeWorker.all[0].answer(1);
    vi.useRealTimers();
    runner.dispose();
    await first.done;
  });

  it('破棄すると、待っている要求は拒否され、以後の要求も Worker へ送らない', async () => {
    const runner = createRunner();
    const pending = runner.generate(INPUT, FAST);
    runner.dispose();
    expect(await settled(pending)).toMatch(/^rejected: /);
    expect(await settled(runner.generate(INPUT, FAST))).toMatch(/^rejected: /);
    expect(FakeWorker.all[0].received).toHaveLength(1);
  });
});

function settledLater(promise: Promise<unknown>): { state: string; done: Promise<void> } {
  const entry = { state: 'pending', done: Promise.resolve() };
  entry.done = promise.then(
    () => void (entry.state = 'resolved'),
    () => void (entry.state = 'rejected'),
  );
  return entry;
}
