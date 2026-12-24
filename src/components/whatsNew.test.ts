import { afterEach, describe, expect, it } from 'vitest';
import type { ChangelogEntry } from '../data/changelog';
import { compareVersions, markWhatsNewSeen, pendingWhatsNew, readSeenVersion, resetWhatsNewForTest, WHATS_NEW_STORAGE_KEY } from './whatsNew';

afterEach(resetWhatsNewForTest);

const entry = (id: string, version: string, internal = false): ChangelogEntry => ({
  id,
  prs: [Number(id.slice(3))],
  version,
  date: '2026-12-01',
  title: id,
  items: ['a', 'b'],
  ...(internal ? { internal: true } : {}),
});

const LOG = [entry('pr-9', '1.15.0', true), entry('pr-8', '1.14.0'), entry('pr-7', '1.14.0', true), entry('pr-6', '1.14.0'), entry('pr-5', '1.13.0')];

function memoryStorage(initial: string | null = null): Storage & { value: string | null } {
  const store = { value: initial } as Storage & { value: string | null };
  store.getItem = () => store.value;
  store.setItem = (_key, value) => {
    store.value = value;
  };
  return store;
}

describe('compareVersions', () => {
  it('orders by number, not by text', () => {
    expect(compareVersions('1.9.0', '1.10.0')).toBeLessThan(0);
    expect(compareVersions('1.14.0', '1.14.0')).toBe(0);
    expect(compareVersions('2.0.0', '1.99.9')).toBeGreaterThan(0);
  });

  it('treats an unreadable version as the oldest', () => {
    expect(compareVersions('abc', '1.0.0')).toBeLessThan(0);
    expect(compareVersions('1.0.0', '')).toBeGreaterThan(0);
  });

  it('does not read a leading zero as the same version', () => {
    expect(compareVersions('01.14.0', '1.14.0')).toBeLessThan(0);
    expect(compareVersions('1.014.0', '1.14.0')).toBeLessThan(0);
    expect(compareVersions('0.0.0', '0.0.1')).toBeLessThan(0);
  });
});

describe('pendingWhatsNew', () => {
  it('shows the running version’s user-facing entries when nothing is recorded (new and existing users)', () => {
    expect(pendingWhatsNew('1.14.0', null, LOG).map((e) => e.id)).toEqual(['pr-8', 'pr-6']);
  });

  it('shows every user-facing entry after the last version seen, newest first, including skipped versions', () => {
    expect(pendingWhatsNew('1.14.0', '1.13.0', LOG).map((e) => e.id)).toEqual(['pr-8', 'pr-6']);
    expect(pendingWhatsNew('1.14.0', '1.12.0', LOG).map((e) => e.id)).toEqual(['pr-8', 'pr-6', 'pr-5']);
    // 版は数として比べる (1.9.0 は 1.12.0 より古い)。
    expect(pendingWhatsNew('1.14.0', '1.9.0', LOG).map((e) => e.id)).toEqual(['pr-8', 'pr-6', 'pr-5']);
  });

  it('shows skipped versions even when the running version has no user-facing entries, and nothing newer than it', () => {
    expect(pendingWhatsNew('1.15.0', '1.13.0', LOG).map((e) => e.id)).toEqual(['pr-8', 'pr-6']);
    expect(pendingWhatsNew('1.13.0', '1.12.0', LOG).map((e) => e.id)).toEqual(['pr-5']);
  });

  it('does not show again for the same version, nor after rolling back to an older one', () => {
    expect(pendingWhatsNew('1.14.0', '1.14.0', LOG)).toEqual([]);
    expect(pendingWhatsNew('1.13.0', '1.14.0', LOG)).toEqual([]);
  });

  it('shows again for the next user-facing version', () => {
    const next = [entry('pr-10', '1.15.0'), ...LOG];
    expect(pendingWhatsNew('1.15.0', '1.14.0', next).map((e) => e.id)).toEqual(['pr-10']);
  });

  it('skips a version with no user-facing entries', () => {
    expect(pendingWhatsNew('1.15.0', '1.14.0', LOG)).toEqual([]);
  });

  it('shows when the recorded value is unreadable', () => {
    expect(pendingWhatsNew('1.14.0', 'garbage', LOG).length).toBe(2);
  });
});

describe('markWhatsNewSeen', () => {
  it('records the version, which the next launch reads back', () => {
    const storage = memoryStorage();
    markWhatsNewSeen('1.14.0', storage);
    expect(readSeenVersion(storage)).toBe('1.14.0');
    resetWhatsNewForTest(); // 次の起動
    expect(pendingWhatsNew('1.14.0', readSeenVersion(storage), LOG)).toEqual([]);
  });

  it('when storage fails, does not throw and does not reopen during the same run', () => {
    const broken = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };
    expect(readSeenVersion(broken)).toBeNull();
    expect(() => markWhatsNewSeen('1.14.0', broken)).not.toThrow();
    expect(pendingWhatsNew('1.14.0', readSeenVersion(broken), LOG)).toEqual([]);
  });

  it('closing an older tab does not overwrite a newer version seen in another tab', () => {
    const storage = memoryStorage('1.15.0');
    markWhatsNewSeen('1.14.0', storage);
    expect(storage.value).toBe('1.15.0');
    resetWhatsNewForTest();
    markWhatsNewSeen('1.16.0', storage);
    expect(storage.value).toBe('1.16.0');
  });

  it('uses its own storage key', () => {
    expect(WHATS_NEW_STORAGE_KEY).toBe('league-order:whats-new-seen');
  });
});
