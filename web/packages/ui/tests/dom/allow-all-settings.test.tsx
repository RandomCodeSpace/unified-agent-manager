import { screen, waitFor, within } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import * as data from '../../src/mock/data';
import { renderApp } from './render';

test('Allow all has one launch preference and no separate switch for routine choices', async () => {
  const name = 'Start threads without confirmation in Allow all';
  const opened = async () => {
    const view = renderApp('#settings');
    await view.user.click(await screen.findByRole('button', { name: 'Conversation', exact: true }));
    const card = within(await screen.findByRole('region', { name: 'High risk' }));
    expect(card.queryByRole('switch', { name: /takes recommended choices/ })).toBeNull();
    return { ...view, toggle: card.getByRole('switch', { name }) };
  };

  const { user, toggle, unmount } = await opened();
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  expect(document.getElementById(toggle.getAttribute('aria-describedby')!)?.textContent).toMatch(
    /starts the threads you ask for.*without asking you first, up to five active ones.*A thread with a budget always asks.*On by default/,
  );

  const fetch = vi.spyOn(window, 'fetch');
  onTestFinished(() => fetch.mockRestore());
  await user.click(toggle);
  await waitFor(() =>
    expect(
      fetch.mock.calls.some(
        ([url, init]) =>
          url === '/api/settings' &&
          init?.method === 'PATCH' &&
          init.body === JSON.stringify({ allow_all_launch: false }),
      ),
    ).toBe(true),
  );
  await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
  fetch.mockRestore();
  unmount();

  // A reload uses the saved choice.
  const state = data.seed();
  state.settings.allow_all_launch = false;
  const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
  onTestFinished(() => seed.mockRestore());
  expect((await opened()).toggle.getAttribute('aria-checked')).toBe('false');
});
