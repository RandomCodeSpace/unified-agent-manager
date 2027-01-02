import { waitFor, within } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import * as mockData from '../../src/mock/data';
import { modelButton, openTask, openDetails } from './render';

/** Thread t3 with `used` of 200K tokens in its context. */
function contextAt(used: number) {
  const state = mockData.seed();
  state.tasks.find((t) => t.id === 't3')!.context = { used, limit: 200_000 };
  vi.spyOn(mockData, 'seed').mockReturnValue(state);
  onTestFinished(() => vi.restoreAllMocks());
}

test.each([
  [50_000, 'info'],
  [168_000, 'attention'],
  [192_000, 'danger'],
])('at %i tokens the ring says the share, in a tone once it is nearly full, and opens its page', async (used, tone) => {
  contextAt(used);
  const { user } = await openTask('t3');
  const pct = Math.round((used / 200_000) * 100);
  const ring = document.getElementById('composer-context')!;
  expect(ring.getAttribute('aria-label')).toBe(`Context ${pct}% used. Thread details`);
  expect(ring.querySelector('.nd-progress-circle')!.getAttribute('data-tone')).toBe(tone);
  // The number stays quiet until the context is nearly full; the permission button never says it.
  expect(within(ring).getByText(`${pct}%`).getAttribute('data-tone')).toBe(pct >= 80 ? tone : null);
  expect(await modelButton(/, Permissions: Safe$/)).toBeTruthy();
  // Its tip has the tokens.
  await user.hover(ring);
  await waitFor(() =>
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(`${used / 1000}K of 200K tokens`),
  );
  expect((await openDetails(user, 'Context')).getByRole('region', { name: 'Context' })).toBeTruthy();
});
