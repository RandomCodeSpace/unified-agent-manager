import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import * as data from '../../src/mock/data';
import { renderApp } from './render';

describe('Retitle Threads setting', () => {
  test('Retitle Threads as they change is off by default in Background AI, saves on, and shows a stored on', async () => {
    const opened = async () => {
      const view = renderApp('#settings');
      await view.user.click(await screen.findByRole('button', { name: 'Background AI', exact: true }));
      const section = within(await screen.findByRole('region', { name: 'Background AI' }));
      return { ...view, toggle: section.getByRole('switch', { name: 'Retitle Threads as they change' }) };
    };

    const { user, toggle, unmount } = await opened();
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(document.getElementById(toggle.getAttribute('aria-describedby')!)?.textContent).toMatch(
      /Every third reply, the Decision model checks the title/,
    );

    const fetch = vi.spyOn(window, 'fetch');
    onTestFinished(() => fetch.mockRestore());
    await user.click(toggle);
    await waitFor(() =>
      expect(
        fetch.mock.calls.some(
          ([url, init]) =>
            url === '/api/settings' && init?.method === 'PATCH' && init.body === '{"retitle_threads":true}',
        ),
      ).toBe(true),
    );
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    fetch.mockRestore();
    unmount();

    // A service that stored the setting on shows it on from the start.
    const state = data.seed();
    state.settings.retitle_threads = true;
    const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
    onTestFinished(() => seed.mockRestore());
    expect((await opened()).toggle.getAttribute('aria-checked')).toBe('true');
  });

  test('Find a setting finds the switch on the Background AI page', async () => {
    const { user } = renderApp('#settings');
    const rail = () => within(screen.getByRole('navigation', { name: 'Settings sections' }));
    await screen.findByRole('heading', { level: 1, name: 'Settings' });
    await user.type(rail().getByRole('searchbox', { name: 'Find a setting' }), 'retitle');
    expect(rail().getByRole('button', { name: 'Background AI' })).toBeTruthy();
    expect(rail().queryByRole('button', { name: 'Conversation', exact: true })).toBeNull();
  });
});
