// The sidebar's foot and the collapsed rail: the Usage gauge, the Threads at work and the version. In the mock, t7, t1, t8
// and t22 work, and one Background AI call runs.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { api, type AccountUsage, type Project, type Quota, type SessionSummary } from '../../src/api';
import { AppProvider, type AppContextValue } from '../../src/components/common';
import { WorkingButton } from '../../src/components/sidebar/working';
import { TaskList } from '../../src/components/taskActions';
import { UsageButton } from '../../src/components/UsageButton';
import { Page } from '../../src/lib/page';
import { tokenPriceFixture, tokenUsageFixture } from '../../src/mock/token-usage';
import { initialState, type State } from '../../src/state';
import { createPageStore } from '../../src/state/pageStore';
import { renderApp, sidebar } from './render';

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
        <UsageButton />
      </AppProvider>,
    );
    return screen.getByRole('button', { name: /^Usage/ });
  };

  test('the button shows what is left; its tip and its description say of what, and Enter opens Usage', async () => {
    const user = userEvent.setup();
    const button = gauge([QUOTA]);
    expect(button.textContent).toBe('Usage96%');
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

describe('the Threads at work, on the rail', () => {
  const PROJECTS = [{ id: 'p', name: 'Shop', badge: { text: 'S', color: 'blue' } }] as unknown as Project[];
  const at = (id: string, name: string, state = 'working') => ({
    id,
    name,
    state,
    project_id: 'p',
    model: 'claude-opus-5.5',
    updated_at: '2026-10-15T11:59:00Z',
  });
  const SESSIONS = [
    at('a', 'Fix the login page'),
    at('c', 'Run the suite'),
    at('d', 'Audit the pages'),
    at('e', 'Between two steps'),
    at('f', 'Quiet thread', 'completed'),
  ] as unknown as SessionSummary[];

  function setup(state: Partial<State>, sessions = SESSIONS) {
    const openTask = vi.fn();
    const page = createPageStore(
      { ...initialState, sessions, projects: PROJECTS, ...state },
      { append: () => {}, set: () => {}, delete: () => {} },
    );
    const view = render(
      <Page.Provider value={page}>
        <TaskList.Provider value={{ sessions, projects: PROJECTS, openTask }}>
          <WorkingButton />
        </TaskList.Provider>
      </Page.Provider>,
    );
    return { view, openTask, user: userEvent.setup() };
  }

  test('nothing is there while no thread works', () => {
    expect(setup({}, SESSIONS.slice(4)).view.container.textContent).toBe('');
  });

  test('the list says what each thread does now, and a press opens the thread', async () => {
    const { user, openTask } = setup({
      doing: {
        a: { kind: 'model' },
        c: { kind: 'local', tool: 'bash', detail: 'npm test' },
        d: { kind: 'local', by: 'subagent' },
      },
      modelCalls: { threads: 1, subagents: 1, background: 2, local: 1, busy: 4 } as State['modelCalls'],
    });
    await user.click(screen.getByRole('button', { name: '4 working' }));
    const dialog = await screen.findByRole('dialog', { name: 'Working now' });
    expect(document.getElementById(dialog.getAttribute('aria-describedby')!)?.textContent).toBe('4 threads');
    const list = within(within(dialog).getByRole('list', { name: 'Threads at work' }));
    expect(
      list.getAllByRole('button').map((row) => [row.dataset.key, row.querySelector('.nd-items-state')?.textContent]),
    ).toEqual([
      ['a', 'Thinking'],
      ['c', 'Running tests npm test'],
      ['d', 'Waiting on subagents'],
      // A service that does not say what a thread does: its state alone.
      ['e', 'Working'],
    ]);
    expect(within(dialog).getByText('Background AI').closest('.nd-row')!.textContent).toMatch(
      /^Background AI\s*2 calls\s*$/,
    );
    await user.click(list.getByRole('button', { name: /^Run the suite/ }));
    expect(openTask).toHaveBeenCalledWith('c');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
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
  await user.click(nav.getByRole('button', { name: /^Hide sidebar/ }));
  const rail = within(screen.getByRole('navigation', { name: 'Sidebar' }));
  expect(within(rail.getByRole('button', { name: /^Usage/ })).getByText('96%')).toBeTruthy();
  await user.click(rail.getByRole('button', { name: '4 working' }));
  const list = within(await screen.findByRole('dialog', { name: 'Working now' }));
  expect(
    list.getByRole('button', { name: /^Audit every package for dead exports Working, In the background, 4 subagents/ }),
  ).toBeTruthy();
  await user.click(list.getByRole('button', { name: /^Fix re-attach redraw regression/ }));
  await waitFor(() => expect(location.hash).toBe('#task=t1'));
});
