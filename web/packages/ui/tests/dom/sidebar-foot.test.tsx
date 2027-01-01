// The sidebar's foot and the collapsed rail: the Usage gauge, the Threads at work and the version. In the mock, t7, t1, t8
// and t22 work, and one Background AI call runs.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { api, type AccountUsage, type Quota } from '../../src/api';
import { AppProvider, type AppContextValue } from '../../src/components/common';
import { UsageView } from './usage-view';
import * as data from '../../src/mock/data';
import { tokenPriceFixture, tokenUsageFixture } from '../../src/mock/token-usage';
import { renderApp, sidebar, taskRow } from './render';

beforeEach(() => {
  // The usage pace depends on the day of the month: mid-month, 4% used is under pace and shows no pace chip.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-15T12:00:00Z'));
  vi.spyOn(api, 'tokenPrices').mockResolvedValue(tokenPriceFixture());
  vi.spyOn(api, 'tokenUsage').mockResolvedValue(tokenUsageFixture());
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const QUOTA: Quota = {
  provider: 'copilot',
  type: 'ai_credits',
  used: 280,
  entitlement: 7000,
  remaining_percent: 96,
  unlimited: false,
  overage: 0,
};

describe('Usage', () => {
  const gauge = (quotas: Quota[]) => {
    render(
      <AppProvider value={{ meta: null } as AppContextValue} usage={{ quotas, stale: false } as AccountUsage}>
        <UsageView />
      </AppProvider>,
    );
    return screen.getByRole('button', { name: /^Usage/ });
  };

  test('the button shows what is left; its tip and its description say of what, and Enter opens Usage', async () => {
    const user = userEvent.setup();
    const button = gauge([QUOTA]);
    expect(button.textContent).toBe('Usage96% left');
    expect(document.getElementById(button.getAttribute('aria-describedby')!)!.textContent).toMatch(
      /^AI credits: 96% left\. .*Resets in \d+ days$/,
    );
    await user.tab();
    const tip = within(await screen.findByRole('tooltip'));
    expect(tip.getByText('AI credits: 96% left')).toBeTruthy();
    expect(tip.getByText(/Resets in/)).toBeTruthy();
    await user.keyboard('{Enter}');
    await screen.findByRole('dialog', { name: 'Usage' });
    await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
  });

  test('an unknown allowance says so', () => {
    const button = gauge([]);
    expect(button.textContent).toBe('UsageN/A');
    expect(document.getElementById(button.getAttribute('aria-describedby')!)!.textContent).toBe(
      'Account usage unavailable',
    );
  });
});

test('the foot has Usage and the version, the count of the threads at work is above the list; the rail has Usage and the count', async () => {
  const { user } = renderApp();
  const nav = await sidebar();
  const foot = within(nav.getByRole('button', { name: /^Usage/ }).closest('footer')!);
  await foot.findByText('96%');
  expect(foot.getByText('dev-mock').hasAttribute('data-version')).toBe(true);
  expect(foot.queryByRole('button', { name: /working$/ })).toBeNull();
  // UAM's own calls of a model stay in the tip of the count.
  const count = nav.getByRole('button', { name: '4 working' });
  await user.hover(count);
  expect((await screen.findByRole('tooltip')).textContent).toBe('4 working, and 1 call of Background AI');
  await user.unhover(count);
  // Usage keeps to the allowance and the tokens.
  await user.click(foot.getByRole('button', { name: /^Usage/ }));
  await screen.findByRole('region', { name: 'Allowance' });
  expect(screen.queryByRole('region', { name: 'Now' })).toBeNull();
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Usage' })).toBeNull());
  await user.click((await sidebar()).getByRole('button', { name: /^Hide sidebar/ }));
  const rail = within(screen.getByRole('navigation', { name: 'Sidebar' }));
  expect(within(rail.getByRole('button', { name: /^Usage/ })).getByText('96%')).toBeTruthy();
  // The count opens the list with only these, each with what it does now.
  await user.click(rail.getByRole('button', { name: '4 working' }));
  await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('4 threads work'));
  expect(screen.getByText('Background AI makes 1 call now')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Fix re-attach redraw regression' }));
  await waitFor(() => expect(location.hash).toBe('#task=t1'));
});

describe('a count of the threads of all projects', () => {
  /** The list has only one project, and not all of the threads that are counted. */
  const filtered = (open: boolean) => {
    localStorage.setItem('uam.sidebar', String(open));
    localStorage.setItem('uam.projectFilter', '"p2"');
    const state = data.seed();
    Object.assign(
      state.tasks.find((t) => t.id === 't10')!,
      { settle_suggestion: 'The change is merged' },
    );
    vi.spyOn(data, 'seed').mockReturnValue(state);
    return renderApp('#task=t10');
  };
  const counts = [
    ['4 working', '4 threads work', 't1'],
    ['1 can settle', '1 can settle', 't10'],
  ];

  test.each(counts)('on the rail "%s" shows them all, also those of other projects', async (name, title, id) => {
    const { user } = filtered(false);
    const rail = within(await screen.findByRole('navigation', { name: 'Sidebar' }));
    await user.click(await rail.findByRole('button', { name }));
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(title));
    expect(taskRow(id)).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Projects: All projects' })).toBeTruthy();
  });

  test.each(counts)('at the list "%s" does the same, and a second press keeps all projects', async (name, _, id) => {
    const { user } = filtered(true);
    const count = await screen.findByRole('button', { name });
    expect(taskRow(id)).toBeNull();
    await user.click(count);
    await waitFor(() => expect(taskRow(id)).not.toBeNull());
    expect(taskRow('t6')).toBeNull();
    await user.click(screen.getByRole('button', { name }));
    await waitFor(() => expect(taskRow('t6')).not.toBeNull());
  });
});

test('nothing on the rail counts while no thread works', async () => {
  localStorage.setItem('uam.sidebar', 'false');
  const state = data.seed();
  state.tasks = state.tasks.filter((t) => t.id === 't10');
  vi.spyOn(data, 'seed').mockReturnValue(state);
  renderApp('#task=t10');
  const rail = within(await screen.findByRole('navigation', { name: 'Sidebar' }));
  await rail.findByRole('button', { name: 'Home' });
  expect(rail.queryByRole('button', { name: /working$/ })).toBeNull();
});
