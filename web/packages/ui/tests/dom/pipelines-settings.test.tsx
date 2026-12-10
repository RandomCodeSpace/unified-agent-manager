import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import * as data from '../../src/mock/data';
import { renderApp } from './render';

/** Opens Settings › GitHub Copilot and returns the Pipelines and reviews section. */
async function opened() {
  const view = renderApp('#settings');
  await view.user.click(await screen.findByRole('button', { name: 'GitHub Copilot', exact: true }));
  return { ...view, section: within(await screen.findByRole('region', { name: 'Pipelines and reviews' })) };
}

describe('Pipelines and reviews', () => {
  test('Send failed pipelines back to the Thread is off by default, saves on, and shows a stored on', async () => {
    const { user, section, unmount } = await opened();
    const toggle = section.getByRole('switch', { name: 'Send failed pipelines back to the Thread' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(document.getElementById(toggle.getAttribute('aria-describedby')!)?.textContent).toMatch(
      /At most 2 rounds before your next message/,
    );
    const fetch = vi.spyOn(window, 'fetch');
    onTestFinished(() => fetch.mockRestore());
    await user.click(toggle);
    await waitFor(() =>
      expect(
        fetch.mock.calls.some(
          ([url, init]) => url === '/api/settings' && init?.method === 'PATCH' && init.body === '{"ci_fix_loop":true}',
        ),
      ).toBe(true),
    );
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    fetch.mockRestore();
    unmount();

    const state = data.seed();
    state.settings.ci_fix_loop = true;
    const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
    onTestFinished(() => seed.mockRestore());
    const again = await opened();
    expect(
      again.section
        .getByRole('switch', { name: 'Send failed pipelines back to the Thread' })
        .getAttribute('aria-checked'),
    ).toBe('true');
  });

  test('Send review comments back and Merge when green are off by default and save on, each alone', async () => {
    const { user, section } = await opened();
    const fetch = vi.spyOn(window, 'fetch');
    onTestFinished(() => fetch.mockRestore());
    for (const [name, body] of [
      ['Send review comments back to the Thread', '{"review_feedback":true}'],
      ['Merge when green', '{"merge_when_green":true}'],
    ]) {
      const toggle = section.getByRole('switch', { name });
      expect(toggle.getAttribute('aria-checked')).toBe('false');
      await user.click(toggle);
      await waitFor(() =>
        expect(
          fetch.mock.calls.some(
            ([url, init]) => url === '/api/settings' && init?.method === 'PATCH' && init.body === body,
          ),
        ).toBe(true),
      );
      await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    }
    expect(
      document.getElementById(
        section.getByRole('switch', { name: 'Merge when green' }).getAttribute('aria-describedby')!,
      )?.textContent,
    ).toMatch(/never forced, never as an admin, never past a rule/);
  });
});
