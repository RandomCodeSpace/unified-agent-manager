// Settings → Server → Backups (mock D): the switch, Make backup, the list, the running row, Upload backup, the import
// preview page and the banner after the restart, through the in-browser fake (src/mock/backups.ts).
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import { MOCK_PASSPHRASE } from '../../src/mock/backups';
import { fill, renderApp, type User } from './render';

afterEach(() => sessionStorage.clear());

async function openBackups(scenario?: string) {
  const rendered = renderApp(scenario ? `?backups=${scenario}#settings` : '#settings');
  await screen.findByRole('heading', { level: 1, name: 'Settings' });
  await rendered.user.click(screen.getByRole('button', { name: 'Backups', exact: true }));
  return rendered;
}

const list = () => within(screen.getByRole('list', { name: 'Backups' }));
const row = (name: string | RegExp) => list().getByText(name).closest('li')!;

async function openPreview(user: User, name: string) {
  await user.click(await screen.findByRole('button', { name: `Actions for ${name}` }));
  await user.click(await screen.findByRole('menuitem', { name: 'Import…' }));
  return screen.findByRole('region', { name: name });
}

describe('Settings → Backups', () => {
  test('with the switch off the page is its title and switch; turning it on lists the backups', async () => {
    const { user } = await openBackups();
    const toggle = await screen.findByRole('switch', { name: 'Backups' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText(/Copilot sign-in never leaves this machine/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Make backup' })).toBeNull();
    expect(screen.queryByRole('list', { name: 'Backups' })).toBeNull();
    await user.click(toggle);
    expect(await screen.findByRole('button', { name: 'Make backup' })).toBeTruthy();
    expect(await screen.findByText('uam-backup-2026-12-11-0915.tar.gz')).toBeTruthy();
    expect(
      screen.getByText('14 Projects, 398 Threads, 6 Routines, settings, daily usage totals and SDD org files.'),
    ).toBeTruthy();
  });

  test('each export row has Download and the automatic row Restore; … deletes after a confirm', async () => {
    const { user } = await openBackups('on');
    await screen.findByText('uam-backup-2026-12-11-0915.tar.gz');
    const exported = within(row('uam-backup-2026-12-11-0915.tar.gz'));
    const download = exported.getByRole('link', { name: 'Download uam-backup-2026-12-11-0915.tar.gz' });
    expect(download.getAttribute('href')).toBe('/api/backups/b-1211/download');
    expect(exported.getByText(/^Export · 30\.2 MB · /)).toBeTruthy();
    const automatic = within(row('Before import, 2 Dec 2026'));
    expect(automatic.getByRole('button', { name: 'Restore' })).toBeTruthy();
    expect(automatic.queryByRole('link', { name: /Download/ })).toBeNull();

    await user.click(exported.getByRole('button', { name: 'Actions for uam-backup-2026-12-11-0915.tar.gz' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete…' }));
    const dialog = within(
      await screen.findByRole('alertdialog', { name: 'Delete uam-backup-2026-12-11-0915.tar.gz?' }),
    );
    await user.click(dialog.getByRole('button', { name: 'Delete backup' }));
    await waitFor(() => expect(screen.queryByText('uam-backup-2026-12-11-0915.tar.gz')).toBeNull());
  });

  test('Make backup shows the run as a row with its progress, then marks the finished file', async () => {
    const { user } = await openBackups('on');
    await user.click(await screen.findByRole('button', { name: 'Make backup' }));
    const running = await screen.findByText('Making backup…');
    expect(within(running.closest('li')!).getByRole('button', { name: 'Cancel' })).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Make backup' }).disabled).toBe(true);
    await waitFor(() => expect(screen.queryByText('Making backup…')).toBeNull(), { timeout: 3000 });
    const done = list().getAllByRole('listitem')[0];
    expect(done.className).toContain('bg-fill');
    expect(within(done).getByRole('link', { name: /^Download uam-backup-/ }).className).toContain('bg-accent-fill');
  });

  test('Cancel on a running backup stops it', async () => {
    const { user } = await openBackups('running');
    const running = await screen.findByText('Making backup…');
    expect(screen.getByText('Export · 19.4 MB so far, about 32.0 MB in all')).toBeTruthy();
    await user.click(within(running.closest('li')!).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByText('Making backup…')).toBeNull());
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Make backup' }).disabled).toBe(false);
  });

  test('Include keys and tokens asks for a passphrase twice and warns it cannot be recovered', async () => {
    const { user } = await openBackups('on');
    const make = await screen.findByRole<HTMLButtonElement>('button', { name: 'Make backup' });
    await user.click(screen.getByRole('checkbox', { name: /Include keys and tokens/ }));
    expect(screen.getByText('UAM cannot recover this passphrase.')).toBeTruthy();
    expect(make.disabled).toBe(true);
    await fill(user, screen.getByLabelText('Passphrase'), 'long enough phrase');
    await fill(user, screen.getByLabelText('Confirm passphrase'), 'long enough phrase!');
    expect((await screen.findByRole('alert')).textContent).toBe('The passphrases do not match.');
    expect(make.disabled).toBe(true);
    await user.type(screen.getByLabelText('Confirm passphrase'), '{Backspace}');
    expect(make.disabled).toBe(false);
    await user.click(make);
    expect(await screen.findByText('Making backup…')).toBeTruthy();
  });

  test('the import preview: counts, a same-remote folder prefilled, versions, then Replace after a confirm and the banner', async () => {
    const { user } = await openBackups('on');
    const page = within(await openPreview(user, 'uam-backup-2026-12-11-0915.tar.gz'));
    expect(page.getByRole('navigation', { name: 'Breadcrumb' }).textContent).toContain('Import preview');
    expect(page.getByText(/Keys and tokens left out\./)).toBeTruthy();
    expect(page.getByText('398')).toBeTruthy();
    expect(page.getByText('13 Project folders found on this machine')).toBeTruthy();
    const ledger = within(page.getByRole('group', { name: 'ledger-app' }));
    expect(ledger.getByRole<HTMLInputElement>('textbox', { name: 'New folder for ledger-app' }).value).toBe(
      '/srv/work/ledger-app',
    );
    expect(ledger.getByText('Folder found. Same remote, github.com/acme/ledger-app.')).toBeTruthy();
    expect(
      page.getByText(
        /Copilot CLI 1\.0\.128 made it; this machine has 1\.0\.127\. Update the CLI before you resume Threads\./,
      ),
    ).toBeTruthy();
    expect(page.getByText('~/.config/uam.pre-import-2026-12-18-1102')).toBeTruthy();
    expect(page.getByText('2 MCP servers with OAuth')).toBeTruthy();

    await user.click(page.getByRole('button', { name: 'Replace UAM data' }));
    const dialog = within(await screen.findByRole('alertdialog', { name: 'Replace UAM data?' }));
    await user.click(dialog.getByRole('button', { name: 'Replace UAM data' }));
    expect(await screen.findByText('Replacing UAM data. UAM restarts when it is done.')).toBeTruthy();
    expect(
      await screen.findByText('Imported 14 Projects, 398 Threads and 6 Routines', undefined, { timeout: 5000 }),
    ).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Sign in to Copilot' }));
    await waitFor(() =>
      expect(document.querySelector('[data-settings-page="copilot"]')?.getAttribute('aria-current')).toBe('page'),
    );
  });

  test('the remap: Skip, then an empty folder holds Replace back until a folder is chosen', async () => {
    const { user } = await openBackups('on');
    const page = within(await openPreview(user, 'uam-backup-2026-12-11-0915.tar.gz'));
    const ledger = within(page.getByRole('group', { name: 'ledger-app' }));
    await user.click(ledger.getByRole('button', { name: 'Skip' }));
    expect(ledger.getByText('Skipped. It comes in archived, with its Threads.')).toBeTruthy();
    expect(page.getByRole<HTMLButtonElement>('button', { name: 'Replace UAM data' }).disabled).toBe(false);
    await user.click(ledger.getByRole('button', { name: 'Use a folder' }));
    const field = ledger.getByRole<HTMLInputElement>('textbox', { name: 'New folder for ledger-app' });
    await user.clear(field);
    expect(page.getByText('Choose a folder or Skip for 1 Project.')).toBeTruthy();
    expect(page.getByRole<HTMLButtonElement>('button', { name: 'Replace UAM data' }).disabled).toBe(true);
    await fill(user, field, '/srv/other/ledger');
    expect(ledger.queryByText(/Folder found/)).toBeNull();
    expect(page.getByRole<HTMLButtonElement>('button', { name: 'Replace UAM data' }).disabled).toBe(false);
    await user.click(ledger.getByRole('button', { name: 'Choose' }));
    expect(ledger.getByRole('button', { name: 'Choose' }).getAttribute('aria-expanded')).toBe('true');
    await user.click(page.getByRole('button', { name: 'Backups' }));
    expect(await screen.findByRole('button', { name: 'Make backup' })).toBeTruthy();
  });

  test('keys and tokens: a wrong passphrase says the tries left; the right one unlocks; or import without them', async () => {
    const { user } = await openBackups('on');
    const page = within(await openPreview(user, 'uam-backup-2026-12-04-1720.tar.gz'));
    expect(page.getByText('5 tries left.')).toBeTruthy();
    expect(page.getByText('Unlock the keys and tokens, or import without them.')).toBeTruthy();
    expect(page.getByRole<HTMLButtonElement>('button', { name: 'Replace UAM data' }).disabled).toBe(true);
    await fill(user, page.getByLabelText('Passphrase'), 'not the one');
    await user.click(page.getByRole('button', { name: 'Unlock' }));
    expect((await page.findByRole('alert')).textContent).toBe('Wrong passphrase. 4 tries left.');

    await user.click(page.getByRole('checkbox', { name: 'Import without keys and tokens' }));
    expect(page.getByRole<HTMLButtonElement>('button', { name: 'Replace UAM data' }).disabled).toBe(false);
    await user.click(page.getByRole('checkbox', { name: 'Import without keys and tokens' }));

    await user.clear(page.getByLabelText('Passphrase'));
    await fill(user, page.getByLabelText('Passphrase'), MOCK_PASSPHRASE);
    await user.click(page.getByRole('button', { name: 'Unlock' }));
    expect(await page.findByText(/^Unlocked\./)).toBeTruthy();
    expect(page.getByRole<HTMLButtonElement>('button', { name: 'Replace UAM data' }).disabled).toBe(false);
  });

  test('a wrong passphrase on Replace stays on the preview with the tries left', async () => {
    const { user } = await openBackups('on');
    const page = within(await openPreview(user, 'uam-backup-2026-12-04-1720.tar.gz'));
    await fill(user, page.getByLabelText('Passphrase'), MOCK_PASSPHRASE);
    await user.click(page.getByRole('button', { name: 'Unlock' }));
    await page.findByText(/^Unlocked\./);
    // The server refuses it at restore time (as when the passphrase changed under it).
    const mocked = window.fetch;
    window.fetch = async (input, init) =>
      String(input).endsWith('/restore')
        ? new Response(JSON.stringify({ error: 'wrong passphrase', tries_left: 0 }), { status: 422 })
        : mocked(input, init);
    try {
      await user.click(page.getByRole('button', { name: 'Replace UAM data' }));
      const dialog = within(await screen.findByRole('alertdialog', { name: 'Replace UAM data?' }));
      await user.click(dialog.getByRole('button', { name: 'Replace UAM data' }));
      expect((await page.findByRole('alert')).textContent).toBe(
        'Wrong passphrase. No tries left; import without keys and tokens.',
      );
      expect(page.queryByLabelText('Passphrase')).toBeNull();
    } finally {
      window.fetch = mocked;
    }
  });

  test('Upload backup sends the file and opens its preview', async () => {
    const { user } = await openBackups('empty');
    expect(await screen.findByText('No backups yet.')).toBeTruthy();
    const file = new File([new Uint8Array([0x1f, 0x8b])], 'from-laptop.tar.gz', { type: 'application/gzip' });
    await user.upload(screen.getByLabelText('Backup file'), file);
    expect(await screen.findByRole('region', { name: 'from-laptop.tar.gz' })).toBeTruthy();
  });

  test('Restore on the automatic row puts the earlier data back after a confirm', async () => {
    const { user } = await openBackups('on');
    await screen.findByText('Before import, 2 Dec 2026');
    await user.click(within(row('Before import, 2 Dec 2026')).getByRole('button', { name: 'Restore' }));
    const dialog = within(await screen.findByRole('alertdialog', { name: 'Restore Before import, 2 Dec 2026?' }));
    await user.click(dialog.getByRole('button', { name: 'Restore' }));
    expect(await screen.findByText('Replacing UAM data. UAM restarts when it is done.')).toBeTruthy();
    expect(await screen.findByText('Restored Before import, 2 Dec 2026', undefined, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sign in to Copilot' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('Restored Before import, 2 Dec 2026')).toBeNull();
  });

  test('after an import the banner leads to Copilot sign-in', async () => {
    await openBackups('imported');
    expect(await screen.findByText('Imported 14 Projects, 398 Threads and 6 Routines')).toBeTruthy();
    expect(screen.getByText('Threads cannot run until you sign in to GitHub Copilot.')).toBeTruthy();
  });
});
