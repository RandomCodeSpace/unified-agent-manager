import { render, screen, waitFor, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import type { Interaction } from '../../src/api';
import { DecidedRow } from '../../src/components/Interactions';
import * as data from '../../src/mock/data';
import { renderApp } from './render';

test('Settings reviews held requests in Allow all by default and can turn it off', async () => {
  vi.restoreAllMocks();
  const state = data.seed();
  vi.spyOn(data, 'seed').mockReturnValue(state);
  const { user } = renderApp('#settings');
  const rail = within(await screen.findByRole('navigation', { name: 'Settings sections' }));
  await user.click(await rail.findByRole('button', { name: /^Conversation/ }));
  const card = within(await screen.findByRole('region', { name: 'High risk' }));
  const toggle = card.getByRole('switch', { name: 'Review held requests in Allow all' });
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  expect(document.getElementById(toggle.getAttribute('aria-describedby')!)?.textContent).toMatch(
    /name a credential file or UAM's own API always wait for you/,
  );
  await user.click(toggle);
  await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
  await waitFor(() => expect(state.settings.review_held).toBe(false));
  vi.restoreAllMocks();
});

test('a held request a reviewer approved reads as reviewed', () => {
  const ix: Interaction = {
    id: 'p',
    kind: 'permission',
    title: 'Run command',
    detail: 'eval "$BUILD"',
    state: 'answered',
    resolution: 'allowed (reviewed)',
    time: '2026-12-04T00:00:00Z',
  };
  render(<DecidedRow interaction={ix} />);
  expect(screen.getByText('reviewed')).toBeTruthy();
});
