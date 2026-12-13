import { ARRANGE_ENGINE_URL, ARRANGE_ORIGIN } from './config';

/**
 * The client of 01 Arrangement Support's engine (protocol v1, docs/ARRANGE_INTEGRATION.md).
 *
 * The engine page (`engine.html`) is loaded into a hidden iframe the first time something asks
 * for it — never at start-up — and kept for the session. Messages are only read from that
 * iframe's window and its exact origin, and only sent to that origin (never `'*'`).
 *
 * - `ready` within `READY_TIMEOUT_MS`, or the connection fails (and is dropped, so a later call
 *   tries again). An engine that does not speak protocol v1 is a version mismatch.
 * - Every request has its own timeout; a request already on its way with the same id is shared,
 *   not sent twice.
 * - Nothing here throws into the caller's render: failures are `EngineError`s for the caller to
 *   show as "not available", and League Order's own screens keep working.
 */

export const PROTOCOL = 'oas-engine';
export const PROTOCOL_VERSION = 1;
export const READY_TIMEOUT_MS = 15_000;
export const REQUEST_TIMEOUT_MS = 15_000;

export type EngineErrorCode = 'TIMEOUT' | 'UNSUPPORTED_VERSION' | 'BAD_RESPONSE' | 'ENGINE_ERROR' | 'UNAVAILABLE';

export class EngineError extends Error {
  constructor(
    readonly code: EngineErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'EngineError';
  }
}

export interface EngineInfo {
  appVersion: string;
  commit: string;
  protocolVersion: number;
}

type Rec = Record<string, unknown>;
const isRec = (value: unknown): value is Rec => typeof value === 'object' && value !== null && !Array.isArray(value);

export function parseEngineInfo(value: unknown): EngineInfo | null {
  if (!isRec(value) || typeof value.appVersion !== 'string' || typeof value.commit !== 'string' || typeof value.protocolVersion !== 'number') return null;
  return { appVersion: value.appVersion, commit: value.commit, protocolVersion: value.protocolVersion };
}

interface Connection {
  /** Removes the iframe and its listener; every request still waiting on it fails at once. */
  close: () => void;
  engine: EngineInfo;
  send: (message: Rec) => void;
  waiters: Map<string, (answer: Rec | EngineError) => void>;
}

let connecting: Promise<Connection> | null = null;
/** The connection `connecting` resolved to, so a late timeout never drops a newer one. */
let current: Connection | null = null;
const inFlight = new Map<string, Promise<Rec>>();
/** Goes up each time the engine is dropped: answers kept from an older engine are not reused. */
let generation = 0;

export const engineGeneration = (): number => generation;

function drop(connection: Connection): void {
  connection.close();
  if (current === connection) {
    current = null;
    connecting = null;
    generation += 1;
  }
}

/**
 * Drops the engine (if loaded), so the next request loads `engine.html` afresh — the published
 * version of 01 Arrangement Support, after an update.
 */
export function dropEngine(): void {
  if (current) drop(current);
}

/** `dropEngine`, but only when no request is waiting: an evaluation on screen is never cut off. */
export function dropIdleEngine(): void {
  if (inFlight.size === 0) dropEngine();
}

function connect(): Promise<Connection> {
  if (connecting) return connecting;
  connecting = new Promise<Connection>((resolve, reject) => {
    if (typeof document === 'undefined') {
      reject(new EngineError('UNAVAILABLE', 'この環境では評価エンジンを使えません。'));
      return;
    }
    const frame = document.createElement('iframe');
    frame.title = '01 Arrangement Support 評価エンジン';
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.className = 'arrange-engine-frame';
    frame.src = ARRANGE_ENGINE_URL;
    const waiters = new Map<string, (answer: Rec | EngineError) => void>();
    let settled = false;
    const send = (message: Rec): void => frame.contentWindow?.postMessage(message, ARRANGE_ORIGIN);
    const close = (): void => {
      window.removeEventListener('message', onMessage);
      frame.remove();
      const waiting = [...waiters.values()];
      waiters.clear();
      for (const waiter of waiting) waiter(new EngineError('UNAVAILABLE', '評価エンジンを読み込み直しました。もう一度お試しください。'));
    };
    const fail = (error: EngineError): void => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      close();
      connecting = null;
      reject(error);
    };
    const onMessage = (event: MessageEvent): void => {
      if (event.origin !== ARRANGE_ORIGIN || event.source !== frame.contentWindow) return;
      const data: unknown = event.data;
      if (!isRec(data) || data.protocol !== PROTOCOL) return;
      if (data.type === 'ready') {
        if (settled) return;
        const engine = parseEngineInfo(data.engine);
        const versions = Array.isArray(data.supportedVersions) ? data.supportedVersions : [];
        if (!engine) return fail(new EngineError('BAD_RESPONSE', '評価エンジンの応答を読めません。'));
        if (!versions.includes(PROTOCOL_VERSION)) {
          return fail(new EngineError('UNSUPPORTED_VERSION', `評価エンジン (${engine.appVersion}) がこの版の League Order に対応していません。`));
        }
        settled = true;
        window.clearTimeout(timer);
        current = { close, engine, send, waiters };
        resolve(current);
        return;
      }
      const requestId = typeof data.requestId === 'string' ? data.requestId : null;
      if (requestId) waiters.get(requestId)?.(data);
    };
    const timer = window.setTimeout(
      () => fail(new EngineError('TIMEOUT', '評価エンジンを準備できませんでした。オフラインか、01 Arrangement Support の更新が必要な可能性があります。')),
      READY_TIMEOUT_MS,
    );
    window.addEventListener('message', onMessage);
    // The engine announces itself on start; a ping covers a page that loaded before we listened.
    frame.addEventListener('load', () => send({ protocol: PROTOCOL, version: PROTOCOL_VERSION, type: 'ping' }));
    document.body.appendChild(frame);
  });
  return connecting;
}

/**
 * Sends one request and waits for its answer (`result` / `standard-routes`), or an `EngineError`.
 * The same `requestId` while one is on its way returns the same promise.
 */
export function requestEngine(type: 'evaluate-rounds' | 'standard-routes', requestId: string, body: Rec = {}): Promise<{ data: Rec; engine: EngineInfo }> {
  const answerType = type === 'evaluate-rounds' ? 'result' : 'standard-routes';
  const shared = inFlight.get(requestId);
  const pending =
    shared ??
    connect().then(
      (connection) =>
        new Promise<Rec>((resolve, reject) => {
          const timer = window.setTimeout(() => {
            connection.waiters.delete(requestId);
            // A silent engine (reloaded, crashed) is dropped: the next call loads it afresh.
            drop(connection);
            reject(new EngineError('TIMEOUT', '評価エンジンから応答がありませんでした。'));
          }, REQUEST_TIMEOUT_MS);
          connection.waiters.set(requestId, (data) => {
            window.clearTimeout(timer);
            connection.waiters.delete(requestId);
            if (data instanceof EngineError) reject(data);
            else if (data.type === 'error') {
              const code = data.code === 'UNSUPPORTED_VERSION' ? 'UNSUPPORTED_VERSION' : 'ENGINE_ERROR';
              reject(new EngineError(code, typeof data.message === 'string' ? data.message : '評価エンジンがエラーを返しました。'));
            } else if (data.type !== answerType || data.version !== PROTOCOL_VERSION) {
              reject(new EngineError('BAD_RESPONSE', '評価エンジンの応答を読めません。'));
            } else resolve(data);
          });
          connection.send({ ...body, protocol: PROTOCOL, version: PROTOCOL_VERSION, type, requestId });
        }),
    );
  if (!shared) {
    inFlight.set(requestId, pending);
    const clear = (): void => void inFlight.delete(requestId);
    pending.then(clear, clear);
  }
  return pending.then((data) => {
    const engine = parseEngineInfo(data.engine);
    if (!engine) throw new EngineError('BAD_RESPONSE', '評価エンジンの応答を読めません。');
    return { data, engine };
  });
}

/** For tests: forget the connection (the iframe is removed). */
export function resetEngineForTests(): void {
  dropEngine();
  connecting = null;
  inFlight.clear();
}
