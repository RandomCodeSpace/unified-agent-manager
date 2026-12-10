import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import * as data from '../../src/mock/data';
import { renderApp } from './render';

/** Opens Settings › GitHub Copilot and returns its Event triggers for routines switch. */
async function opened() {
  const view = renderApp('#settings');
  await view.user.click(await screen.findByRole('button', { name: 'GitHub Copilot', exact: true }));
  const section = within(await screen.findByRole('region', { name: 'Pipelines and reviews' }));
  return { ...view, toggle: section.getByRole('switch', { name: 'Event triggers for routines' }) };
}

describe('Event triggers for routines', () => {
  test('is off by default, saves on, and shows a stored on', async () => {
    const { user, toggle, unmount } = await opened();
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(document.getElementById(toggle.getAttribute('aria-describedby')!)?.textContent).toMatch(
      /checked every 5 minutes with gh or glab/,
    );
    const fetch = vi.spyOn(window, 'fetch');
    onTestFinished(() => fetch.mockRestore());
    await user.click(toggle);
    await waitFor(() =>
      expect(
        fetch.mock.calls.some(
          ([url, init]) =>
            url === '/api/settings' && init?.method === 'PATCH' && init.body === '{"routine_events":true}',
        ),
      ).toBe(true),
    );
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    fetch.mockRestore();
    unmount();

    const state = data.seed();
    state.settings.routine_events = true;
    const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
    onTestFinished(() => seed.mockRestore());
    expect((await opened()).toggle.getAttribute('aria-checked')).toBe('true');
  });
});
