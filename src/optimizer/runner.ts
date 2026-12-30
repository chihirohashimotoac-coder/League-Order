import type { GenerateResult, OrderInput } from '../domain/types';
import { generateOrder, type GenerateOptions } from './generateOrder';
import type { WorkerRequest, WorkerResponse } from './order.worker';

/**
 * Runs the optimizer off the main thread when the browser allows it.
 *
 * Falls back to a direct synchronous call when `Worker` is unavailable (older
 * WebViews, the test environment), so behaviour is identical either way — the worker is
 * purely a responsiveness measure, never a behavioural difference.
 */
export interface OrderRunner {
  readonly mode: 'worker' | 'sync';
  generate(input: OrderInput, options?: GenerateOptions): Promise<GenerateResult>;
  dispose(): void;
}

class SyncRunner implements OrderRunner {
  readonly mode = 'sync' as const;

  async generate(input: OrderInput, options: GenerateOptions = {}): Promise<GenerateResult> {
    // Yield once so the caller's loading state is painted before the main thread blocks.
    await new Promise((resolve) => setTimeout(resolve, 0));
    return generateOrder(input, options);
  }

  dispose(): void {
    /* nothing to release */
  }
}

interface PendingRequest {
  input: OrderInput;
  options: GenerateOptions;
  resolve: (result: GenerateResult) => void;
  reject: (error: Error) => void;
}

/**
 * 応答がないと判断するまでの時間。探索は設定の時間上限で終わるが、候補作り・格上対策案・解がないときの
 * 原因調べはその外にあり、遅い端末では数倍かかるので、長めに待つ。
 */
const responseLimitMs = (request: PendingRequest): number =>
  30_000 + 3 * (request.options.timeLimitMs ?? request.input.settings.timeLimitMs);

class WorkerRunner implements OrderRunner {
  readonly mode = 'worker' as const;
  private nextId = 1;
  private disposed = false;
  /** null: まだない、または応答がなくて止めた (次の要求で作り直す)。 */
  private worker: Worker | null = null;
  /** Worker を読み込めなかった。以後は同じスレッドで計算する。 */
  private fallback: SyncRunner | null = null;
  private watchdog: ReturnType<typeof setTimeout> | undefined;
  private readonly pending = new Map<number, PendingRequest>();

  constructor() {
    this.spawn();
  }

  private spawn(): Worker {
    const worker = new Worker(new URL('./order.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const entry = this.pending.get(event.data.id);
      if (!entry) return;
      this.pending.delete(event.data.id);
      this.watch();
      if (event.data.ok) entry.resolve(event.data.result);
      else entry.reject(new Error(event.data.error));
    };
    // 計算中の例外は Worker の中で応答に変わる。ここに届くのは、読み込みの失敗か Worker 自体の異常終了。
    worker.onerror = () => this.fallBack();
    worker.onmessageerror = () => this.fallBack();
    this.worker = worker;
    return worker;
  }

  /** Worker は要求を 1 件ずつ処理するので、先頭の要求だけを計る。 */
  private watch(): void {
    clearTimeout(this.watchdog);
    const [head] = this.pending.values();
    if (!head) return;
    this.watchdog = setTimeout(
      () => this.stop(new Error('計算の応答がありませんでした。もう一度お試しください。')),
      responseLimitMs(head),
    );
  }

  /** Worker を止めて、待っている要求を取り出す。 */
  private release(): PendingRequest[] {
    clearTimeout(this.watchdog);
    this.worker?.terminate();
    this.worker = null;
    const waiting = [...this.pending.values()];
    this.pending.clear();
    return waiting;
  }

  private stop(error: Error): void {
    for (const entry of this.release()) entry.reject(error);
  }

  private fallBack(): void {
    if (this.disposed) return;
    const runner = (this.fallback ??= new SyncRunner());
    for (const entry of this.release()) runner.generate(entry.input, entry.options).then(entry.resolve, entry.reject);
  }

  async generate(input: OrderInput, options: GenerateOptions = {}): Promise<GenerateResult> {
    if (this.disposed) throw new Error('生成は終了しています。');
    if (this.fallback) return this.fallback.generate(input, options);
    const worker = this.worker ?? this.spawn();
    const id = this.nextId;
    this.nextId += 1;
    const request: WorkerRequest = { id, input, options };
    worker.postMessage(request);
    return new Promise<GenerateResult>((resolve, reject) => {
      this.pending.set(id, { input, options, resolve, reject });
      if (this.pending.size === 1) this.watch();
    });
  }

  dispose(): void {
    this.disposed = true;
    this.stop(new Error('画面を離れたため、生成を中止しました。'));
  }
}

export function createRunner(): OrderRunner {
  if (typeof Worker === 'undefined') return new SyncRunner();
  try {
    return new WorkerRunner();
  } catch {
    return new SyncRunner();
  }
}
