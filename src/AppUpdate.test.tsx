import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IDBFactory } from 'fake-indexeddb';
import 'fake-indexeddb/auto';
import '@testing-library/jest-dom/vitest';
import { STORE_NAMES, openBackend, resetBackendCache } from './storage/db';
import { Repository } from './storage/repository';
import { TEAM_A, openScreen, renderApp, seed } from './test/appHarness';
import { generateOrder } from './optimizer/generateOrder';
import type { GenerateResult, OrderInput } from './domain/types';

/** アプリの更新と、データベースを開けないとき: 作業とデータを黙って失わない。 */

const pwa = vi.hoisted(() => ({ apply: vi.fn(), waiting: true }));
vi.mock('./pwa', () => ({
  onUpdateAvailable: (listener: (apply: () => void) => void) => {
    if (pwa.waiting) listener(pwa.apply);
    return () => undefined;
  },
  initServiceWorker: () => undefined,
}));

const runner = vi.hoisted(() => ({ pending: [] as { input: OrderInput; resolve: (result: GenerateResult) => void }[] }));
vi.mock('./optimizer/runner', () => ({
  createRunner: () => ({
    generate: (input: OrderInput) => new Promise<GenerateResult>((resolve) => void runner.pending.push({ input, resolve })),
    dispose: () => undefined,
  }),
}));

const DB = 'darts-league-order';
const opened: IDBDatabase[] = [];
/** 別のタブの接続。`upgrade` は、そのタブの版のアプリが行う移行。 */
function openRaw(version: number, upgrade: (db: IDBDatabase, tx: IDBTransaction) => void = () => undefined): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, version);
    request.onupgradeneeded = () => upgrade(request.result, request.transaction!);
    request.onsuccess = () => {
      opened.push(request.result);
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  });
}

type User = ReturnType<typeof userEvent.setup>;

beforeEach(() => {
  window.scrollTo = vi.fn() as never;
  globalThis.indexedDB = new IDBFactory();
  localStorage.clear();
  resetBackendCache();
  runner.pending.length = 0;
  pwa.apply.mockReset();
  pwa.waiting = true;
});
afterEach(() => {
  cleanup();
  for (const db of opened.splice(0)) db.close();
  vi.restoreAllMocks();
});

async function startGenerating(user: User): Promise<void> {
  await user.click(await screen.findByRole('button', { name: 'オーダーを作る' }));
  const generate = await screen.findByRole('button', { name: /オーダーを生成/ });
  await waitFor(() => expect(generate).toBeEnabled());
  await user.click(generate);
  await waitFor(() => expect(runner.pending).toHaveLength(1));
}

async function makeUnsavedOrder(user: User): Promise<void> {
  await startGenerating(user);
  const [request] = runner.pending;
  act(() => request.resolve(generateOrder(request.input)));
  await screen.findByRole('heading', { name: 'オーダー結果' });
}

const pressUpdate = (user: User) => user.click(screen.getByRole('button', { name: '更新' }));
const confirmation = (): Promise<HTMLElement> => screen.findByRole('dialog', { name: 'アプリを更新する' });
const storedOrders = async () => {
  resetBackendCache();
  return (await new Repository(await openBackend()).loadAll()).orders;
};

describe('新しい版への更新', () => {
  it('失うものがなければ、押したときだけ、そのまま更新する', async () => {
    await seed();
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole('button', { name: 'オーダーを作る' });
    expect(pwa.apply).not.toHaveBeenCalled();
    await pressUpdate(user);
    expect(pwa.apply).toHaveBeenCalledTimes(1);
  });

  it('未保存のオーダーがあれば失う範囲を示し、取りやめると残り、保存した後は更新できる', async () => {
    await seed();
    const user = userEvent.setup();
    renderApp();
    await makeUnsavedOrder(user);
    await pressUpdate(user);
    const dialog = await confirmation();
    expect(dialog).toHaveTextContent('保存していないオーダー');
    expect(pwa.apply).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'キャンセル' }));
    expect(screen.getByRole('heading', { name: 'オーダー結果' })).toBeInTheDocument();
    expect(pwa.apply).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: '下書きを保存' }));
    await waitFor(async () => expect(await storedOrders()).toHaveLength(1));
    await screen.findByText('履歴に保存しました');
    await pressUpdate(user);
    expect(pwa.apply).toHaveBeenCalledTimes(1);
  });

  it('生成中なら、そのことを示して確かめる。破棄を選べば更新する', async () => {
    await seed();
    const user = userEvent.setup();
    renderApp();
    await startGenerating(user);
    await pressUpdate(user);
    const dialog = await confirmation();
    expect(dialog).toHaveTextContent('生成中のオーダー');
    await user.click(within(dialog).getByRole('button', { name: '破棄して更新' }));
    expect(pwa.apply).toHaveBeenCalledTimes(1);
  });
});

describe('保存できない環境での更新', () => {
  it('このタブにしかないデータがすべて失われることを示す', async () => {
    vi.stubGlobal('indexedDB', undefined);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('no', 'SecurityError');
    });
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole('button', { name: 'サンプルで試す' }));
    await user.click(await screen.findByRole('button', { name: '更新' }));
    expect(within(await screen.findByRole('dialog', { name: 'アプリを更新する' })).getByText(/このタブにしかないすべてのデータ/u)).toBeInTheDocument();
    expect(pwa.apply).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

describe('データベースを開けないとき', () => {
  it('別のタブの古い接続を待つ間は案内を出し、閉じられたら同じデータで始まる', async () => {
    // v2 のアプリを開いたままのタブ (n01Cache がまだない)。
    await openRaw(2, (db) => {
      for (const store of STORE_NAMES) if (store !== 'n01Cache') db.createObjectStore(store, { keyPath: 'id' });
    });
    const old = opened[0];
    await new Promise<void>((resolve) => {
      const tx = old.transaction(['teams', 'settings'], 'readwrite');
      tx.objectStore('teams').put({ id: TEAM_A, name: '旧版のチーム', createdAt: 1 });
      tx.oncomplete = () => resolve();
    });

    renderApp();
    expect(await screen.findByText(/ほかのタブ.*閉じて/u)).toBeInTheDocument();
    // 空の状態で始めたように見せない。
    expect(screen.queryByRole('button', { name: /n01から作成|サンプル/u })).toBeNull();
    old.close();
    expect(await screen.findByRole('heading', { name: '旧版のチーム', level: 1 })).toBeInTheDocument();
  });

  it('この版より新しいデータベースなら、空の保存先で始めず、データに触れないまま理由と再試行を示す', async () => {
    await seed();
    (await openRaw(99)).close();
    renderApp();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('新しいバージョン');
    expect(alert).toHaveTextContent('データは変更していません');
    expect(screen.queryByRole('button', { name: /n01から作成|サンプル/u })).toBeNull();
    expect(localStorage.getItem('darts-league-order:teams')).toBeNull();
    // 新しい版は、案内のボタンから適用できる。
    await userEvent.setup().click(within(alert).getByRole('button', { name: '更新' }));
    expect(pwa.apply).toHaveBeenCalledTimes(1);
  });

  it('一時的に開けなかっただけなら、再試行で同じデータを開ける', async () => {
    await seed();
    const open = indexedDB.open.bind(indexedDB);
    const spy = vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      const request = {} as IDBOpenDBRequest;
      setTimeout(() => {
        Object.defineProperty(request, 'error', { value: new DOMException('disk', 'UnknownError') });
        request.onerror?.(new Event('error'));
      });
      return request;
    });
    renderApp();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('開けませんでした');
    spy.mockImplementation(open);
    await userEvent.setup().click(within(alert).getByRole('button', { name: '再試行' }));
    expect(await screen.findByRole('heading', { name: 'チームA', level: 1 })).toBeInTheDocument();
  });
});

describe('別のタブが新しい版でデータベースを開こうとしたとき', () => {
  it('失うものがなければ接続を譲り、再読み込みを案内する (保存できない画面を使わせない)', async () => {
    await seed();
    renderApp();
    await screen.findByRole('heading', { name: 'チームA', level: 1 });
    await openRaw(4);
    expect(await screen.findByRole('alert')).toHaveTextContent('再読み込み');
    expect(screen.queryByRole('button', { name: 'オーダーを作る' })).toBeNull();
  });

  it('未保存のオーダーがあれば接続を保ち、保存した後に譲る', async () => {
    await seed();
    const user = userEvent.setup();
    renderApp();
    await makeUnsavedOrder(user);
    let handedOver = false;
    const other = openRaw(4).then((db) => ((handedOver = true), db));
    expect(await screen.findByText(/別のタブ.*保存していないオーダー/u)).toBeInTheDocument();
    expect(handedOver).toBe(false);
    await user.click(screen.getByRole('button', { name: '下書きを保存' }));
    const db = await other;
    expect(await screen.findByRole('alert')).toHaveTextContent('再読み込み');
    const rows = await new Promise<unknown[]>((resolve) => {
      const request = db.transaction('orders').objectStore('orders').getAll();
      request.onsuccess = () => resolve(request.result);
    });
    expect(rows).toHaveLength(1);
  });

  it('チーム登録の入力中なら接続を保ち、失う内容を示す。何も入力していなければ譲る', async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole('button', { name: '自分のチームを作る' }));
    await user.type(await screen.findByLabelText(/チーム名/u), '入力中のチーム');
    let handedOver = false;
    const other = openRaw(4).then((db) => ((handedOver = true), db));
    expect(await screen.findByText(/別のタブ.*チーム登録で入力中の内容/u)).toBeInTheDocument();
    expect(handedOver).toBe(false);
    expect(screen.getByLabelText(/チーム名/u)).toHaveValue('入力中のチーム');
    await user.clear(screen.getByLabelText(/チーム名/u));
    await other;
    expect(await screen.findByRole('alert')).toHaveTextContent('再読み込み');
  });

  it('チーム登録でダーツ種別を選んだだけでも、接続を保ち、失う内容を示す', async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole('button', { name: '自分のチームを作る' }));
    await user.click(await screen.findByRole('radio', { name: /ハードダーツ/u }));
    void openRaw(4);
    expect(await screen.findByText(/別のタブ.*チーム登録で入力中の内容/u)).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /ハードダーツ/u })).toBeChecked();
  });
});

describe('保存が終わる前の更新', () => {
  /** メンバーの名前を変え、保存の結果を待たせる。返り値は、その保存を失敗させる関数。 */
  async function renameSlowly(user: User): Promise<() => Promise<void>> {
    await seed();
    renderApp();
    await screen.findByRole('heading', { name: 'チームA', level: 1 });
    await openScreen(user, 'メンバー');
    let fail: () => void = () => undefined;
    vi.spyOn(Repository.prototype, 'savePlayer').mockImplementation(() => new Promise((_, reject) => (fail = () => reject(new DOMException('quota', 'QuotaExceededError')))));
    await user.click(await screen.findByRole('button', { name: /Aさん1/ }));
    const editor = await screen.findByRole('dialog', { name: 'メンバーを編集' });
    await user.type(within(editor).getByLabelText(/^名前/u), '改');
    await user.click(within(editor).getByRole('button', { name: '保存' }));
    await waitFor(() => expect(editor).not.toBeInTheDocument());
    return () => act(async () => fail());
  }

  it('保存中の変更があることを示して確かめ、失敗した変更は再試行できる', async () => {
    const user = userEvent.setup();
    const fail = await renameSlowly(user);
    await pressUpdate(user);
    expect(await confirmation()).toHaveTextContent('保存中の変更');
    expect(pwa.apply).not.toHaveBeenCalled();
    await user.click(within(await confirmation()).getByRole('button', { name: 'キャンセル' }));
    await fail();
    expect(await screen.findByTestId('unsaved-changes')).toHaveTextContent('Aさん1改');
  });

  it('別のタブの新しい版にも、結果が分かるまで接続を譲らない', async () => {
    const user = userEvent.setup();
    const fail = await renameSlowly(user);
    void openRaw(4);
    expect(await screen.findByText(/別のタブ.*保存中の変更/u)).toBeInTheDocument();
    await fail();
    expect(await screen.findByText(/別のタブ.*保存に失敗した変更/u)).toBeInTheDocument();
    expect(screen.queryByText(/再読み込みすると/u)).toBeNull();
  });
});
