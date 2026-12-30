// Browser storage that refuses access (full quota, blocked site data) changes nothing on screen.
// Its own file: happy-dom binds the storage methods once the app has run, so the spies come first.
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import type { Item } from '../../src/api';
import { Thinking } from '../../src/components/Transcript';
import { openTask, sidebar, withUam } from './render';

test('a thought renders closed when session storage refuses reads', () => {
  const refused = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new DOMException('Access is denied.', 'SecurityError');
  });
  const thought: Item = { id: 'think', kind: 'reasoning', time: '2026-10-08T12:00:00Z', text: 'Weighing it.' };
  render(<Thinking item={thought} streaming={false} endedAt="2026-10-08T12:00:02Z" />);
  // Its state is a hidden word in the name.
  expect(screen.getByRole('button', { name: 'Thought for 2s Done' }).getAttribute('aria-expanded')).toBe('false');
  expect(refused).toHaveBeenCalled();
  refused.mockRestore();
});

test('a thought still opens when session storage refuses writes', async () => {
  const refused = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
  });
  const thought: Item = { id: 'think-w', kind: 'reasoning', time: '2026-10-08T12:00:00Z', text: 'Weighing it.' };
  render(<Thinking item={thought} streaming={false} endedAt="2026-10-08T12:00:02Z" />);
  const toggle = screen.getByRole('button', { name: 'Thought for 2s Done' });
  const errors: unknown[] = [];
  const caught = (e: ErrorEvent) => errors.push(e.error);
  globalThis.addEventListener('error', caught);
  fireEvent.click(toggle);
  globalThis.removeEventListener('error', caught);
  expect(errors).toEqual([]);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(refused).toHaveBeenCalled();
  refused.mockRestore();
});

test('a refused write leaves the first render, an open Thread and the shelves working', async () => {
  const refused = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
  });
  const { user } = await openTask('t1');
  const settled = (await sidebar()).getByRole('button', { name: /^Settled/ });
  const open = settled.getAttribute('aria-expanded');
  await user.click(settled);
  await waitFor(() => expect(settled.getAttribute('aria-expanded')).not.toBe(open));
  expect(refused).toHaveBeenCalled();
  expect(screen.queryByText(withUam('UAM could not show this page'))).toBeNull();
  refused.mockRestore();
});
