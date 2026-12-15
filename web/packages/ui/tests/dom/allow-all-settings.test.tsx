import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import * as data from '../../src/mock/data';
import { renderApp } from './render';

const rows = [
  {
    name: 'Allow all starts threads in other projects',
    key: 'allow_all_launch',
    help: /another project you already added starts without asking you/,
  },
  {
    name: 'Allow all takes recommended choices',
    key: 'allow_all_decide',
    help: /It still asks before deleting data, pushing, merging or spending outside the thread\./,
  },
] as const;

describe('the Allow all switches in High risk', () => {
  for (const row of rows) {
    test(`${row.name} is off by default, says what it does, saves on, and shows a stored on`, async () => {
      const opened = async () => {
        const view = renderApp('#settings');
        await view.user.click(await screen.findByRole('button', { name: 'Conversation', exact: true }));
        const card = within(await screen.findByRole('region', { name: 'High risk' }));
        return { ...view, toggle: card.getByRole('switch', { name: row.name }) };
      };

      const { user, toggle, unmount } = await opened();
      expect(toggle.getAttribute('aria-checked')).toBe('false');
      expect(document.getElementById(toggle.getAttribute('aria-describedby')!)?.textContent).toMatch(row.help);

      const fetch = vi.spyOn(window, 'fetch');
      onTestFinished(() => fetch.mockRestore());
      await user.click(toggle);
      await waitFor(() =>
        expect(
          fetch.mock.calls.some(
            ([url, init]) => url === '/api/settings' && init?.method === 'PATCH' && init.body === `{"${row.key}":true}`,
          ),
        ).toBe(true),
      );
      await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
      fetch.mockRestore();
      unmount();

      // A service that stored the setting on shows it on from the start.
      const state = data.seed();
      state.settings[row.key] = true;
      const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
      onTestFinished(() => seed.mockRestore());
      expect((await opened()).toggle.getAttribute('aria-checked')).toBe('true');
    });
  }
});
