import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import * as data from '../../src/mock/data';
import { renderApp } from './render';

describe('Child hand-off evidence setting', () => {
  test("Report child threads' checks and merge conflicts is off by default, saves on, and shows a stored on", async () => {
    const opened = async () => {
      const view = renderApp('#settings');
      await view.user.click(await screen.findByRole('button', { name: 'Conversation', exact: true }));
      const section = within(await screen.findByRole('region', { name: 'Conversation' }));
      return {
        ...view,
        toggle: section.getByRole('switch', { name: "Report child threads' checks and merge conflicts" }),
      };
    };

    const { user, toggle, unmount } = await opened();
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(document.getElementById(toggle.getAttribute('aria-describedby')!)?.textContent).toMatch(
      /read-only merge check against your branch/,
    );

    const fetch = vi.spyOn(window, 'fetch');
    onTestFinished(() => fetch.mockRestore());
    await user.click(toggle);
    await waitFor(() =>
      expect(
        fetch.mock.calls.some(
          ([url, init]) =>
            url === '/api/settings' && init?.method === 'PATCH' && init.body === '{"handoff_evidence":true}',
        ),
      ).toBe(true),
    );
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    fetch.mockRestore();
    unmount();

    // A service that stored the setting on shows it on from the start.
    const state = data.seed();
    state.settings.handoff_evidence = true;
    const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
    onTestFinished(() => seed.mockRestore());
    expect((await opened()).toggle.getAttribute('aria-checked')).toBe('true');
  });
});
