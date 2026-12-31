// The line of the page while a disk UAM writes to is nearly full (lib/usePageLines.ts).
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import type { DiskLow } from '../../src/api';
import { lineWith, showNotices } from './notices';
import { renderApp, sidebar } from './render';
import { closeSettings, pageRow } from './settings-page';

const GB = 1024 ** 3;
const low = (over: Partial<DiskLow> = {}): DiskLow => ({
  of: 'worktrees',
  state: 'look',
  free_bytes: 1.8 * GB,
  ...over,
});
const line = '1.8 GB free. New worktrees need space.';

/** `undefined`: the service has not said yet how the disk is. */
function show(first: DiskLow | null | undefined) {
  const of = (disk: DiskLow | null | undefined) => ({ loaded: disk !== undefined, diskLow: disk ?? null });
  const view = showNotices(of(first));
  return { ...view, now: (disk: DiskLow | null | undefined) => view.set(of(disk)) };
}

/** The bar on screen; what a screen reader is told by itself is `said`. */
const bar = () => lineWith(/ free\. /);
const said = () => screen.getByRole('status').textContent;

test('a screen reader hears of the line when it appears and when the disk or the state changes, never of a new number', () => {
  const { now } = show(null);
  now(low());
  const live = screen.getByRole('status');
  expect(said()).toBe('Low space on the disk of the worktrees.');
  const changes = new MutationObserver(() => {});
  changes.observe(live, { characterData: true, childList: true, subtree: true });
  now(low({ free_bytes: 1.7 * GB }));
  expect(bar().textContent).toContain('1.7');
  expect(changes.takeRecords()).toHaveLength(0);
  // The bar itself is not read again at each number.
  expect(bar().closest('output, [role="status"], [role="alert"], [aria-live]')).toBeNull();
  expect(live.contains(bar())).toBe(false);
  now(low({ of: 'settings and worktrees' }));
  expect(said()).toBe('Low space on the disk.');
  now(low({ of: 'settings and worktrees', state: 'broken', free_bytes: 0 }));
  expect(said()).toBe('Almost no space on the disk.');
  expect(screen.getByRole('status')).toBe(live);
});

test('says how much is left and what needs it, and goes by itself when there is space', () => {
  const { container, opened, now } = show(null);
  expect(container.textContent).toBe('');
  now(low());
  expect(screen.getByText(line)).toBeTruthy();
  expect(bar().getAttribute('data-tone')).toBe('warning');
  expect(bar().textContent).toContain('Disk space low:');
  fireEvent.click(screen.getByRole('button', { name: 'Remove old worktrees' }));
  expect(opened).toHaveBeenLastCalledWith('worktrees');
  now(low({ of: 'settings', state: 'broken', free_bytes: 90 * 1024 ** 2 }));
  expect(screen.getByText('90 MB free. UAM needs space to save threads.')).toBeTruthy();
  expect(bar().getAttribute('data-tone')).toBe('danger');
  expect(bar().textContent).toContain('Disk almost full:');
  fireEvent.click(screen.getByRole('button', { name: 'Open Health' }));
  expect(opened).toHaveBeenLastCalledWith('health');
  now(low({ of: 'settings and worktrees', state: 'broken', free_bytes: 90 * 1024 ** 2 }));
  expect(screen.getByRole('button', { name: 'Remove old worktrees' })).toBeTruthy();
  now(null);
  expect(container.textContent).toBe('');
});

test('closed, it comes back when the state gets worse or after there was space, also after a reload', () => {
  const first = show(low());
  const close = () => fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  close();
  expect(first.container.textContent).toBe('');
  first.now(low({ free_bytes: 1.2 * GB }));
  expect(first.container.textContent).toBe('');
  first.unmount();

  // A reload: nothing is known until the service has said how the disk is.
  const later = show(undefined);
  later.now(low());
  expect(later.container.textContent).toBe('');
  later.now(low({ state: 'broken', free_bytes: 0 }));
  expect(screen.getByText('0 MB free. New worktrees need space.')).toBeTruthy();
  close();
  later.now(low());
  expect(later.container.textContent).toBe('');
  // Another disk is another line.
  later.now(low({ of: 'settings' }));
  expect(screen.getByText('1.8 GB free. UAM needs space to save threads.')).toBeTruthy();
  later.now(null);
  later.now(low());
  expect(screen.getByText(line)).toBeTruthy();
});

test('can be closed when the browser refuses storage', () => {
  const refuse = () => {
    throw new DOMException('refused', 'SecurityError');
  };
  const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(refuse);
  const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(refuse);
  onTestFinished(() => {
    get.mockRestore();
    set.mockRestore();
  });
  const { container } = show(low());
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(container.textContent).toBe('');
});

test('a frame of the service shows it above the message field, and its button opens the worktrees page; the gear opens Settings on the last page', async () => {
  // Settings loads with its first open, which takes longer than a test waits for a part of the page.
  await import('../../src/components/Settings');
  const { mock, user } = renderApp('#task=t3');
  await sidebar();
  mock.broadcast('disk_status', { disk_low: low() });
  await user.click(await screen.findByRole('button', { name: 'Remove old worktrees' }));
  const page = async (name: string) => expect((await pageRow(name)).getAttribute('aria-current')).toBe('page');
  await page('Projects and worktrees');
  await closeSettings(user);
  await user.click(await screen.findByRole('button', { name: /^Settings/ }));
  await page('Projects and worktrees');
  mock.broadcast('disk_status', {});
  await waitFor(() => expect(screen.queryByText(line)).toBeNull());
});
