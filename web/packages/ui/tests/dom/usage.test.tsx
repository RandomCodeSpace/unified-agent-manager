import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { api } from '../../src/api';
import { AppProvider, dateTime, timeAgo, type AppContextValue } from '../../src/components/common';
import { UsageView } from './usage-view';
import { tokenPriceFixture, tokenUsageFixture } from '../../src/mock/token-usage';
import { composer, renderApp, sidebar, checked, withMouse } from './render';
import { closeSettings, openPage, toPage } from './settings-page';
import type { AccountUsage } from '../../src/api';

beforeEach(() => {
  vi.spyOn(api, 'tokenPrices').mockResolvedValue(tokenPriceFixture());
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const table = () => screen.findByRole('list', { name: 'Model usage' });
/** A number of the period under its name: "Total tokens", "Estimated cost", "Cache saving". */
const stat = (label: string) =>
  [...document.querySelectorAll('dl')]
    .find((dl) => dl.querySelector('dt')!.textContent.startsWith(label))
    ?.querySelector('dd')?.textContent;
const totals = () => within(screen.getByRole('list', { name: 'Total token split' }));
/** What the mark beside a name says. */
const explanation = async (user: ReturnType<typeof withMouse>, about: string) => {
  await user.click(screen.getByRole('button', { name: `About ${about}` }));
  return (await screen.findByRole('tooltip')).textContent;
};
const row = (name: string | RegExp) => screen.getByText(name, { selector: 'li [title]' }).closest('li')!;

describe('Usage window', () => {
  test.each([false, true])('/usage opens the account window with collapsed sidebar %s', async (collapsed) => {
    vi.spyOn(api, 'commands').mockResolvedValue([
      { name: 'usage', description: 'Show usage', kind: 'command', input_hint: '' },
    ]);
    vi.spyOn(api, 'command').mockResolvedValue({
      request_id: 'usage',
      status: 'accepted',
      time: new Date().toISOString(),
      command_result: { kind: 'action', action: 'usage' },
    });
    const { user } = renderApp('#task=t3');
    await screen.findByRole('region', { name: 'Conversation' });
    if (collapsed) await user.click(screen.getByRole('button', { name: /^Hide sidebar/ }));
    await user.type(composer(), '/usage');
    await within(await screen.findByRole('listbox', { name: 'Commands' })).findByRole('option', { name: /^\/usage/ });
    await user.keyboard('{Enter}{Enter}');
    expect(await screen.findByRole('region', { name: 'Allowance' })).toBeTruthy();
    const nav = within(screen.getByRole('navigation', { name: collapsed ? 'Sidebar' : 'Threads', hidden: true }));
    expect(nav.getByRole('button', { name: /^Usage/, hidden: true }).getAttribute('aria-expanded')).toBe('true');
    // The view behind it stays, with its address.
    expect(window.location.hash).toBe('#task=t3');
    expect(document.getElementById('composer-usage')).toBeNull();
  });

  test('moves the account allowance out of the composer and into Usage', async () => {
    // A weekday mid-month: before a month's first working day there is no pace to project.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-10-14T12:00:00Z') });
    const { user } = renderApp('#task=t20');
    const nav = await sidebar();
    const button = nav.getByRole('button', { name: /^Usage/ });
    // The gauge shows the remaining percentage. Its description carries the allowance, pace and reset.
    await within(button).findByText('96%');
    expect(document.getElementById(button.getAttribute('aria-describedby')!)?.textContent).toContain(
      'AI credits: 96% left',
    );
    expect(document.getElementById('composer-usage')).toBeNull();
    expect(button.querySelector('.lucide-gauge')).not.toBeNull();
    await user.click(button);
    const allowance = within(await screen.findByRole('region', { name: 'Allowance' }));
    // The head says what is left; the section, what is used of the whole, the reset and where the pace lands.
    expect(within(screen.getByRole('dialog', { name: 'Usage' })).getByText('96% left')).toBeTruthy();
    expect(allowance.getByText('280')).toBeTruthy();
    expect(allowance.getByText(/\/ 7,000 used/)).toBeTruthy();
    expect(allowance.getByText(/· Resets \w+ \d+$/)).toBeTruthy();
    expect(allowance.getByText(/^(At this pace about [\d,]+|Runs out around .+)/)).toBeTruthy();
  });

  test('a full allowance shows 100% left when stale but clears the pace assessment', async () => {
    // A weekday mid-month, so there is a pace to clear.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-10-14T12:00:00Z') });
    const user = withMouse(userEvent.setup());
    vi.spyOn(api, 'tokenUsage').mockResolvedValue(tokenUsageFixture());
    const quota = {
      provider: 'copilot',
      type: 'ai_credits',
      used: 0,
      entitlement: 7000,
      remaining_percent: 100,
      unlimited: false,
      overage: 0,
    };
    const renderQuota = (stale: boolean) => (
      <AppProvider value={{ meta: null } as AppContextValue} usage={{ quotas: [quota], stale } as AccountUsage}>
        <UsageView />
      </AppProvider>
    );
    const view = render(renderQuota(false));
    const button = screen.getByRole('button', { name: /^Usage/ });
    expect(within(button).getByText('100%')).toBeTruthy();
    expect(document.getElementById(button.getAttribute('aria-describedby')!)?.textContent).toContain('100% left');
    expect(button.getAttribute('data-pace')).toBe('healthy');
    view.rerender(renderQuota(true));
    expect(button.getAttribute('data-pace')).toBe('muted');
    expect(within(button).getByText('100%')).toBeTruthy();
    await user.click(button);
    expect(await screen.findByText('Previous report. Refresh failed.')).toBeTruthy();
    expect(screen.queryByText(/On course/)).toBeNull();
  });

  test("the bar's legend says the reported count, not one rounded from the bar's share", async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-10-14T12:00:00Z') });
    vi.spyOn(api, 'tokenUsage').mockResolvedValue(tokenUsageFixture());
    // 10.53% used of 1,500 is 157.95: the share alone would say 158.
    const quota = {
      provider: 'copilot',
      type: 'premium_interactions',
      used: 157,
      entitlement: 1500,
      remaining_percent: 89.47,
      unlimited: false,
      overage: 0,
      reset_at: '2026-11-01T00:00:00Z',
    };
    render(
      <AppProvider value={{ meta: null } as AppContextValue} usage={{ quotas: [quota], stale: false } as AccountUsage}>
        <UsageView />
      </AppProvider>,
    );
    await withMouse(userEvent.setup()).click(screen.getByRole('button', { name: /^Usage/ }));
    const allowance = within(await screen.findByRole('region', { name: 'Allowance' }));
    expect(allowance.getByText('157')).toBeTruthy();
    expect(allowance.getByText(/\/ 1,500 used/)).toBeTruthy();
    expect(allowance.getByText('Used 157')).toBeTruthy();
    expect(allowance.getByRole('img').getAttribute('aria-label')).toMatch(/^157 used,/);
  });

  test('the gauge describes the allowance in words even when the percentage is unavailable', () => {
    const quota = {
      provider: 'copilot',
      type: 'premium_interactions',
      used: 1500,
      entitlement: 1500,
      remaining_percent: 0,
      unlimited: false,
      overage: 0,
    };
    const row = (quotas: (typeof quota)[]) => (
      <AppProvider value={{ meta: null } as AppContextValue} usage={{ quotas, stale: false } as AccountUsage}>
        <UsageView />
      </AppProvider>
    );
    const view = render(row([quota]));
    const button = screen.getByRole('button', { name: /^Usage/ });
    expect(within(button).getByText('0%')).toBeTruthy();
    expect(button.getAttribute('data-pace')).toBe('danger');
    expect(document.getElementById(button.getAttribute('aria-describedby')!)?.textContent).toMatch(
      /^Premium requests: 0% left\. Allowance exhausted\. Resets in /,
    );
    view.rerender(row([{ ...quota, remaining_percent: 8 }]));
    expect(within(button).getByText('8%')).toBeTruthy();
    view.rerender(row([{ ...quota, unlimited: true, remaining_percent: 100 }]));
    expect(within(button).getByText('∞')).toBeTruthy();
    view.rerender(row([]));
    expect(within(button).getByText('N/A')).toBeTruthy();
    expect(document.getElementById(button.getAttribute('aria-describedby')!)?.textContent).toBe(
      'Account usage unavailable',
    );
  });

  test.each([false, true])(
    'returns to the same trigger after closing and reopening, collapsed %s',
    async (collapsed) => {
      const { user } = renderApp('#task=t3');
      await screen.findByRole('region', { name: 'Conversation' });
      if (collapsed) await user.click(screen.getByRole('button', { name: /^Hide sidebar/ }));
      const trigger = screen.getByRole('button', { name: /^Usage/ });
      for (let attempt = 0; attempt < 2; attempt++) {
        await user.click(trigger);
        await table();
        expect(document.querySelector('[data-account-usage]')).toBe(trigger);
        expect(document.querySelector('[role="tooltip"]')).toBeNull();
        await user.keyboard('{Escape}');
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Usage' })).toBeNull());
        expect(document.activeElement).toBe(trigger);
        expect(window.location.hash).toBe('#task=t3');
      }
    },
  );

  test('opens from the sidebar, switches periods and shows input, output, cache and totals', async () => {
    const { user } = renderApp();
    const nav = await sidebar();
    expect(nav.getByRole('button', { name: 'Settings' })).toBeTruthy();
    const button = nav.getByRole('button', { name: /^Usage/ });
    const read = vi.spyOn(api, 'tokenUsage');
    expect(read).not.toHaveBeenCalled();
    expect(api.tokenPrices).not.toHaveBeenCalled();
    await user.click(button);
    const page = within(await screen.findByRole('dialog', { name: 'Usage' }));
    const list = within(await table());
    expect(stat('Total tokens')).toBe('1.3M');
    expect(stat('Estimated cost')).toBe('$1.87');
    await waitFor(() => expect(stat('Cache saving')).toBe('$2.51'));
    for (const part of [/^Input 102.5K$/, /^Output 45.2K$/, /^Cache 1.2M$/])
      expect(totals().getByText((_, el) => el?.tagName === 'LI' && part.test(el.textContent))).toBeTruthy();
    // Each model has its logo, its name and one line of numbers.
    const model = row(/sonnet/);
    expect(model.textContent).toContain('$1.87 · 1.3M · 78.4% cached');
    expect(model.querySelector('svg')).not.toBeNull();
    expect(row(/luna/).textContent).toContain('— · 27.7K · 49% cached');
    expect(list.queryByText('copilot', { exact: true })).toBeNull();
    for (const period of ['7 days', '30 days', 'Lifetime']) {
      await user.click(page.getByRole('radio', { name: period, exact: true }));
      expect(checked(page.getByRole('radio', { name: period, exact: true }))).toBe('true');
      // The chosen fill replaces the ghost tint instead of losing to it (css.test.ts).
    }
    expect(page.getAllByText('1.6B').length).toBeGreaterThan(0);
    await user.click(page.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Usage' })).toBeNull());
    await user.click((await sidebar()).getByRole('button', { name: /^Hide sidebar/ }));
    location.hash = '#task=t3';
    // Home has a rail of its own: this is the one beside the thread.
    await screen.findByRole('heading', { level: 1, name: 'Doctor: add terminal line' });
    const rail = within(screen.getByRole('navigation', { name: 'Sidebar' }));
    // The rail stacks the share left, without its sign, over the work in flight.
    expect(rail.getByRole('button', { name: /^Usage/ }).textContent).toMatch(/^Usage96%/);
    await user.click(rail.getByRole('button', { name: /^Usage/ }));
    await screen.findByRole('dialog', { name: 'Usage' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Usage' })).toBeNull());
  });

  test('shows the server’s tokens', async () => {
    const { user } = renderApp();
    const nav = await sidebar();
    await user.click(nav.getByRole('button', { name: /^Usage/ }));
    const page = within(await screen.findByRole('dialog', { name: 'Usage' }));
    await page.findByRole('list', { name: 'Model usage' });
    expect(stat('Estimated cost')).toBe('$1.87');
  });

  test('shows loading, failure with retry, and an honest empty period', async () => {
    let reject!: (e: Error) => void;
    const read = vi.spyOn(api, 'tokenUsage').mockReturnValueOnce(
      new Promise((_resolve, fail) => {
        reject = fail;
      }),
    );
    const user = withMouse(userEvent.setup());
    render(<UsageView />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    expect(await screen.findByRole('status')).toHaveProperty('textContent', 'Loading usage…');
    reject(new Error('offline'));
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      expect.stringContaining('The tokens and costs cannot be read'),
    );
    const empty = tokenUsageFixture();
    empty.periods.today = {
      models: [],
      total: { input: 0, output: 0, cache_read: 0, cache_write: 0, total: 0 },
      cost_usd: 0,
      unpriced_models: 0,
    };
    read.mockResolvedValue(empty);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No models recorded for this period.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    // Without a model there is no cost to estimate, and no cost of zero.
    expect(stat('Total tokens')).toBe('0');
    expect(stat('Estimated cost')).toBeUndefined();
    expect(screen.queryByText(/\$/)).toBeNull();
  });

  test.each([false, true])('opens Token costs from Usage after a prior Settings visit: %s', async (visited) => {
    const { user } = renderApp(visited ? '#settings' : '');
    if (visited) {
      await toPage(user, 'Conversation');
      await closeSettings(user);
    }
    const nav = await sidebar();
    await user.click(nav.getByRole('button', { name: /^Usage/ }));
    const page = within(await screen.findByRole('dialog', { name: 'Usage' }));
    expect(await page.findByText(/1 model without a price/)).toBeTruthy();
    const addPrices = page.getByRole('link', { name: 'Add prices' });
    expect(addPrices.getAttribute('href')).toBe('#settings/models');
    await user.click(addPrices);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Usage' })).toBeNull());
    // The model without a price is not in the list, so its line opens.
    const models = await openPage('Models');
    const others = await models.findByRole('list', { name: 'Prices of other models' });
    expect(within(others).getByText('gpt-6-luna')).toBeTruthy();
  });

  test.each([
    ['starting', 'Reading local harness usage. Totals may be incomplete.'],
    ['partial', 'Some local harness usage is missing. Totals may be incomplete.'],
    ['unavailable', 'Local harness usage is unavailable. Showing available usage.'],
  ] as const)('shows fetch time for %s collection with details in the note', async (status, message) => {
    const report = tokenUsageFixture();
    report.collection = { status, copilot_since: '2026-10-03T10:30:00Z', updated_at: '2026-10-03T12:00:00Z' };
    vi.spyOn(api, 'tokenUsage').mockResolvedValue(report);
    const user = withMouse(userEvent.setup());
    render(<UsageView />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    await table();
    expect(screen.getByRole('status').textContent).toBe(`Updated ${timeAgo(report.collection.updated_at!)}`);
    expect(screen.getByRole('status').querySelector('time')?.getAttribute('title')).toBe(
      dateTime(report.collection.updated_at!),
    );
    // What is missing is in view, and not behind the mark.
    const note = screen.getByText((_, el) => el?.tagName === 'P' && el.textContent.includes(message));
    expect(note.closest('.sr-only')).toBeNull();
    expect(screen.getByRole('img', { name: /claude-sonnet-5 token split/ })).toBeTruthy();
  });

  test('explains the time, the cost and the saving behind a mark at each, and keeps what to do in view', async () => {
    vi.spyOn(api, 'tokenUsage').mockResolvedValue(tokenUsageFixture());
    const user = withMouse(userEvent.setup());
    render(<UsageView />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    await table();
    expect(screen.queryByText(/time of the server|Your bill can differ/)).toBeNull();
    expect(await explanation(user, 'Usage')).toContain('time of the server');
    const cost = await explanation(user, 'Estimated cost');
    // One model has no price, so both numbers are of a part.
    for (const words of ['Your bill can differ', 'What has no price is left out']) expect(cost).toContain(words);
    await waitFor(() => expect(stat('Cache saving')).toBe('$2.51'));
    expect(await explanation(user, 'Cache saving')).toContain('What has no price is left out');
    // Escape takes the explanation first, and Usage stays.
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog', { name: 'Usage' })).toBeTruthy();
  });

  test('numbers of all models have no mark of a part', async () => {
    const report = tokenUsageFixture();
    const priced = report.periods.today.models.filter((m) => m.cost_usd !== null);
    expect(priced).toHaveLength(1);
    report.periods.today = { ...report.periods.today, models: priced, total: priced[0]!, unpriced_models: 0 };
    vi.spyOn(api, 'tokenUsage').mockResolvedValue(report);
    const user = withMouse(userEvent.setup());
    render(<UsageView />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    await table();
    await waitFor(() => expect(stat('Cache saving')).toMatch(/^\$\d+\.\d\d$/));
    for (const name of ['Estimated cost', 'Cache saving'])
      expect(await explanation(user, name)).not.toContain('no price');
    expect(screen.queryByText(/without a price/)).toBeNull();
  });

  test('keeps cost-only harness records, marks partial costs, and explains history limits', async () => {
    const report = tokenUsageFixture();
    const zero = { input: 0, output: 0, cache_read: 0, cache_write: 0, total: 0 };
    report.collection = { status: 'ready', copilot_since: '2026-10-03T10:30:00Z', updated_at: '2026-10-03T12:00:00Z' };
    report.periods.today = {
      models: [{ ...zero, provider: 'crush', model: '', cost_usd: 2.5, cost_partial: true }],
      total: zero,
      cost_usd: 2.5,
      unpriced_models: 0,
    };
    vi.spyOn(api, 'tokenUsage').mockResolvedValue(report);
    const user = withMouse(userEvent.setup());
    render(<UsageView />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    const list = within(await table());
    expect(list.queryByText('crush', { exact: true })).toBeNull();
    expect(list.getByText('Unspecified model')).toBeTruthy();
    expect(row('Unspecified model').textContent).toContain('$2.50 · 0 · — cached');
    expect(stat('Estimated cost')).toBe('$2.50');
    expect(stat('Cache saving')).toBeUndefined();
    expect(screen.queryByText('No models recorded for this period.')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe(`Updated ${timeAgo(report.collection.updated_at!)}`);
    const since = await explanation(user, 'Usage');
    expect(since).toMatch(/since .*, in the time of the server/);
    expect(since).toContain(`Copilot outside of UAM: since ${dateTime(report.collection.copilot_since)}.`);
    expect(await explanation(user, 'Estimated cost')).toContain('amounts that the tools reported');
    // The model and the total say that a part is missing.
    expect(await explanation(user, 'Unspecified model')).toContain('The cost leaves out what has no price.');
  });

  test.each([
    [0, '$0.00'],
    [0.001, '<$0.01'],
    [0.01, '$0.01'],
    [2.5, '$2.50'],
    [12345.67, '$12,345.67'],
    [999999.99, '$999,999.99'],
    [1000000, '$1M'],
    [1234567, '$1.23M'],
    [1000000000, '$1B'],
    [1234567890, '$1.23B'],
  ] as const)(
    'keeps pricing caveats behind the marks and formats model and total costs consistently for %s',
    async (cost, expected) => {
      const report = tokenUsageFixture();
      const model = { ...report.periods.today.models[0], cost_usd: cost, cost_partial: true };
      report.periods.today = { models: [model], total: model, cost_usd: cost, unpriced_models: 0 };
      vi.spyOn(api, 'tokenUsage').mockResolvedValue(report);
      const user = withMouse(userEvent.setup());
      render(<UsageView />);
      await user.click(screen.getByRole('button', { name: /^Usage/ }));
      await table();
      expect(row('claude-sonnet-5').textContent).toContain(`${expected} · `);
      expect(stat('Estimated cost')).toBe(expected);
      expect(await explanation(user, 'claude-sonnet-5')).toContain('The cost leaves out what has no price.');
    },
  );

  test('says nothing of costs when no model has a price', async () => {
    const report = tokenUsageFixture();
    const model = { ...report.periods.today.models[0], provider: 'codex', cost_usd: null, cost_partial: true };
    report.periods.today = { models: [model], total: model, cost_usd: null, unpriced_models: 1 };
    vi.spyOn(api, 'tokenUsage').mockResolvedValue(report);
    const user = withMouse(userEvent.setup());
    render(<UsageView />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    await table();
    expect(row('claude-sonnet-5').textContent).toMatch(/1.3M · 78.4% cached/);
    expect(screen.queryByText(/\$|[Cc]ost|[Cc]ache sav/)).toBeNull();
    // The prices are one press away.
    expect(screen.getByRole('link', { name: 'Add prices' })).toBeTruthy();
  });

  test('uses compact counts throughout billion-scale model rows, including the source discrepancy', async () => {
    const report = tokenUsageFixture();
    const model = {
      ...report.periods.today.models[0],
      input: 2300000000,
      output: 34500000,
      cache_read: 1800000000,
      cache_write: 300000000,
      total: 2600000000,
    };
    report.periods.today = { models: [model], total: model, cost_usd: model.cost_usd, unpriced_models: 0 };
    vi.spyOn(api, 'tokenUsage').mockResolvedValue(report);
    const user = withMouse(userEvent.setup());
    render(<UsageView />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    await table();
    const tip = await explanation(user, 'claude-sonnet-5');
    for (const count of ['200M', '34.5M', '2.1B', '1.8B read', '300M written']) expect(tip).toContain(count);
    expect(tip).toMatch(/split covers .* of 2.6B reported tokens/);
    expect(tip).not.toMatch(/\d,\d{3}/);
    expect(within(row('claude-sonnet-5')).getByTitle('2,600,000,000 tokens').textContent).toBe('2.6B');
  });

  test('shows cache hit beside model cost and tokens and marks unknown input unavailable', async () => {
    const report = tokenUsageFixture();
    const model = {
      ...report.periods.today.models[0],
      input: 1000,
      output: 500,
      cache_read: 173,
      cache_write: 600,
      total: 1500,
      cost_usd: 2,
    };
    const unknown = { ...model, model: 'unknown-input', input: 0, cache_read: 0, cache_write: 0, total: 500 };
    report.periods.today.models = [model, unknown];
    vi.spyOn(api, 'tokenUsage').mockResolvedValue(report);
    const user = withMouse(userEvent.setup());
    render(<UsageView />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    await table();
    expect(row('claude-sonnet-5').textContent).toContain('$2.00 · 1,500 · 17.3% cached');
    expect(row('unknown-input').textContent).toContain('— cached');
    expect(await explanation(user, 'claude-sonnet-5')).toContain('Only what was read counts as cached.');
  });

  test('names models as the provider catalog does, keeping the ID findable', async () => {
    vi.spyOn(api, 'tokenUsage').mockResolvedValue(tokenUsageFixture());
    const meta = { providers: [{ name: 'copilot', models: [{ id: 'claude-sonnet-5', name: 'Claude Sonnet 5' }] }] };
    const user = withMouse(userEvent.setup());
    render(
      <AppProvider value={{ meta } as AppContextValue} usage={{ quotas: [] } as AccountUsage}>
        <UsageView />
      </AppProvider>,
    );
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    const overview = within(await table());
    expect(overview.getByTitle('Claude Sonnet 5 · claude-sonnet-5').textContent).toBe('Claude Sonnet 5');
    expect(overview.getByRole('img', { name: /^Claude Sonnet 5 token split/ })).toBeTruthy();
    // A model no catalog lists keeps its ID.
    expect(overview.getByText('gpt-6-luna').textContent).toBe('gpt-6-luna');
  });

  test('draws every model bar in ink, Cache as its lightest shade', async () => {
    vi.spyOn(api, 'tokenUsage').mockResolvedValue(tokenUsageFixture());
    const user = withMouse(userEvent.setup());
    render(<UsageView />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    const bars = within(await table()).getAllByRole('img', { name: /token split:/ });
    expect(bars.length).toBeGreaterThan(1);
    for (const bar of bars) {
      // Three shades of the one neutral colour, in the order Input, Output, Cache: the last is the lightest.
      const parts = [...bar.querySelectorAll('.nd-share-track > *')];
      expect(parts).toHaveLength(3);
      expect(parts.map((part) => [part.getAttribute('data-tone'), part.getAttribute('data-shade')])).toEqual([
        ['neutral', '1'],
        ['neutral', '2'],
        ['neutral', '3'],
      ]);
    }
  });

  test('combines the same model across tools, shows the top five, and the others with one press', async () => {
    const report = tokenUsageFixture();
    const sonnet = report.periods.today.models[0];
    const models = [
      ...report.periods.today.models,
      {
        ...sonnet,
        provider: 'claude',
        input: 200000,
        output: 8000,
        cache_read: 100000,
        cache_write: 0,
        total: 208000,
        cost_usd: 1,
      },
      ...Array.from({ length: 5 }, (_, i) => ({
        provider: 'opencode',
        model: `model-${i + 1}`,
        input: 18000 - i * 1000,
        output: 2000,
        cache_read: 1000,
        cache_write: 0,
        total: 20000 - i * 1000,
        cost_usd: i + 1,
      })),
    ];
    report.periods.today = {
      models,
      total: models.reduce(
        (sum, row) => ({
          input: sum.input + row.input,
          output: sum.output + row.output,
          cache_read: sum.cache_read + row.cache_read,
          cache_write: sum.cache_write + row.cache_write,
          total: sum.total + row.total,
        }),
        { input: 0, output: 0, cache_read: 0, cache_write: 0, total: 0 },
      ),
      cost_usd: models.reduce((sum, row) => sum + (row.cost_usd ?? 0), 0),
      unpriced_models: 1,
    };
    vi.spyOn(api, 'tokenUsage').mockResolvedValue(report);
    const user = withMouse(userEvent.setup());
    render(<UsageView />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    const rows = () =>
      within(screen.getByRole('list', { name: 'Model usage' }))
        .getAllByRole('listitem')
        .map((li) => li.textContent);
    await table();
    expect(screen.getByRole('heading', { name: 'Top 5 models' })).toBeTruthy();
    const top = rows();
    expect(top).toHaveLength(6);
    expect(top[0]).toContain('$2.87 · 1.5M');
    expect(top[5]).toContain('2 other models');
    await user.click(screen.getByRole('button', { name: 'All models · 7' }));
    expect(screen.getByRole('heading', { name: 'Models' })).toBeTruthy();
    const all = rows();
    expect(all).toHaveLength(7);
    // The same lines in the same order, which go on past the top five.
    expect(all.slice(0, 5)).toEqual(top.slice(0, 5));
    expect(all[6]).toContain('model-5');
    // The explanation of the model has its parts and its tools.
    const tip = await explanation(user, 'claude-sonnet-5');
    for (const value of ['190K', '50K', '1.3M', '208K']) expect(tip).toContain(value);
    expect(tip).toMatch(/copilot/);
    expect(tip).toMatch(/claude\d/);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
  });

  test('keeps recorded usage available when the no-cache price lookup fails', async () => {
    vi.mocked(api.tokenPrices).mockRejectedValue(new Error('prices offline'));
    vi.spyOn(api, 'tokenUsage').mockResolvedValue(tokenUsageFixture());
    const user = withMouse(userEvent.setup());
    render(<UsageView />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    await table();
    expect(await screen.findByText(/^Prices could not be read/)).toBeTruthy();
    expect(stat('Estimated cost')).toBe('$1.87');
    expect(stat('Cache saving')).toBeUndefined();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry prices' })).toBeTruthy();
  });

  test('keeps polling usage while token prices remain pending', async () => {
    let refresh!: () => void;
    const setInterval = window.setInterval.bind(window);
    vi.spyOn(window, 'setInterval').mockImplementation((handler, timeout, ...args) => {
      if (timeout === 15000) refresh = handler as () => void;
      return setInterval(handler, timeout, ...args);
    });
    vi.mocked(api.tokenPrices).mockReturnValue(new Promise(() => {}));
    const refreshed = tokenUsageFixture();
    refreshed.periods.today = refreshed.periods['7d'];
    const read = vi
      .spyOn(api, 'tokenUsage')
      .mockResolvedValueOnce(tokenUsageFixture())
      .mockResolvedValueOnce(refreshed);
    const user = withMouse(userEvent.setup());
    render(<UsageView />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    await table();
    expect(stat('Cache saving')).toBeUndefined();
    refresh();
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(stat('Total tokens')).toBe('9.2M'));
    expect(stat('Estimated cost')).toBe('$13.08');
    expect(api.tokenPrices).toHaveBeenCalledTimes(1);
  });

  test('retains the last report when refreshing fails', async () => {
    let refresh!: () => void;
    const setInterval = window.setInterval.bind(window);
    vi.spyOn(window, 'setInterval').mockImplementation((handler, timeout, ...args) => {
      if (timeout === 15000) refresh = handler as () => void;
      return setInterval(handler, timeout, ...args);
    });
    vi.spyOn(api, 'tokenUsage').mockResolvedValueOnce(tokenUsageFixture()).mockRejectedValueOnce(new Error('offline'));
    const user = withMouse(userEvent.setup());
    render(<UsageView />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    await table();
    refresh();
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      expect.stringContaining('Showing the last report'),
    );
    expect(screen.getByRole('img', { name: /claude-sonnet-5 token split/ })).toBeTruthy();
  });
});
