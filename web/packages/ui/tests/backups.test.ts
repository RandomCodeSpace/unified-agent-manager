import assert from 'node:assert/strict';
import test from 'node:test';
import type { ApiClient, BackupProject } from '../src/api.ts';
import {
  backupEventsFor,
  backupSize,
  backupsFromEvent,
  backupWhen,
  countsText,
  initialRemap,
  loadReceipt,
  passphraseProblem,
  remapBody,
  saveReceipt,
  unmapped,
} from '../src/lib/backups.ts';

const projects: BackupProject[] = [
  { id: 'found', name: 'found', dir: '/a', found: true },
  { id: 'remote', name: 'remote', dir: '/b', found: false, suggestion: { dir: '/srv/b', same_remote: true } },
  { id: 'name', name: 'name', dir: '/c', found: false, suggestion: { dir: '/srv/c', same_remote: false } },
  { id: 'none', name: 'none', dir: '/d', found: false },
];

test('sizes read in KB, MB with one decimal, and GB', () => {
  assert.equal(backupSize(0), '1 KB');
  assert.equal(backupSize(500 * 1024), '500 KB');
  assert.equal(backupSize(6.8 * 1024 * 1024), '6.8 MB');
  assert.equal(backupSize(1.25 * 1024 ** 3), '1.3 GB');
});

test('a backup made today says today; an older one its date', () => {
  const now = new Date('2026-12-18T12:00:00');
  assert.match(backupWhen('2026-12-18T10:43:00', now, 'en-GB'), /^today, 10:43$/);
  assert.equal(backupWhen('2026-12-11T09:15:00', now, 'en-GB'), '11 Dec 2026, 09:15');
});

test('counts name each noun in its number', () => {
  assert.equal(countsText({ projects: 1, threads: 2, routines: 0 }), '1 Project, 2 Threads and 0 Routines');
  assert.equal(countsText({ projects: 14, threads: 398, routines: 6 }, ', '), '14 Projects, 398 Threads, 6 Routines');
});

test('a passphrase needs 12 characters and the same confirmation', () => {
  assert.equal(passphraseProblem('short', 'short'), 'Use at least 12 characters.');
  assert.equal(passphraseProblem('long enough phrase', 'long enough'), 'The passphrases do not match.');
  assert.equal(passphraseProblem('long enough phrase', 'long enough phrase'), null);
});

test('only a same-remote suggestion is prefilled; a name-only match waits for a choice', () => {
  assert.deepEqual(initialRemap(projects), { remote: '/srv/b', name: '', none: '' });
});

test('missing Projects without a folder or Skip hold the import back; the remap sends them all', () => {
  const remap = { remote: '/srv/b', name: ' ', none: 'skip' };
  assert.deepEqual(
    unmapped(projects, remap).map((p) => p.id),
    ['name'],
  );
  assert.deepEqual(remapBody(projects, remap), { remote: '/srv/b', name: '', none: 'skip' });
});

test('an SSE frame is used only when it carries the whole list', () => {
  const whole = {
    enabled: true,
    running: null,
    items: [],
    estimate: { projects: 0, threads: 0, routines: 0, bytes: 0, usage_detail_bytes: 0 },
  };
  assert.equal(backupsFromEvent(whole), whole);
  assert.equal(backupsFromEvent({ seq: 4 }), null);
  assert.equal(backupsFromEvent(null), null);
  assert.equal(backupsFromEvent('x'), null);
});

test('each service has its own event target', () => {
  const a = {} as ApiClient;
  const b = {} as ApiClient;
  assert.equal(backupEventsFor(a), backupEventsFor(a));
  assert.notEqual(backupEventsFor(a), backupEventsFor(b));
});

test('the receipt survives storage and drops a malformed one', () => {
  const store = new Map<string, string>();
  (globalThis as { sessionStorage?: unknown }).sessionStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  try {
    assert.equal(loadReceipt(), null);
    saveReceipt({ title: 'Imported', sign_in: true, from: { running: 'v1', started_at: 't0' }, asked_at: 5 });
    assert.deepEqual(loadReceipt(), {
      title: 'Imported',
      sign_in: true,
      from: { running: 'v1', started_at: 't0' },
      asked_at: 5,
    });
    store.set('uam.backups.receipt', JSON.stringify({ title: 'x' }));
    assert.equal(loadReceipt(), null);
    store.set('uam.backups.receipt', '{');
    assert.equal(loadReceipt(), null);
    saveReceipt(null);
    assert.equal(store.size, 0);
  } finally {
    delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
  }
});
