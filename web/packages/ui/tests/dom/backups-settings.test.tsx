// Settings → Server → Backups (mock D): the switch, Make backup, the list, the running row, Upload backup, the import
// preview page and the banner after the restart, through the in-browser fake (src/mock/backups.ts), which answers
// in the backend's shapes (CONTRACT-backups.md "Changes from backend").
import { act, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { api } from '../../src/api';
import { backupEventsFor } from '../../src/lib/backups';
import { MOCK_PASSPHRASE } from '../../src/mock/backups';
import { weightOf } from './look';
import { withUam, fill, renderApp, type User, checked } from './render';

const OLD = 'uam-backup-2026-12-11-0915.tar.gz';
const KEYS = 'uam-backup-2026-12-04-1720.tar.gz';
const AUTO = 'Before import, 2 Dec 2026';
const IMPORTED = 'Imported 14 projects, 398 threads and 6 routines';

async function openBackups(scenario?: string) {
  const rendered = renderApp(scenario ? `?backups=${scenario}#settings` : '#settings');
  await screen.findByRole('heading', { level: 1, name: 'Settings' });
  // The page is in the rail once the settings say Backups is on.
  await rendered.user.click(await screen.findByRole('button', { name: 'Backups', exact: true }));
  return rendered;
}

const list = () => within(screen.getByRole('list', { name: 'Backups' }));
const row = (name: string) => list().getByText(name).closest('li')!;
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const restoreBar = () => document.querySelector('[data-backup-running]');

async function openPreview(user: User, name: string) {
  await user.click(await screen.findByRole('button', { name: `Actions for ${name}` }));
  await user.click(await screen.findByRole('menuitem', { name: 'Import…' }));
  return within(await screen.findByRole('region', { name }));
}

/** Records every /api request's method, path and JSON body; `hold` makes the matching requests wait for `release`. */
function capture(hold?: RegExp) {
  const sent: { method: string; path: string; body: Record<string, unknown> }[] = [];
  const mocked = window.fetch;
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  window.fetch = async (input, init) => {
    const path = new URL(String(input), location.href).pathname;
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    sent.push({ method: (init?.method ?? 'GET').toUpperCase(), path, body });
    if (hold?.test(path)) await gate;
    return mocked(input, init);
  };
  return {
    sent,
    release: () => release(),
    posts: (re: RegExp) => sent.filter((s) => s.method === 'POST' && re.test(s.path)),
  };
}

/** Answers matching requests with `response` instead of the fake. */
function answer(match: RegExp, response: () => Response) {
  const mocked = window.fetch;
  window.fetch = async (input, init) =>
    match.test(new URL(String(input), location.href).pathname) ? response() : mocked(input, init);
}

const jsonResponse = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

async function replace(user: User, page: ReturnType<typeof within>) {
  await user.click(page.getByRole('button', { name: 'Replace UAM data' }));
  const dialog = within(await screen.findByRole('alertdialog', { name: 'Replace UAM data?' }));
  await user.click(dialog.getByRole('button', { name: 'Replace UAM data' }));
}

/** An upload that never finishes; it records its headers and counts its aborts. */
function stuckUploads() {
  const seen = { aborts: 0, headers: {} as Record<string, string>, body: null as unknown };
  class Stuck {
    upload = { onprogress: null };
    onabort: (() => void) | null = null;
    open() {}
    setRequestHeader(name: string, value: string) {
      seen.headers[name] = value;
    }
    send(body: unknown) {
      seen.body = body;
    }
    abort() {
      seen.aborts++;
      this.onabort?.();
    }
  }
  window.XMLHttpRequest = Stuck as unknown as typeof XMLHttpRequest;
  return seen;
}

describe('Settings → Backups', () => {
  test('with the switch off the page is not in the rail; turning it on in Features lists the backups', async () => {
    const { user } = renderApp('#settings');
    await screen.findByRole('heading', { level: 1, name: 'Settings' });
    await user.click(screen.getByRole('button', { name: 'Features', exact: true }));
    const features = within(await screen.findByRole('region', { name: 'Features' }));
    const toggle = features.getByRole('switch', { name: 'Backups' });
    expect(checked(toggle)).toBe('false');
    expect(features.getByText(/Copilot sign-in never leaves this machine/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Backups', exact: true })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Manage backups' })).toBeNull();
    await user.click(toggle);
    await user.click(await features.findByRole('button', { name: 'Manage backups' }));
    expect(await screen.findByRole('button', { name: 'Make backup' })).toBeTruthy();
    expect(await screen.findByText(OLD)).toBeTruthy();
    expect(screen.getByText('14 projects, 398 threads, 6 routines, settings and daily usage totals.')).toBeTruthy();
    expect(
      screen.getByText(/Custom provider keys, GitLab tokens, the alert address and MCP server settings, encrypted/),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'Copilot session folders can hold secrets from conversations. The passphrase covers only keys and tokens.',
      ),
    ).toBeTruthy();
  });

  test('the page says when UAM last copied its own state, and what those copies leave out', async () => {
    const copies =
      "copies its projects, threads and settings once a day and keeps the last 7 copies. The copies do not hold Copilot's conversations.";
    const first = await openBackups('on');
    const line = (await screen.findByText(/once a day/)).textContent;
    expect(line).toContain(copies);
    expect(line).toMatch(/Last copy: .*2026.* 0?4:02/);
    first.unmount();
    await openBackups('empty');
    const none = (await screen.findByText(/once a day/)).textContent;
    expect(none).toContain(`${copies} No copy yet.`);
  });

  test('each export row has Download and the automatic row Restore; … deletes after a confirm, then focus moves on', async () => {
    const { user } = await openBackups('on');
    await screen.findByText(OLD);
    const exported = within(row(OLD));
    expect(exported.getByRole('link', { name: `Download ${OLD}` }).getAttribute('href')).toBe(
      '/api/backups/b-1211/download',
    );
    expect(exported.getByText(/^Export · 30\.2 MB · /)).toBeTruthy();
    expect(within(row(AUTO)).getByRole('button', { name: `Restore ${AUTO}` })).toBeTruthy();
    expect(within(row(AUTO)).queryByRole('link', { name: /Download/ })).toBeNull();

    await user.click(exported.getByRole('button', { name: `Actions for ${OLD}` }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete…' }));
    const dialog = within(await screen.findByRole('alertdialog', { name: `Delete ${OLD}?` }));
    await user.click(dialog.getByRole('button', { name: 'Delete backup' }));
    await waitFor(() => expect(screen.queryByText(OLD)).toBeNull());
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe(`Actions for ${KEYS}`));
  });

  test('a list that cannot be read again after a delete says so above the list', async () => {
    const { user } = await openBackups('on');
    await screen.findByText(OLD);
    await user.click(within(row(OLD)).getByRole('button', { name: `Actions for ${OLD}` }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete…' }));
    answer(/^\/api\/backups$/, () => jsonResponse(500, { error: 'disk unreadable' }));
    const dialog = within(await screen.findByRole('alertdialog', { name: `Delete ${OLD}?` }));
    await user.click(dialog.getByRole('button', { name: 'Delete backup' }));
    expect((await screen.findByText(/Could not read the backups: disk unreadable/)).textContent).toContain('Retry');
    expect(screen.getByText(KEYS)).toBeTruthy();
  });

  test('Make backup shows the run as a progress bar, then marks the finished file; usage_detail is sent', async () => {
    const { user } = await openBackups('on');
    const requests = capture();
    await user.click(await screen.findByRole('checkbox', { name: /Include the detailed usage database/ }));
    await user.click(button('Make backup'));
    expect(await screen.findByRole('progressbar', { name: 'Making backup…' })).toBeTruthy();
    expect(requests.posts(/^\/api\/backups$/)[0].body).toEqual({ usage_detail: true });
    expect(screen.getByRole('button', { name: 'Cancel making the backup' })).toBeTruthy();
    expect(button('Make backup').disabled).toBe(true);
    expect(button(`Restore ${AUTO}`).disabled).toBe(true);
    await waitFor(() => expect(screen.queryByText('Making backup…')).toBeNull(), { timeout: 3000 });
    const done = list().getAllByRole('listitem')[0];
    expect(within(done).getByText(/· 91\.8 MB ·/)).toBeTruthy();
    // The new one is the one to download.
    expect(weightOf(within(done).getByRole('link', { name: /^Download uam-backup-/ }))).toBe('primary');
  });

  test('a running backup is a progress bar read out in steps; Cancel applies the page the server answers', async () => {
    const { user } = await openBackups('running');
    const bar = await screen.findByRole('progressbar', { name: 'Making backup…' });
    expect(bar.getAttribute('aria-valuenow')).toBe('61');
    expect(screen.getByText('Making backup… 60%')).toBeTruthy();
    expect(screen.getByText('Export · 19.4 MB so far, about 32.0 MB in all')).toBeTruthy();
    const requests = capture();
    await user.click(button('Cancel making the backup'));
    await waitFor(() => expect(screen.queryByText('Making backup…')).toBeNull());
    expect(requests.sent.map((s) => `${s.method} ${s.path}`)).toEqual(['DELETE /api/backups/running']);
    expect(button('Make backup').disabled).toBe(false);
  });

  test('a failed backup keeps its row with why until Dismiss; it does not hold Make backup back', async () => {
    const { user } = await openBackups('failed');
    expect(await screen.findByText('Backup failed')).toBeTruthy();
    expect(screen.getByText('write backup: no space left on device')).toBeTruthy();
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(button('Make backup').disabled).toBe(false);
    await user.click(button('Dismiss the failed backup'));
    await waitFor(() => expect(screen.queryByText('Backup failed')).toBeNull());
  });

  test('SSE frames {seq, running, items?} merge by seq: an older frame is dropped, items replace the list', async () => {
    await openBackups('on');
    await screen.findByText(OLD);
    const send = (detail: unknown) =>
      act(() => {
        backupEventsFor(api).dispatchEvent(new CustomEvent('backups', { detail }));
      });
    const running = { id: 'x', kind: 'export', phase: 'write', done_bytes: 5, total_bytes: 10, note: '' };
    await send({ seq: 1_000_000, running });
    expect((await screen.findByRole('progressbar', { name: 'Making backup…' })).getAttribute('aria-valuenow')).toBe(
      '50',
    );
    expect(screen.getByText(OLD)).toBeTruthy();
    await send({ seq: 999_999, running: null });
    expect(screen.getByRole('progressbar', { name: 'Making backup…' })).toBeTruthy();
    await send({ seq: 1_000_001, running: null, items: [] });
    expect(await screen.findByText('No backups yet.')).toBeTruthy();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  test('busy Threads refuse a backup with the server message', async () => {
    const { user } = await openBackups('busy');
    await user.click(await screen.findByRole('button', { name: 'Make backup' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Could not make a backup: 2 threads are running; stop them first',
    );
  });

  test('Include keys and tokens asks for a passphrase twice; unticking it clears both', async () => {
    const { user } = await openBackups('on');
    const make = await screen.findByRole<HTMLButtonElement>('button', { name: 'Make backup' });
    const keys = screen.getByRole('checkbox', { name: /Include keys and tokens/ });
    // Find a setting jumps to these two by their id.
    expect(keys.id).toBe('backup-keys');
    expect(screen.getByRole('checkbox', { name: /Include the detailed usage database/ }).id).toBe('backup-usage');
    await user.click(keys);
    expect(screen.getByText(withUam('UAM cannot recover this passphrase.'))).toBeTruthy();
    expect(screen.getByLabelText('Passphrase').getAttribute('autocomplete')).toBe('new-password');
    expect(make.disabled).toBe(true);
    await fill(user, screen.getByLabelText('Passphrase'), 'long enough phrase');
    await fill(user, screen.getByLabelText('Confirm passphrase'), 'long enough phrase!');
    expect((await screen.findByRole('alert')).textContent).toBe('The passphrases do not match.');
    expect(make.disabled).toBe(true);
    await user.click(keys);
    await user.click(keys);
    expect(screen.getByLabelText<HTMLInputElement>('Passphrase').value).toBe('');
    expect(screen.getByLabelText<HTMLInputElement>('Confirm passphrase').value).toBe('');
    await fill(user, screen.getByLabelText('Passphrase'), 'long enough phrase');
    await fill(user, screen.getByLabelText('Confirm passphrase'), 'long enough phrase');
    expect(make.disabled).toBe(false);
    const requests = capture();
    await user.click(make);
    expect(await screen.findByText('Making backup…', { selector: 'span.truncate' })).toBeTruthy();
    expect(requests.posts(/^\/api\/backups$/)[0].body).toEqual({
      usage_detail: false,
      passphrase: 'long enough phrase',
    });
    expect(screen.getByLabelText<HTMLInputElement>('Passphrase').value).toBe('');
  });

  test('the import preview, then Replace: the restore runs as the server job, and after the restart the banner says what came in', async () => {
    const { user } = await openBackups('on');
    const page = await openPreview(user, OLD);
    expect(document.activeElement?.id).toBe('import-preview-title');
    expect(page.getByRole('navigation', { name: 'Breadcrumb' }).textContent).toContain('Import preview');
    expect(
      page.getByText(/Keys and tokens left out; custom providers and GitLab hosts ask for theirs again\./),
    ).toBeTruthy();
    expect(page.getByText('398')).toBeTruthy();
    expect(page.getByText('Copilot session folders already on this machine stay as they are.')).toBeTruthy();
    const ledger = within(page.getByRole('group', { name: 'ledger-app' }));
    expect(ledger.getByRole<HTMLInputElement>('textbox', { name: 'New folder for ledger-app' }).value).toBe(
      '/srv/work/ledger-app',
    );
    expect(ledger.getByText('Folder found. Same remote, github.com/acme/ledger-app.')).toBeTruthy();
    expect(
      page.getByText(
        /Copilot CLI 1\.0\.128 made it; this machine has 1\.0\.127\. Update the CLI before you resume threads\./,
      ),
    ).toBeTruthy();
    expect(page.getByText('~/.config/uam.pre-import-2026-12-18-1102')).toBeTruthy();
    expect(page.getByText('2 MCP servers with OAuth')).toBeTruthy();

    const requests = capture();
    await replace(user, page);
    expect(requests.posts(/\/restore$/)[0].body).toEqual({ remap: { 'p-ledger': '/srv/work/ledger-app' } });
    expect(await screen.findByText(IMPORTED, undefined, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    // Copilot is signed in here: no sign-in step.
    expect(screen.queryByRole('button', { name: 'Sign in to Copilot' })).toBeNull();
    expect(list().getAllByRole('listitem')[0].textContent).toContain('Before import,');
    await user.click(button('Dismiss'));
    expect(screen.queryByText(IMPORTED)).toBeNull();
    expect(localStorage.getItem('uam.backups.seenImport')).toMatch(/^\d{4}-/);
  });

  test('once a restore has gone the catalogs are read again, and not while the page draws', async () => {
    // No catalog yet: reading it again changes the app's own state, which a page must not do as it renders.
    const meta = vi.spyOn(api, 'meta').mockRejectedValue(new Error('starting'));
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => {
      meta.mockRestore();
      errors.mockRestore();
    });
    const { user } = await openBackups('on');
    await user.click(await screen.findByRole('button', { name: `Restore ${AUTO}` }));
    const dialog = within(await screen.findByRole('alertdialog', { name: `Restore ${AUTO}?` }));
    const reads = meta.mock.calls.length;
    await user.click(dialog.getByRole('button', { name: 'Restore' }));
    expect(await screen.findByText(IMPORTED, undefined, { timeout: 5000 })).toBeTruthy();
    await waitFor(() => expect(meta.mock.calls.length).toBe(reads + 1));
    expect(errors.mock.calls.flat().filter((e) => /while rendering a different component/.test(String(e)))).toEqual([]);
  });

  test('while a restore runs everything else waits, and the restart row has no Cancel; a stalled wait can stop', async () => {
    const { user } = await openBackups('stuck');
    await user.click(await screen.findByRole('button', { name: `Restore ${AUTO}` }));
    const dialog = within(await screen.findByRole('alertdialog', { name: `Restore ${AUTO}?` }));
    await user.click(dialog.getByRole('button', { name: 'Restore' }));
    expect(await screen.findByRole('progressbar', { name: 'Restarting UAM…' })).toBeTruthy();
    expect(screen.getByText(withUam('Restore · UAM restarts onto the restored data.'))).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cancel the restore' })).toBeNull();
    expect(button('Make backup').disabled).toBe(true);
    expect(button(`Restore ${AUTO}`).disabled).toBe(true);
    expect(button('Upload backup').disabled).toBe(true);
    await user.click(screen.getByRole('button', { name: `Actions for ${OLD}` }));
    expect((await screen.findByRole('menuitem', { name: 'Delete…' })).getAttribute('aria-disabled')).toBe('true');
    await user.keyboard('{Escape}');

    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + 3 * 60_000);
      const note = await screen.findByText(withUam(/UAM has not come back after 2 minutes/), undefined, {
        timeout: 5000,
      });
      // A restore that cannot be applied stops UAM's start: the note says so and where to look.
      expect(note.textContent).toBe(
        'UAM has not come back after 2 minutes. It may not have started: a restore that cannot be applied stops UAM, which puts the earlier data back. Check the UAM service logs.',
      );
    } finally {
      vi.useRealTimers();
    }
    await user.click(button('Stop waiting'));
    expect(screen.queryByText(withUam(/UAM has not come back/))).toBeNull();
  });

  test('a restore started from the preview lands focus on its row', async () => {
    const { user } = await openBackups('stuck');
    const page = await openPreview(user, OLD);
    await replace(user, page);
    await waitFor(() => expect(document.activeElement).toBe(restoreBar()));
  });

  test('after an import, with Copilot signed out, the banner leads to Copilot sign-in', async () => {
    const { user } = await openBackups('imported&copilot=out');
    expect(await screen.findByText(IMPORTED)).toBeTruthy();
    expect(screen.getByText('Threads cannot run until you sign in to GitHub Copilot.')).toBeTruthy();
    await user.click(button('Sign in to Copilot'));
    await waitFor(() =>
      expect(document.querySelector('[data-settings-page="copilot"]')?.getAttribute('aria-current')).toBe('page'),
    );
  });

  test('a dismissed import banner stays dismissed', async () => {
    localStorage.setItem('uam.backups.seenImport', '2026-12-18T11:02:00Z');
    await openBackups('imported');
    await screen.findByText(OLD);
    expect(screen.queryByText(IMPORTED)).toBeNull();
  });

  test('a second press on Replace sends one restore, and the dialog stays while it runs', async () => {
    const { user } = await openBackups('on');
    const page = await openPreview(user, OLD);
    const requests = capture(/\/restore$/);
    await user.click(page.getByRole('button', { name: 'Replace UAM data' }));
    const dialog = within(await screen.findByRole('alertdialog', { name: 'Replace UAM data?' }));
    const confirm = dialog.getByRole('button', { name: 'Replace UAM data' });
    await user.dblClick(confirm);
    await user.keyboard('{Escape}');
    expect(screen.getByRole('alertdialog', { name: 'Replace UAM data?' })).toBeTruthy();
    // Behind the modal confirmation, so out of the accessibility tree.
    expect(page.getByRole<HTMLButtonElement>('button', { name: 'Backups', hidden: true }).disabled).toBe(true);
    expect(page.getByRole<HTMLButtonElement>('button', { name: 'Cancel', hidden: true }).disabled).toBe(true);
    requests.release();
    expect(await screen.findByRole('button', { name: 'Make backup' })).toBeTruthy();
    expect(requests.posts(/\/restore$/)).toHaveLength(1);
  });

  test('a restore answered 202 with no body still counts as started', async () => {
    const { user } = await openBackups('on');
    const page = await openPreview(user, OLD);
    answer(/\/restore$/, () => new Response(null, { status: 202 }));
    await replace(user, page);
    expect(await screen.findByRole('button', { name: 'Make backup' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('a refused restore shows the server message; a 422 without tries is not a wrong passphrase', async () => {
    const { user } = await openBackups('on');
    const page = await openPreview(user, OLD);
    answer(/\/restore$/, () => jsonResponse(422, { error: 'the archive fails its checks' }));
    await replace(user, page);
    expect((await page.findByRole('alert')).textContent).toBe('Could not import: the archive fails its checks');
    expect(page.queryByText(/Wrong passphrase/)).toBeNull();
  });

  test('the remap: Skip, an emptied folder holds Replace back, Choose picks a folder; Show lists the found ones', async () => {
    const { user } = await openBackups('on');
    const page = await openPreview(user, OLD);
    await user.click(page.getByRole('button', { name: 'Show' }));
    expect(within(page.getByRole('list', { name: 'Project folders found' })).getAllByRole('listitem')).toHaveLength(13);
    await user.click(page.getByRole('button', { name: 'Hide' }));
    expect(page.queryByRole('list', { name: 'Project folders found' })).toBeNull();

    const ledger = within(page.getByRole('group', { name: 'ledger-app' }));
    await user.click(ledger.getByRole('button', { name: 'Skip ledger-app' }));
    expect(ledger.getByText('Skipped. It comes in archived, with its threads.')).toBeTruthy();
    expect(page.getByRole<HTMLButtonElement>('button', { name: 'Replace UAM data' }).disabled).toBe(false);
    await user.click(ledger.getByRole('button', { name: 'Use a folder' }));
    const field = ledger.getByRole<HTMLInputElement>('textbox', { name: 'New folder for ledger-app' });
    await user.clear(field);
    expect(page.getByText('Choose a folder or Skip for 1 Project.')).toBeTruthy();
    expect(page.getByRole<HTMLButtonElement>('button', { name: 'Replace UAM data' }).disabled).toBe(true);

    await user.click(ledger.getByRole('button', { name: 'Choose a folder for ledger-app' }));
    await user.click(await ledger.findByRole('button', { name: 'Use this folder' }));
    await waitFor(() => expect(field.value).toBe('/home/user'));
    expect(ledger.queryByText(/Folder found/)).toBeNull();
    const requests = capture();
    await replace(user, page);
    await screen.findByRole('button', { name: 'Make backup' });
    expect(requests.posts(/\/restore$/)[0].body).toEqual({ remap: { 'p-ledger': '/home/user' } });
  });

  test('a name-only match or no match is left for the owner; an older UAM here is a warning', async () => {
    const { user } = await openBackups('on');
    const page = await openPreview(user, KEYS);
    expect(
      page.getByText(withUam(/UAM v0\.24\.41 made it; this machine runs v0\.24\.40-beta\.18\. Update UAM/)),
    ).toBeTruthy();
    const notes = within(page.getByRole('group', { name: 'notes-site' }));
    const field = notes.getByRole<HTMLInputElement>('textbox', { name: 'New folder for notes-site' });
    expect(field.value).toBe('');
    expect(notes.queryByText(/Folder found/)).toBeNull();
    expect(notes.getByText(/A folder of the same name is at/)).toBeTruthy();
    await user.click(notes.getByRole('button', { name: 'Use it' }));
    expect(field.value).toBe('/srv/notes-site');
    const old = within(page.getByRole('group', { name: 'old-tool' }));
    expect(old.getByRole<HTMLInputElement>('textbox', { name: 'New folder for old-tool' }).value).toBe('');
    expect(page.getByText('Choose a folder or Skip for 1 Project.')).toBeTruthy();
  });

  test('keys and tokens: a wrong passphrase says the tries left and clears the field; the right one unlocks', async () => {
    const { user } = await openBackups('on');
    const page = await openPreview(user, KEYS);
    await user.click(page.getByRole('button', { name: 'Skip notes-site' }));
    await user.click(page.getByRole('button', { name: 'Skip old-tool' }));
    expect(page.getByText('5 tries left.')).toBeTruthy();
    expect(page.getByText('Unlock the keys and tokens, or import without them.')).toBeTruthy();
    const field = page.getByLabelText<HTMLInputElement>('Passphrase');
    expect(field.getAttribute('autocomplete')).toBe('new-password');
    expect(field.getAttribute('spellcheck')).toBe('false');
    await fill(user, field, 'not the one');
    await user.click(page.getByRole('button', { name: 'Unlock' }));
    expect((await page.findByRole('alert')).textContent).toBe('Wrong passphrase. 4 tries left.');
    expect(page.getByLabelText<HTMLInputElement>('Passphrase').value).toBe('');

    await fill(user, page.getByLabelText('Passphrase'), 'typed then dropped');
    await user.click(page.getByRole('checkbox', { name: 'Import without keys and tokens' }));
    expect(page.getByLabelText<HTMLInputElement>('Passphrase').value).toBe('');
    expect(page.getByRole<HTMLButtonElement>('button', { name: 'Replace UAM data' }).disabled).toBe(false);
    await user.click(page.getByRole('checkbox', { name: 'Import without keys and tokens' }));

    await fill(user, page.getByLabelText('Passphrase'), MOCK_PASSPHRASE);
    await user.click(page.getByRole('button', { name: 'Unlock' }));
    expect(await page.findByText(/^Unlocked\./)).toBeTruthy();
    // The whole MCP config comes only to a machine without one.
    expect(page.getByText(/and the MCP server settings when this machine has none\./)).toBeTruthy();
    const requests = capture();
    await replace(user, page);
    await screen.findByRole('button', { name: 'Make backup' });
    expect(requests.posts(/\/restore$/)[0].body).toEqual({
      remap: { 'p-ledger': '/srv/work/ledger-app', 'p-notes': 'skip', 'p-old': 'skip' },
      passphrase: MOCK_PASSPHRASE,
    });
  });

  test('Import without keys and tokens sends without_secrets and no passphrase', async () => {
    const { user } = await openBackups('on');
    const page = await openPreview(user, KEYS);
    await user.click(page.getByRole('button', { name: 'Skip notes-site' }));
    await user.click(page.getByRole('button', { name: 'Skip old-tool' }));
    await user.click(page.getByRole('checkbox', { name: 'Import without keys and tokens' }));
    const requests = capture();
    await replace(user, page);
    await screen.findByRole('button', { name: 'Make backup' });
    expect(requests.posts(/\/restore$/)[0].body).toEqual({
      remap: { 'p-ledger': '/srv/work/ledger-app', 'p-notes': 'skip', 'p-old': 'skip' },
      without_secrets: true,
    });
  });

  test('a wrong passphrase on Replace stays on the preview; at 0 tries the field goes', async () => {
    const { user } = await openBackups('on');
    const page = await openPreview(user, KEYS);
    await user.click(page.getByRole('button', { name: 'Skip notes-site' }));
    await user.click(page.getByRole('button', { name: 'Skip old-tool' }));
    await fill(user, page.getByLabelText('Passphrase'), MOCK_PASSPHRASE);
    await user.click(page.getByRole('button', { name: 'Unlock' }));
    await page.findByText(/^Unlocked\./);
    answer(/\/restore$/, () => jsonResponse(422, { error: 'wrong passphrase', tries_left: 0 }));
    await replace(user, page);
    expect((await page.findByRole('alert')).textContent).toBe(
      'Wrong passphrase. No tries left; import without keys and tokens.',
    );
    expect(page.queryByLabelText('Passphrase')).toBeNull();
    expect(page.getByRole<HTMLButtonElement>('button', { name: 'Replace UAM data' }).disabled).toBe(true);
  });

  test('a refused restore after an unlock locks the keys again', async () => {
    const { user } = await openBackups('on');
    const page = await openPreview(user, KEYS);
    await user.click(page.getByRole('button', { name: 'Skip notes-site' }));
    await user.click(page.getByRole('button', { name: 'Skip old-tool' }));
    await fill(user, page.getByLabelText('Passphrase'), MOCK_PASSPHRASE);
    await user.click(page.getByRole('button', { name: 'Unlock' }));
    await page.findByText(/^Unlocked\./);
    answer(/\/restore$/, () => jsonResponse(409, { error: 'a newer UAM made this backup' }));
    await replace(user, page);
    expect((await page.findByRole('alert')).textContent).toBe('Could not import: a newer UAM made this backup');
    expect(page.getByText('Unlock the keys and tokens, or import without them.')).toBeTruthy();
  });

  test('a backup with a file outside the allowed paths cannot be previewed; the server says why', async () => {
    const { user } = await openBackups('on');
    answer(/\/preview$/, () => jsonResponse(422, { error: 'backup entry "uam/byom.key" is not allowed' }));
    await user.click(await screen.findByRole('button', { name: `Actions for ${OLD}` }));
    await user.click(await screen.findByRole('menuitem', { name: 'Import…' }));
    const page = within(await screen.findByRole('region', { name: OLD }));
    expect((await page.findByRole('alert')).textContent).toBe(
      'Could not read this backup: backup entry "uam/byom.key" is not allowed',
    );
    expect(page.queryByRole('button', { name: 'Replace UAM data' })).toBeNull();
  });

  test('a restore during a Copilot CLI update is refused, and the page says an update is running', async () => {
    const { user } = await openBackups('on');
    const page = await openPreview(user, OLD);
    answer(/\/restore$/, () =>
      jsonResponse(409, { error: 'a Copilot CLI update is installing; restore again once it ends' }),
    );
    await replace(user, page);
    expect((await page.findByRole('alert')).textContent).toBe(
      'Could not import: a Copilot CLI update is installing; restore again once it ends',
    );
  });

  test('a restore whose restart was cancelled turns into a failed row with the reason, and the page stops waiting', async () => {
    await openBackups('on');
    await screen.findByText(OLD);
    const send = (detail: unknown) =>
      act(() => {
        backupEventsFor(api).dispatchEvent(new CustomEvent('backups', { detail }));
      });
    const restore = { id: 'a-1202', kind: 'restore', phase: 'restart', done_bytes: 1, total_bytes: 1, note: '' };
    await send({ seq: 2_000_000, running: restore });
    expect(await screen.findByRole('progressbar', { name: 'Restarting UAM…' })).toBeTruthy();
    expect(button('Make backup').disabled).toBe(true);
    await send({
      seq: 2_000_001,
      running: { ...restore, phase: 'failed', note: 'The restart was cancelled, so the backup was not restored.' },
    });
    expect(await screen.findByText('Restore failed')).toBeTruthy();
    expect(screen.getByText('The restart was cancelled, so the backup was not restored.')).toBeTruthy();
    expect(button('Dismiss the failed restore')).toBeTruthy();
    expect(button('Make backup').disabled).toBe(false);
  });

  test('a protected backup can leave a sixth of its kind: every listed backup shows', async () => {
    await openBackups('on');
    await screen.findByText(OLD);
    const items = Array.from({ length: 6 }, (_, i) => ({
      id: `e-${i}`,
      kind: 'export',
      name: `uam-backup-2026-12-0${i + 1}-1000.tar.gz`,
      size: 1024 * 1024,
      made_at: `2026-12-0${i + 1}T10:00:00`,
      secrets: 'none',
      usage_detail: false,
    }));
    await act(() => {
      backupEventsFor(api).dispatchEvent(
        new CustomEvent('backups', { detail: { seq: 3_000_000, running: null, items } }),
      );
    });
    await waitFor(() => expect(list().getAllByRole('listitem')).toHaveLength(6));
  });

  test('passphrase tries belong to the sealed keys: a second upload of the same backup shares them', async () => {
    const { user } = await openBackups('on');
    let page = await openPreview(user, KEYS);
    await fill(user, page.getByLabelText('Passphrase'), 'not the one');
    await user.click(page.getByRole('button', { name: 'Unlock' }));
    expect((await page.findByRole('alert')).textContent).toBe('Wrong passphrase. 4 tries left.');
    await user.click(page.getByRole('button', { name: 'Backups' }));
    // The same backup, uploaded again, keeps the count.
    const file = new File(['keys and more'], KEYS, { type: 'application/gzip' });
    await user.upload(await screen.findByLabelText('Backup file'), file);
    page = within(await screen.findByRole('region', { name: KEYS }));
    expect(await page.findByText('4 tries left.')).toBeTruthy();
  });

  test('a failed passphrase check is said inside Keys and tokens', async () => {
    const { user } = await openBackups('on');
    const page = await openPreview(user, KEYS);
    answer(/\/preview$/, () => jsonResponse(500, { error: 'scrypt ran out of memory' }));
    await fill(user, page.getByLabelText('Passphrase'), 'anything at all');
    await user.click(page.getByRole('button', { name: 'Unlock' }));
    expect((await page.findByRole('alert')).textContent).toBe(
      'Could not check the passphrase: scrypt ran out of memory',
    );
    expect(page.getByLabelText<HTMLInputElement>('Passphrase').value).toBe('');
  });

  test('Upload backup sends the raw file and opens its preview; Backups goes back to its row', async () => {
    const { user } = await openBackups('empty');
    expect(await screen.findByText('No backups yet.')).toBeTruthy();
    const file = new File([new Uint8Array(2048)], 'from-laptop.tar.gz', { type: 'application/gzip' });
    await user.upload(screen.getByLabelText('Backup file'), file);
    const page = within(await screen.findByRole('region', { name: 'from-laptop.tar.gz' }));
    await user.click(page.getByRole('button', { name: 'Backups' }));
    expect(await screen.findByText('Export · 2 KB', { exact: false })).toBeTruthy();
    expect(document.activeElement?.getAttribute('aria-label')).toMatch(/^Actions for uam-backup-upload-/);
  });

  test('an upload is application/octet-stream with the file as the body; Cancel and leaving the page abort it', async () => {
    const { user } = await openBackups('on');
    await screen.findByText(OLD);
    const seen = stuckUploads();
    const file = new File([new Uint8Array(4)], 'slow.tar.gz');
    await user.upload(screen.getByLabelText('Backup file'), file);
    expect(await screen.findByRole('progressbar', { name: 'Uploading slow.tar.gz…' })).toBeTruthy();
    expect(seen.headers['Content-Type']).toBe('application/octet-stream');
    expect(seen.body).toBe(file);
    await user.click(button('Cancel the upload of slow.tar.gz'));
    await waitFor(() => expect(screen.queryByText('Uploading slow.tar.gz…')).toBeNull());
    expect(seen.aborts).toBe(1);
    expect(screen.queryByRole('alert')).toBeNull();

    await user.upload(screen.getByLabelText('Backup file'), file);
    await screen.findByText('Uploading slow.tar.gz…');
    await user.click(screen.getByRole('button', { name: 'Session stats', exact: true }));
    await waitFor(() => expect(seen.aborts).toBe(2));
  });
});
