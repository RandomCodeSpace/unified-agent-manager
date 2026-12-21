import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import * as data from '../../src/mock/data';
import { renderApp } from './render';

const rows = [
  {
    name: 'Allow all starts threads without asking',
    defaultOn: true,
    key: 'allow_all_launch',
    help: /A thread with a budget always asks/,
  },
  {
    name: 'Allow all takes recommended choices',
    key: 'allow_all_decide',
    defaultOn: false,
    help: /It still needs your authorization to delete data, push, merge or spend outside the thread’s budget\./,
  },
] as const;

describe('the Allow all switches in High risk', () => {
  for (const row of rows) {
    test(`${row.name} shows its default and scope, saves a change and reloads it`, async () => {
      const opened = async () => {
        const view = renderApp('#settings');
        await view.user.click(await screen.findByRole('button', { name: 'Conversation', exact: true }));
        const card = within(await screen.findByRole('region', { name: 'High risk' }));
        return { ...view, toggle: card.getByRole('switch', { name: row.name }) };
      };

      const { user, toggle, unmount } = await opened();
      expect(toggle.getAttribute('aria-checked')).toBe(String(row.defaultOn));
      expect(document.getElementById(toggle.getAttribute('aria-describedby')!)?.textContent).toMatch(row.help);

      const fetch = vi.spyOn(window, 'fetch');
      onTestFinished(() => fetch.mockRestore());
      await user.click(toggle);
      await waitFor(() =>
        expect(
          fetch.mock.calls.some(
            ([url, init]) =>
              url === '/api/settings' &&
              init?.method === 'PATCH' &&
              init.body === JSON.stringify({ [row.key]: !row.defaultOn }),
          ),
        ).toBe(true),
      );
      await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe(String(!row.defaultOn)));
      fetch.mockRestore();
      unmount();

      // A reload uses the saved choice.
      const state = data.seed();
      state.settings[row.key] = !row.defaultOn;
      const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
      onTestFinished(() => seed.mockRestore());
      expect((await opened()).toggle.getAttribute('aria-checked')).toBe(String(!row.defaultOn));
    });
  }
});
