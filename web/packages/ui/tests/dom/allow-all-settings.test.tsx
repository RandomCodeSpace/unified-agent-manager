import { waitFor, within } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import { checked } from './render';
import { lastPatch, openSettings, savedSettings, setting } from './settings-page';

test('Allow all has one launch preference, with the other risks, and no separate switch for routine choices', async () => {
  const opened = async () => {
    const view = await openSettings('Features');
    const risks = within(view.page.getByRole('group', { name: 'High risk' }));
    expect(risks.getAllByRole('switch')).toHaveLength(5);
    expect(risks.queryByRole('switch', { name: /takes recommended choices/ })).toBeNull();
    return { ...view, risks, toggle: risks.getByRole('switch', { name: 'Start threads without confirmation' }) };
  };
  const { user, risks, toggle, unmount } = await opened();
  expect(checked(toggle)).toBe('true');
  expect(document.getElementById(toggle.getAttribute('aria-describedby')!)?.textContent).toMatch(
    /starts the threads that it finds necessary, up to five at a time/,
  );
  // The complete rule is one press away.
  await user.click(within(setting('allow-all-launch')).getByRole('button', { name: /^More/ }));
  expect(risks.getByText(/A thread with a budget always asks.*On by default/)).toBeTruthy();
  // On, it has the ground of a warning; off, it has not.
  expect(setting('allow-all-launch').hasAttribute('data-risk')).toBe(true);

  const fetch = vi.spyOn(window, 'fetch');
  onTestFinished(() => fetch.mockRestore());
  await user.click(toggle);
  await waitFor(() => expect(lastPatch(fetch)).toBe('{"allow_all_launch":false}'));
  await waitFor(() => expect(checked(toggle)).toBe('false'));
  expect(setting('allow-all-launch').hasAttribute('data-risk')).toBe(false);
  fetch.mockRestore();
  unmount();

  // A reload uses the saved choice.
  savedSettings({ allow_all_launch: false });
  expect(checked((await opened()).toggle)).toBe('false');
});
