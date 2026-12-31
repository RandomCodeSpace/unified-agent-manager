// Browser storage that refuses access (full quota, blocked site data) changes nothing on screen.
// Its own file: happy-dom binds the storage methods once the app has run, so the spies come first.
import { screen, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { openTask, sidebar, withUam } from './render';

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
