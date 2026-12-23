// The line over every page while a disk UAM writes to is nearly full (components/DiskNotice.tsx).
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import type { DiskLow } from '../../src/api';
import { DiskNotice } from '../../src/components/DiskNotice';
import { renderApp, sidebar } from './render';

const GB = 1024 ** 3;
const low = (over: Partial<DiskLow> = {}): DiskLow => ({
  of: 'worktrees',
  state: 'look',
  free_bytes: 1.8 * GB,
  ...over,
});
const line = 'The disk of the worktrees has 1.8 GB left.';

function show(first: DiskLow | null | undefined) {
  const opened = vi.fn();
  const view = render(<DiskNotice disk={first} onOpen={opened} />);
  return {
    ...view,
    opened,
    now: (disk: DiskLow | null | undefined) => view.rerender(<DiskNotice disk={disk} onOpen={opened} />),
  };
}

/** The bar on screen; what a screen reader is told by itself is `said`. */
const bar = () => screen.getByRole('group', { name: 'Disk space' });
const said = () => screen.getByRole('status').textContent;

test('a screen reader hears of the line when it appears and when the disk or the state changes, never of a new number', () => {
  const { now } = show(null);
  const live = screen.getByRole('status');
  expect(said()).toBe('');
  now(low());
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
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(said()).toBe('');
  expect(screen.getByRole('status')).toBe(live);
});

test('says which disk and how much is left, and goes by itself when there is space', () => {
  const { container, opened, now } = show(null);
  expect(container.textContent).toBe('');
  now(low());
  expect(screen.getByText(line)).toBeTruthy();
  expect(bar().className).toContain('text-warning');
  fireEvent.click(screen.getByRole('button', { name: 'Remove old worktrees' }));
  expect(opened).toHaveBeenLastCalledWith('worktrees');
  now(low({ of: 'settings', state: 'broken', free_bytes: 90 * 1024 ** 2 }));
  expect(screen.getByText('The disk of the settings has 90 MB left.')).toBeTruthy();
  expect(bar().className).toContain('text-error');
  fireEvent.click(screen.getByRole('button', { name: 'Open Health' }));
  expect(opened).toHaveBeenLastCalledWith('health');
  // One disk for both needs no name.
  now(low({ of: 'settings and worktrees', state: 'broken', free_bytes: 90 * 1024 ** 2 }));
  expect(screen.getByText('The disk has 90 MB left.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Remove old worktrees' })).toBeTruthy();
  now(null);
  expect(container.textContent).toBe('');
});

test('closed, it comes back when the state gets worse or after there was space, also after a reload', () => {
  const first = show(low());
  const close = () => fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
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
  expect(screen.getByText('The disk of the worktrees has 0 MB left.')).toBeTruthy();
  close();
  later.now(low());
  expect(later.container.textContent).toBe('');
  // Another disk is another line.
  later.now(low({ of: 'settings' }));
  expect(screen.getByText('The disk of the settings has 1.8 GB left.')).toBeTruthy();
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
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(container.textContent).toBe('');
});

test('a frame of the service shows it over the pane, and its link opens the worktrees page; the gear opens Settings as before', async () => {
  const { mock, user } = renderApp();
  await sidebar();
  mock.broadcast('disk_status', { disk_low: low() });
  await user.click(await screen.findByRole('button', { name: 'Remove old worktrees' }));
  const page = async (name: string) =>
    expect((await screen.findByRole('button', { name, exact: true })).getAttribute('aria-current')).toBe('page');
  await page('Projects & worktrees');
  await user.click(screen.getByRole('button', { name: 'Close settings' }));
  await user.click(await screen.findByRole('button', { name: /^Settings/ }));
  await page('Features');
  mock.broadcast('disk_status', {});
  await waitFor(() => expect(screen.queryByText(line)).toBeNull());
});
