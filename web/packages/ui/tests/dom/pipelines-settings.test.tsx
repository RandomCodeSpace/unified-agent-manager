import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { api } from '../../src/api';
import { pipelinesSummary } from '../../src/components/settings/pipelines';
import * as data from '../../src/mock/data';
import { renderApp } from './render';

/** Opens Settings › Pipelines & reviews and returns its section. */
async function opened() {
  const view = renderApp('#settings');
  await view.user.click(await screen.findByRole('button', { name: 'Pipelines & reviews', exact: true }));
  return { ...view, section: within(await screen.findByRole('region', { name: 'Pipelines & reviews' })) };
}

describe('Pipelines & reviews', () => {
  test('Send failed pipelines back to the thread is off by default, saves on, and shows a stored on', async () => {
    const { user, section, unmount } = await opened();
    const toggle = section.getByRole('switch', { name: 'Send failed pipelines back to the thread' });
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
        .getByRole('switch', { name: 'Send failed pipelines back to the thread' })
        .getAttribute('aria-checked'),
    ).toBe('true');
  });

  test('Send review comments back, Merge when green and Ship are off by default and save on, each alone', async () => {
    const { user, section } = await opened();
    const fetch = vi.spyOn(window, 'fetch');
    onTestFinished(() => fetch.mockRestore());
    for (const [name, body] of [
      ['Send review comments back to the thread', '{"review_feedback":true}'],
      ['Merge when green', '{"merge_when_green":true}'],
      ['Ship', '{"ship":true}'],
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
    const ship = section.getByRole('switch', { name: 'Ship' });
    expect(document.getElementById(ship.getAttribute('aria-describedby')!)?.textContent).toMatch(
      /Turned off, it ends the Ships that run/,
    );
    await user.click(ship);
    await waitFor(() => expect(ship.getAttribute('aria-checked')).toBe('false'));
  });

  test('Review by a second model is offered only while Ship is on, and is off by default', async () => {
    const { user, section } = await opened();
    const ship = section.getByRole('switch', { name: 'Ship' });
    const review = () => section.queryByRole('switch', { name: 'Review by a second model' });
    expect(review()).toBeNull();
    await user.click(ship);
    await waitFor(() => expect(review()?.getAttribute('aria-checked')).toBe('false'));

    const fetch = vi.spyOn(window, 'fetch');
    onTestFinished(() => fetch.mockRestore());
    await waitFor(() => expect(review()!.hasAttribute('data-disabled')).toBe(false));
    await user.click(review()!);
    await waitFor(() =>
      expect(
        fetch.mock.calls.some(
          ([url, init]) => url === '/api/settings' && init?.method === 'PATCH' && init.body === '{"ship_review":true}',
        ),
      ).toBe(true),
    );
    await waitFor(() => expect(review()!.getAttribute('aria-checked')).toBe('true'));
    await waitFor(() => expect(ship.hasAttribute('data-disabled')).toBe(false));
    await user.click(ship);
    await waitFor(() => expect(review()).toBeNull());

    expect(pipelinesSummary({ ship: true, ship_review: true })).toBe('2 of 6 on');
    expect(pipelinesSummary({ ship_review: true })).toBe('0 of 5 on');
  });

  test('Investigate failed GitLab pipelines saves on and off', async () => {
    const save = vi.spyOn(api, 'updateWebSettings');
    try {
      const { user } = renderApp('#settings');
      const rail = within(await screen.findByRole('navigation', { name: 'Settings sections' }));
      await user.click(rail.getByRole('button', { name: 'Pipelines & reviews' }));
      const toggle = await screen.findByRole('switch', { name: 'Investigate failed GitLab pipelines' });
      expect(toggle.getAttribute('aria-checked')).toBe('false');
      await user.click(toggle);
      await waitFor(() => expect(save).toHaveBeenLastCalledWith({ gitlab_auto_investigate: true }));
      await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
      await waitFor(() => expect(toggle.hasAttribute('data-disabled')).toBe(false));
      await user.click(toggle);
      await waitFor(() => expect(save).toHaveBeenLastCalledWith({ gitlab_auto_investigate: false }));
      await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
    } finally {
      save.mockRestore();
    }
  });

  test('a rejected automatic setting restores its saved value and explains the failure', async () => {
    const save = vi
      .spyOn(api, 'updateWebSettings')
      .mockRejectedValueOnce(new Error('The setting could not be persisted.'));
    try {
      const { user } = renderApp('#settings');
      const rail = within(await screen.findByRole('navigation', { name: 'Settings sections' }));
      await user.click(rail.getByRole('button', { name: 'Pipelines & reviews' }));
      const toggle = await screen.findByRole('switch', { name: 'Investigate failed GitLab pipelines' });
      await user.click(toggle);
      expect((await screen.findByRole('alert')).textContent).toContain('The setting could not be persisted.');
      expect(toggle.getAttribute('aria-checked')).toBe('false');
    } finally {
      save.mockRestore();
    }
  });
});
