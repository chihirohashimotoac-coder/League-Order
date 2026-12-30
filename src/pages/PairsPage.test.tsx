import { afterEach, beforeEach, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IDBFactory } from 'fake-indexeddb';
import 'fake-indexeddb/auto';
import { AppStoreProvider } from '../state/appStore';
import { ToastProvider } from '../components/ui';
import { openBackend, resetBackendCache } from '../storage/db';
import { Repository } from '../storage/repository';
import { TEAM_A, seed } from '../test/appHarness';
import { PairsPage } from './PairsPage';

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  resetBackendCache();
});
afterEach(cleanup);

it('過去の回数を 0 に戻しても、別のタブが付けた禁止は残り、画面にも出る', async () => {
  await seed();
  const other = new Repository(await openBackend());
  const row = { id: 'pr_1', teamId: TEAM_A, a: `${TEAM_A}_p1`, b: `${TEAM_A}_p2`, affinity: 'NEUTRAL' as const, pastTogetherCount: 1 };
  await other.savePair(row, null);
  const user = userEvent.setup();
  render(
    <ToastProvider>
      <AppStoreProvider>
        <PairsPage />
      </AppStoreProvider>
    </ToastProvider>,
  );
  const fewer = await screen.findByRole('button', { name: /過去に組んだ回数.*減/u });
  await other.savePair({ ...row, affinity: 'FORBIDDEN' }, row);
  await user.click(fewer);
  await waitFor(async () => expect((await other.loadAll()).pairs).toMatchObject([{ affinity: 'FORBIDDEN', pastTogetherCount: 0 }]));
  await waitFor(() => expect(screen.getByRole('button', { name: '禁止' }).getAttribute('aria-pressed')).toBe('true'));
});
