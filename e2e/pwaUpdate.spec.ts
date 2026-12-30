import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { clickGenerate } from './ruleQuestions';
import { whatsNewSeenState } from './whatsNewSeen';

/**
 * インストール済みの PWA の更新。`dist` を自前のサーバーから配り、途中で service worker を別の版に替える。
 * 2 つのタブを開き、片方の更新がもう片方の未保存の作業を失わせないことを、実ブラウザの挙動で確かめる。
 */
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
const release = { version: 1 };
let server: Server;
let origin: string;

test.beforeAll(async () => {
  server = createServer((request, response) => {
    const path = normalize(decodeURIComponent(new URL(request.url!, 'http://localhost').pathname));
    readFile(join('dist', path === '/' ? 'index.html' : path)).then(
      (body) => {
        response.writeHead(200, { 'Content-Type': TYPES[extname(path)] ?? 'text/html', 'Cache-Control': 'no-cache' });
        response.end(path === '/sw.js' ? `${body.toString()}\n// release ${release.version}` : body);
      },
      () => response.writeHead(404).end(),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
test.afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

/** 再読み込みすると消える印。 */
const mark = (page: Page): Promise<void> => page.evaluate(() => void ((window as { kept?: boolean }).kept = true));
const kept = (page: Page): Promise<boolean> => page.evaluate(() => (window as { kept?: boolean }).kept === true);
const updateButton = (page: Page) => page.getByRole('button', { name: '更新', exact: true });

async function generate(page: Page): Promise<void> {
  await page.getByRole('button', { name: /^(次戦の)?オーダーを作る$/ }).click();
  await clickGenerate(page);
  await expect(page.getByRole('heading', { name: 'オーダー結果' })).toBeVisible();
}

test('片方のタブの更新で、もう片方の未保存のオーダーを失わない。更新後はオフラインで作成・確定・共有できる', async ({ browser }) => {
  const context = await browser.newContext({ storageState: whatsNewSeenState(origin) });
  const first = await context.newPage();
  await first.goto(origin);
  await first.getByRole('button', { name: 'サンプルで試す' }).click();
  await expect(first.getByRole('heading', { name: 'サンプルチーム', level: 1 })).toBeVisible();
  await first.evaluate(async () => void (await navigator.serviceWorker.ready));
  // 2 回目に開いたときから service worker の管理下に入る。
  await first.reload();
  await first.waitForFunction(() => navigator.serviceWorker.controller !== null);
  const second = await context.newPage();
  await second.goto(origin);
  await generate(second);
  await mark(first);
  await mark(second);

  release.version += 1;
  await first.evaluate(async () => void (await (await navigator.serviceWorker.getRegistration())!.update()));
  await expect(updateButton(first)).toBeVisible();
  await expect(updateButton(second)).toBeVisible();

  // 失うもののないタブは、押せばそのまま更新される。
  await updateButton(first).click();
  await expect.poll(() => kept(first).catch(() => true)).toBe(false);
  await expect(first.getByRole('heading', { name: 'サンプルチーム', level: 1 })).toBeVisible();

  // もう片方は再読み込みされず、作業も案内も残る。
  await second.waitForTimeout(1000);
  expect(await kept(second)).toBe(true);
  await expect(second.getByRole('heading', { name: 'オーダー結果' })).toBeVisible();
  await updateButton(second).click();
  const dialog = second.getByRole('dialog', { name: 'アプリを更新する' });
  await expect(dialog).toContainText('保存していないオーダー');
  await dialog.getByRole('button', { name: 'キャンセル' }).click();
  expect(await kept(second)).toBe(true);

  // 保存すれば、確認なしで更新でき、オーダーは履歴に残る。
  await second.getByRole('button', { name: '下書きを保存' }).click();
  await expect(second.getByText('履歴に保存しました')).toBeVisible();
  await updateButton(second).click();
  await expect.poll(() => kept(second).catch(() => true)).toBe(false);
  await expect(second.getByRole('heading', { name: 'サンプルチーム', level: 1 })).toBeVisible();
  const stored = await second.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const open = indexedDB.open('darts-league-order');
        open.onsuccess = () => {
          const count = open.result.transaction('orders').objectStore('orders').count();
          count.onsuccess = () => (open.result.close(), resolve(count.result));
        };
      }),
  );
  expect(stored).toBe(1);

  // 新しい版で、オフラインの基本導線。
  await first.close();
  await context.setOffline(true);
  await second.reload();
  await generate(second);
  await second.getByRole('button', { name: /オーダーを確定/ }).click();
  await expect(second.getByRole('region', { name: 'オーダーの状態' })).toContainText('確定済み');
  await second.getByRole('button', { name: '共有', exact: true }).click();
  await expect(second.getByRole('dialog', { name: '共有' })).toBeVisible();
  await context.close();
});
