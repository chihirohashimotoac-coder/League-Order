import { ARRANGE_ENGINE_URL, ARRANGE_ENGINE_VERSION_URL, ARRANGE_ORIGIN } from './config';

/**
 * The client of 01 Arrangement Support's engine (protocol v1, docs/ARRANGE_INTEGRATION.md).
 *
 * The engine page (`engine.html`) is loaded into a hidden iframe the first time something asks
 * for it — never at start-up — and kept while it is the published one. Messages are only read
 * from that iframe's window and its exact origin, and only sent to that origin (never `'*'`).
 *
 * - Before each request, what 01 Arrangement Support has published (`engine-version.json`, its
 *   build's commit) is read again (at most once a minute, revalidated past the HTTP cache). An
 *   engine loaded for an older commit is replaced: requests already on it finish there, the next
 *   ones go to `engine.html?v=<commit>`. Offline, the engine at hand is used and the answer says
 *   that it could not be checked. League Order is not rebuilt for a new 01 Arrangement Support.
 * - `ready` within `READY_TIMEOUT_MS`, or the connection fails (and is dropped, so a later call
 *   tries again). An engine that does not speak protocol v1 is a version mismatch.
 * - Every request has its own timeout; a request already on its way with the same id is shared,
 *   not sent twice. An answer must come from the engine that was asked (the same version).
 * - Nothing here throws into the caller's render: failures are `EngineError`s for the caller to
 *   show as "not available", and League Order's own screens keep working.
 */

export const PROTOCOL = 'oas-engine';
export const PROTOCOL_VERSION = 1;
export const READY_TIMEOUT_MS = 15_000;
export const REQUEST_TIMEOUT_MS = 15_000;
/** How long what 01 Arrangement Support published is trusted before it is read again. */
export const PUBLISHED_CHECK_MS = 60_000;
const PUBLISHED_TIMEOUT_MS = 5_000;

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
  /** The commit of the engine that answered `ready` (compared with the published one). */
  loadedFor: string;
  /** Replaced by a newer engine: closed once its last request is answered. */
  retiring: boolean;
  send: (message: Rec) => void;
  waiters: Map<string, (answer: Rec | EngineError) => void>;
}

/** What 01 Arrangement Support has published (`engine-version.json`). */
interface Published {
  commit: string;
  supportedVersions: number[];
}

let connecting: Promise<Connection> | null = null;
/** The connection `connecting` resolved to, so a late timeout never drops a newer one. */
let current: Connection | null = null;
const inFlight = new Map<string, Promise<{ data: Rec; engine: EngineInfo; latest: boolean }>>();
let published: { at: number; value: Promise<Published | null> } | null = null;

async function readPublished(): Promise<Published | null> {
  if (typeof fetch !== 'function') return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PUBLISHED_TIMEOUT_MS);
  try {
    // `no-cache`: revalidated with the server even when the HTTP cache holds a copy. A public
    // static file: no cookies, nothing about the user is sent.
    const response = await fetch(ARRANGE_ENGINE_VERSION_URL, { cache: 'no-cache', credentials: 'omit', signal: controller.signal });
    if (!response.ok) return null;
    const body: unknown = await response.json();
    if (!isRec(body) || body.protocol !== PROTOCOL || typeof body.commit !== 'string' || !body.commit || body.commit.length > 64 || !Array.isArray(body.supportedVersions)) return null;
    return { commit: body.commit, supportedVersions: body.supportedVersions.filter((version): version is number => Number.isInteger(version)) };
  } catch {
    return null; // offline, blocked or not published yet (an older 01 Arrangement Support)
  } finally {
    clearTimeout(timer);
  }
}

/** What 01 Arrangement Support has published, read again after `PUBLISHED_CHECK_MS`. `null`: unknown. */
function publishedEngine(): Promise<Published | null> {
  const now = Date.now();
  if (!published || now - published.at >= PUBLISHED_CHECK_MS) published = { at: now, value: readPublished() };
  return published.value;
}

function drop(connection: Connection): void {
  connection.close();
  if (current === connection) {
    current = null;
    connecting = null;
  }
}

/** A newer engine is published: the next request loads it; this one closes when its requests are answered. */
function retire(connection: Connection): void {
  if (current === connection) {
    current = null;
    connecting = null;
  }
  if (connection.waiters.size === 0) connection.close();
  else connection.retiring = true;
}

function connect(latest: Published | null): Promise<Connection> {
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
    // The commit in the address passes the HTTP cache by a page published before it.
    frame.src = latest ? `${ARRANGE_ENGINE_URL}?v=${encodeURIComponent(latest.commit)}` : ARRANGE_ENGINE_URL;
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
        // The commit the engine names, not the one asked for: a service worker that answered from
        // its cache (a slow network) hands back an older one, loaded again on the next request.
        current = { close, engine, loadedFor: engine.commit, retiring: false, send, waiters };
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

const sameEngine = (a: EngineInfo, b: EngineInfo): boolean => a.appVersion === b.appVersion && a.commit === b.commit && a.protocolVersion === b.protocolVersion;

/**
 * Sends one request and waits for its answer (`result` / `standard-routes`), or an `EngineError`.
 * The same `requestId` while one is on its way returns the same promise. `latest` says whether
 * the engine that answered is the one 01 Arrangement Support has published (checked just now).
 */
export function requestEngine(type: 'evaluate-rounds' | 'standard-routes', requestId: string, body: Rec = {}): Promise<{ data: Rec; engine: EngineInfo; latest: boolean }> {
  const shared = inFlight.get(requestId);
  if (shared) return shared;
  const answerType = type === 'evaluate-rounds' ? 'result' : 'standard-routes';
  const pending = publishedEngine().then(async (latest) => {
    if (latest && !latest.supportedVersions.includes(PROTOCOL_VERSION)) {
      throw new EngineError('UNSUPPORTED_VERSION', '公開中の 01 Arrangement Support がこの版の League Order に対応していません。');
    }
    if (current && latest && current.loadedFor !== latest.commit) retire(current);
    const connection = await connect(latest);
    const data = await new Promise<Rec>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        connection.waiters.delete(requestId);
        // A silent engine (reloaded, crashed) is dropped: the next call loads it afresh.
        drop(connection);
        reject(new EngineError('TIMEOUT', '評価エンジンから応答がありませんでした。'));
      }, REQUEST_TIMEOUT_MS);
      connection.waiters.set(requestId, (answer) => {
        window.clearTimeout(timer);
        connection.waiters.delete(requestId);
        if (connection.retiring && connection.waiters.size === 0) connection.close();
        if (answer instanceof EngineError) reject(answer);
        else if (answer.type === 'error') {
          const code = answer.code === 'UNSUPPORTED_VERSION' ? 'UNSUPPORTED_VERSION' : 'ENGINE_ERROR';
          reject(new EngineError(code, typeof answer.message === 'string' ? answer.message : '評価エンジンがエラーを返しました。'));
        } else if (answer.type !== answerType || answer.version !== PROTOCOL_VERSION) {
          reject(new EngineError('BAD_RESPONSE', '評価エンジンの応答を読めません。'));
        } else resolve(answer);
      });
      connection.send({ ...body, protocol: PROTOCOL, version: PROTOCOL_VERSION, type, requestId });
    });
    const engine = parseEngineInfo(data.engine);
    // An answer names the engine that made it: it must be the one that was asked.
    if (!engine || !sameEngine(engine, connection.engine)) throw new EngineError('BAD_RESPONSE', '評価エンジンの応答を読めません。');
    return { data, engine, latest: latest !== null && engine.commit === latest.commit };
  });
  inFlight.set(requestId, pending);
  const clear = (): void => void inFlight.delete(requestId);
  pending.then(clear, clear);
  return pending;
}

/** For tests: forget the connection (the iframe is removed). */
export function resetEngineForTests(): void {
  if (current) drop(current);
  connecting = null;
  inFlight.clear();
  published = null;
}
