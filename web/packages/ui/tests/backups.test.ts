import assert from 'node:assert/strict';
import test from 'node:test';
import type { ApiClient, BackupItem, BackupProject, BackupRun, Backups } from '../src/api.ts';
import {
  backupEventsFor,
  backupSize,
  backupsEvent,
  backupWhen,
  countsText,
  initialRemap,
  jobActive,
  markImportSeen,
  mergeBackups,
  passphraseProblem,
  remapBody,
  runTitle,
  seenImport,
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
  assert.equal(countsText({ projects: 1, threads: 2, routines: 0 }), '1 project, 2 threads and 0 routines');
  assert.equal(countsText({ projects: 14, threads: 398, routines: 6 }, ', '), '14 projects, 398 threads, 6 routines');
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

const run = (kind: BackupRun['kind'], phase: BackupRun['phase']): BackupRun => ({
  id: 'r',
  kind,
  phase,
  done_bytes: 0,
  total_bytes: 0,
  note: '',
});

test('an SSE frame is {seq, running, items?}; anything else is not one', () => {
  const frame = { seq: 4, running: null };
  assert.equal(backupsEvent(frame), frame);
  assert.equal(backupsEvent({ seq: 4 }), null);
  assert.equal(backupsEvent({ running: null }), null);
  assert.equal(backupsEvent({ seq: 4, running: null, items: 'x' }), null);
  assert.equal(backupsEvent(null), null);
  assert.equal(backupsEvent('x'), null);
});

test('a frame replaces the running job, and the list only when it carries one', () => {
  const item = { id: 'a' } as BackupItem;
  const page = {
    enabled: true,
    running: run('export', 'write'),
    items: [item],
    estimate: { projects: 0, threads: 0, routines: 0, bytes: 0, usage_detail_bytes: 0 },
    last_import: null,
  } as Backups;
  const progress = mergeBackups(page, { seq: 1, running: run('export', 'compress') });
  assert.equal(progress.running?.phase, 'compress');
  assert.equal(progress.items, page.items);
  assert.equal(progress.estimate, page.estimate);
  const ended = mergeBackups(page, { seq: 2, running: null, items: [] });
  assert.equal(ended.running, null);
  assert.deepEqual(ended.items, []);
});

test('a failed job no longer runs; each phase has its title', () => {
  assert.equal(jobActive(null), false);
  assert.equal(jobActive(run('export', 'failed')), false);
  assert.equal(jobActive(run('restore', 'stage')), true);
  assert.equal(runTitle(run('export', 'compress')), 'Making backup…');
  assert.equal(runTitle(run('export', 'failed')), 'Backup failed');
  assert.equal(runTitle(run('restore', 'failed')), 'Restore failed');
  assert.equal(runTitle(run('restore', 'backup_first')), "Backing up this machine's data first…");
  assert.equal(runTitle(run('restore', 'verify')), 'Checking the backup…');
  assert.equal(runTitle(run('restore', 'stage')), 'Preparing the restored data…');
  assert.equal(runTitle(run('restore', 'restart')), 'Restarting UAM…');
  assert.equal(runTitle(run('restore', 'collect')), 'Restoring…');
});

test('each service has its own event target', () => {
  const a = {} as ApiClient;
  const b = {} as ApiClient;
  assert.equal(backupEventsFor(a), backupEventsFor(a));
  assert.notEqual(backupEventsFor(a), backupEventsFor(b));
});

test('a dismissed import banner is remembered by its time', () => {
  const store = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  };
  try {
    assert.equal(seenImport(), null);
    markImportSeen('2026-12-18T11:02:00Z');
    assert.equal(seenImport(), '2026-12-18T11:02:00Z');
  } finally {
    delete (globalThis as { localStorage?: unknown }).localStorage;
  }
  // Without storage nothing is remembered and nothing throws.
  assert.equal(seenImport(), null);
  markImportSeen('x');
});
