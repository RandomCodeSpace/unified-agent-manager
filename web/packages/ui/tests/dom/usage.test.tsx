import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { api } from '../../src/api';
import { AppProvider, dateTime, timeAgo, type AppContextValue } from '../../src/components/common';
import { UsageButton } from '../../src/components/UsageButton';
import { ModelRows } from '../../src/components/UsageModels';
import { groupUsageModels } from '../../src/lib/token-usage';
import { tokenPriceFixture, tokenUsageFixture } from '../../src/mock/token-usage';
import { composer, renderApp, sidebar, checked, withMouse } from './render';
import type { AccountUsage } from '../../src/api';

beforeEach(() => {
  vi.spyOn(api, 'tokenPrices').mockResolvedValue(tokenPriceFixture());
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function summaryCost(label: 'Estimated cost' | 'Cache saving') {
  return screen.getByText(label, { exact: true }).closest('dt')!.nextElementSibling!;
}

function expectPricingCaveatsHidden() {
  for (const container of [
    screen.getByRole('region', { name: 'Model usage' }),
    summaryCost('Estimated cost'),
    summaryCost('Cache saving'),
  ]) {
    for (const detail of within(container as HTMLElement).queryAllByText(/partial|unpriced|missing prices/i)) {
      expect(detail.closest('.sr-only')).toBeTruthy();
    }
  }
}

describe('Usage popover', () => {
  test.each([false, true])('/usage opens the visible account popover with collapsed sidebar %s', async (collapsed) => {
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
    // The reader is modal: the page behind it is out of a screen reader's reach.
    const nav = within(screen.getByRole('navigation', { name: collapsed ? 'Sidebar' : 'Threads', hidden: true }));
    expect(nav.getByRole('button', { name: /^Usage/, hidden: true }).getAttribute('aria-expanded')).toBe('true');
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
    // The head carries what is left; the section, used of the whole, the month as a chart, the reset and the projection.
    const about = screen.getByRole('dialog', { name: 'Usage' }).getAttribute('aria-describedby')!;
    expect(document.getElementById(about)!.textContent).toContain('96% left');
    expect(allowance.getByText('280')).toBeTruthy();
    expect(allowance.getByText('/ 7,000 used')).toBeTruthy();
    expect(allowance.getByText(/^· Resets \w+ \d+$/)).toBeTruthy();
    // Where the pace lands: the bar's legend, or, without the bar, a row.
    expect(allowance.getByText(/^(At this pace ~[\d,]+|Runs out ~.+|About .+ left)$/)).toBeTruthy();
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
        <UsageButton />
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
    expect(await screen.findByText('Previous quota; refresh failed')).toBeTruthy();
    expect(screen.queryByText('Under pace')).toBeNull();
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
        <UsageButton />
      </AppProvider>,
    );
    await withMouse(userEvent.setup()).click(screen.getByRole('button', { name: /^Usage/ }));
    const allowance = within(await screen.findByRole('region', { name: 'Allowance' }));
    expect(allowance.getByText('157')).toBeTruthy();
    expect(allowance.getByText('Used 157')).toBeTruthy();
    expect(allowance.getByRole('img').getAttribute('aria-label')).toMatch(/^157 used;/);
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
        <UsageButton variant="chip" />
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

  test.each(['top', 'right'] as const)('keeps its %s anchor on the first click and after reopening', async (side) => {
    vi.spyOn(api, 'tokenUsage').mockResolvedValue(tokenUsageFixture());
    const measure = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (!this.isConnected) return new DOMRect();
      return this.hasAttribute('data-account-usage') ? new DOMRect(70, 700, 28, 28) : measure.call(this);
    });
    // happy-dom lays nothing out: the window gets a size.
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1024);
    vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(768);
    const user = withMouse(userEvent.setup());
    // In the body itself: happy-dom gives no `overflow`, so a box around it would count as cutting it off.
    render(<UsageButton side={side} />, { container: document.body });
    const trigger = screen.getByRole('button', { name: /^Usage/ });
    for (let attempt = 0; attempt < 2; attempt++) {
      await user.click(trigger);
      const popup = await screen.findByRole('dialog', { name: 'Usage' });
      // Beside its button, not in the middle of the window.
      await waitFor(() => expect(popup.getAttribute('data-beside')).toBe('reader'));
      expect(document.querySelector('[data-account-usage]')).toBe(trigger);
      expect(document.querySelector('[role="tooltip"]')).toBeNull();
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Usage' })).toBeNull());
      expect(document.activeElement).toBe(trigger);
    }
  });

  test('opens from the sidebar, switches periods and shows input, output, cache and totals', async () => {
    const { user } = renderApp();
    const nav = await sidebar();
    expect(nav.getByRole('button', { name: 'Settings' })).toBeTruthy();
    const button = nav.getByRole('button', { name: /^Usage/ });
    const read = vi.spyOn(api, 'tokenUsage');
    expect(read).not.toHaveBeenCalled();
    expect(api.tokenPrices).not.toHaveBeenCalled();
    await user.click(button);
    const popover = within(await screen.findByRole('dialog', { name: 'Usage' }));
    await popover.findByRole('radio', { name: 'Overview' });
    expect(summaryCost('Estimated cost').textContent).toBe('$1.87');
    await waitFor(() => expect(summaryCost('Cache saving').textContent).toBe('$2.51'));
    expectPricingCaveatsHidden();
    const total = within(popover.getByRole('group', { name: 'Total token split' }));
    for (const label of ['Input', 'Output', 'Cache']) expect(total.getByText(label)).toBeTruthy();
    for (const count of ['102.5K', '45.2K', '1.2M']) expect(total.getByText(count)).toBeTruthy();
    const info = popover.getByRole('button', { name: 'About claude-sonnet-5 token split' });
    await user.hover(info);
    await waitFor(() => {
      const tooltip = document.querySelector('[role="tooltip"]')!;
      for (const count of ['90K', '42K', '1.2M', '980K', '180K']) expect(tooltip.textContent).toContain(count);
      expect(tooltip.textContent).not.toContain('By tool');
    });
    // A press keeps what the pointer opened, and the next one hides it.
    await user.click(info);
    expect(document.querySelector('[role="tooltip"]')).not.toBeNull();
    await user.click(info);
    await waitFor(() => expect(document.querySelector('[role="tooltip"]')).toBeNull());
    await user.pointer([{ keys: '[TouchA]', target: info }]);
    await waitFor(() => expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('980K'));
    await user.keyboard('{Escape}');
    await user.click(popover.getByRole('radio', { name: /All models/ }));
    const list = within(popover.getByRole('region', { name: 'Model usage' }));
    expect(list.getAllByTitle(/^Estimated cost — in USD/).length).toBeGreaterThan(0);
    expect(list.getByRole('button', { name: 'About claude-sonnet-5 token split' })).toBeTruthy();
    expect(list.queryByText('copilot', { exact: true })).toBeNull();
    for (const period of ['7 days', '30 days', 'Lifetime']) {
      await user.click(popover.getByRole('radio', { name: period, exact: true }));
      expect(checked(popover.getByRole('radio', { name: period, exact: true }))).toBe('true');
      // The chosen fill replaces the ghost tint instead of losing to it (css.test.ts).
    }
    expect(popover.getAllByText('1.6B').length).toBeGreaterThan(0);
    await user.click(popover.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Usage' })).toBeNull());
    await user.click(nav.getByRole('button', { name: /^Hide sidebar/ }));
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
    const popover = within(await screen.findByRole('dialog', { name: 'Usage' }));
    await popover.findByRole('radio', { name: 'Overview' });
    expect(summaryCost('Estimated cost').textContent).toBe('$1.87');
  });

  test('shows loading, failure with retry, and an honest empty period', async () => {
    let reject!: (e: Error) => void;
    const read = vi.spyOn(api, 'tokenUsage').mockReturnValueOnce(
      new Promise((_resolve, fail) => {
        reject = fail;
      }),
    );
    const user = withMouse(userEvent.setup());
    render(<UsageButton />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    expect(await screen.findByRole('status')).toHaveProperty('textContent', 'Loading usage…');
    reject(new Error('offline'));
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      expect.stringContaining('Could not load usage'),
    );
    const empty = tokenUsageFixture();
    empty.periods.today = {
      models: [],
      total: { input: 0, output: 0, cache_read: 0, cache_write: 0, total: 0 },
      cost_usd: 0,
      unpriced_models: 0,
    };
    read.mockResolvedValue(empty);
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('No usage recorded for this period.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test.each([false, true])('opens Token costs from Usage after a prior Settings visit: %s', async (visited) => {
    const { user } = renderApp(visited ? '#settings' : '');
    if (visited) {
      await user.click(await screen.findByRole('button', { name: 'Conversation', exact: true }));
      await user.click(screen.getByRole('button', { name: 'Close' }));
    }
    const nav = await sidebar();
    await user.click(nav.getByRole('button', { name: /^Usage/ }));
    const popover = within(await screen.findByRole('dialog', { name: 'Usage' }));
    const notice = await popover.findByText(/1 model unpriced/);
    expect(notice.closest('.sr-only')).toBeNull();
    const addPrices = popover.getByRole('link', { name: 'Add prices' });
    expect(addPrices.getAttribute('href')).toBe('#settings');
    await user.click(addPrices);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Usage' })).toBeNull());
    const prices = within(await screen.findByRole('region', { name: 'Token costs' }));
    await prices.findByText('Unpriced. Add input and output prices to estimate cost.');
    expect(checked(prices.getByRole('checkbox', { name: 'Show all models' }))).toBe('false');
    expect(prices.getByRole('combobox', { name: 'Model', exact: true }).textContent).toContain('gpt-6-luna');
  });

  test.each([
    ['starting', 'Reading local harness usage. Totals may be incomplete.'],
    ['partial', 'Some local harness usage is missing. Totals may be incomplete.'],
    ['unavailable', 'Local harness usage is unavailable. Showing available usage.'],
  ] as const)('shows fetch time for %s collection with details in the info tooltip', async (status, message) => {
    const report = tokenUsageFixture();
    report.collection = { status, copilot_since: '2026-10-03T10:30:00Z', updated_at: '2026-10-03T12:00:00Z' };
    vi.spyOn(api, 'tokenUsage').mockResolvedValue(report);
    const user = withMouse(userEvent.setup());
    render(<UsageButton />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    expect(await screen.findByRole('status')).toHaveProperty(
      'textContent',
      `Updated ${timeAgo(report.collection.updated_at!)}`,
    );
    expect(screen.getByRole('status').querySelector('time')?.getAttribute('title')).toBe(
      dateTime(report.collection.updated_at!),
    );
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    expect(screen.getByText(message).closest('.sr-only')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'About Usage' }));
    await waitFor(() => expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(message));
    expect(screen.getByRole('button', { name: 'About claude-sonnet-5 token split' })).toBeTruthy();
  });

  test('keeps descriptions in info tooltips accessible by hover, keyboard and touch', async () => {
    vi.spyOn(api, 'tokenUsage').mockResolvedValue(tokenUsageFixture());
    const user = withMouse(userEvent.setup());
    render(<UsageButton />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    await screen.findByRole('radio', { name: 'Overview' });
    for (const text of [/Costs use/, /Partial estimate: includes known costs only/, /^Since .* · server time$/]) {
      expect(screen.getByText(text).closest('.sr-only')).toBeTruthy();
    }
    const about = screen.getByRole('button', { name: 'About Usage' });
    await user.hover(about);
    await waitFor(() => expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('server time'));
    await user.unhover(about);
    await waitFor(() => expect(document.querySelector('[role="tooltip"]')).toBeNull());
    const cost = screen.getByRole('button', { name: 'About Estimated cost' });
    // Keyboard focus: a tip opens for focus that Tab moved, not for focus a script set.
    while (document.activeElement !== cost) await user.tab();
    await waitFor(() => expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('Costs use'));
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(
      'Partial estimate: includes known costs only.',
    );
    await user.keyboard('{Escape}');
    await waitFor(() => expect(document.querySelector('[role="tooltip"]')).toBeNull());
    expect(screen.getByRole('dialog', { name: 'Usage' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'About Cache saving' }));
    await waitFor(() =>
      expect(document.querySelector('[role="tooltip"]')?.textContent).toMatch(
        /partial|excluded|missing|without prices/i,
      ),
    );
    await user.keyboard('{Escape}');
    await waitFor(() => expect(document.querySelector('[role="tooltip"]')).toBeNull());
    await user.pointer([{ keys: '[TouchA]', target: about }]);
    await waitFor(() => expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('server time'));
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
    render(<UsageButton />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    await screen.findByRole('button', { name: 'About Unspecified model token split' });
    await user.click(screen.getByRole('radio', { name: /All models/ }));
    const list = screen.getByRole('region', { name: 'Model usage' });
    expect(within(list).queryByText('crush', { exact: true })).toBeNull();
    expect(within(list).getByTitle('Unspecified model')).toBeTruthy();
    expect(within(list).getByTitle(/^Estimated cost \$2\.50 in USD/)).toBeTruthy();
    expect(summaryCost('Cache saving').textContent).toBe('—');
    expect(summaryCost('Estimated cost').textContent).toBe('$2.50');
    expect(screen.queryByText('No usage recorded for this period.')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe(`Updated ${timeAgo(report.collection.updated_at!)}`);
    expect(screen.getByText(/^Since .* · server time$/)).toBeTruthy();
    expect(screen.getByText(/External Copilot since/).textContent).toContain(dateTime(report.collection.copilot_since));
    expect(screen.getByText(/Costs use/).textContent).toContain('source-reported amounts');
  });

  test.each([
    [null, '—'],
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
    'keeps pricing caveats in tooltips and formats model and total costs consistently for %s',
    async (cost, expected) => {
      const report = tokenUsageFixture();
      const model = { ...report.periods.today.models[0], cost_usd: cost, cost_partial: true };
      report.periods.today = { models: [model], total: model, cost_usd: cost, unpriced_models: 0 };
      vi.spyOn(api, 'tokenUsage').mockResolvedValue(report);
      const user = withMouse(userEvent.setup());
      render(<UsageButton />);
      await user.click(screen.getByRole('button', { name: /^Usage/ }));
      await user.click(await screen.findByRole('radio', { name: /All models/ }));
      expect(screen.getByRole('region', { name: 'Model usage' }).textContent).toContain(`${expected} · `);
      expect(summaryCost('Estimated cost').textContent).toBe(expected);
      expectPricingCaveatsHidden();
      await user.click(screen.getByRole('button', { name: 'About claude-sonnet-5 token split' }));
      await waitFor(() =>
        expect(document.querySelector('[role="tooltip"]')?.textContent).toMatch(
          cost === null ? /unpriced|unavailable|missing|no .*cost/i : /partial/i,
        ),
      );
    },
  );

  test('uses compact counts throughout billion-scale model tooltips, including the source discrepancy', async () => {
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
    render(<UsageButton />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    await user.click(await screen.findByRole('button', { name: 'About claude-sonnet-5 token split' }));
    await waitFor(() => {
      const tooltip = document.querySelector('[role="tooltip"]')!;
      for (const count of ['200M', '34.5M', '2.1B', '1.8B', '300M', '2.6B', '2.3B'])
        expect(tooltip.textContent).toContain(count);
      expect(tooltip.textContent).toMatch(/reported total/i);
      expect(tooltip.textContent).not.toMatch(/\d,\d{3}/);
      for (const titled of tooltip.querySelectorAll('[title]'))
        expect(titled.getAttribute('title')).not.toMatch(/\d,\d{3}/);
    });
  });

  test('shows cache hit beside model cost and tokens in both views, with unknown input shown as unavailable', async () => {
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
    render(<UsageButton />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    const overview = await screen.findByRole('figure');
    expect(overview.textContent).toContain('$2.00 · 1,500 · 17.3% cached');
    expect(overview.textContent).toContain('— cached');
    await user.click(screen.getByRole('radio', { name: /All models/ }));
    const all = screen.getByRole('figure');
    expect(all.textContent).toContain('$2.00 · 1,500 · 17.3% cached');
    expect(all.textContent).toContain('— cached');
    await user.click(screen.getByRole('button', { name: 'About claude-sonnet-5 token split' }));
    await waitFor(() =>
      expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(
        'Cache hit: 17.3% of input tokens served by cache reads. Cache writes are not hits.',
      ),
    );
  });

  test('names models as the provider catalog does, keeping the ID findable', async () => {
    vi.spyOn(api, 'tokenUsage').mockResolvedValue(tokenUsageFixture());
    const meta = { providers: [{ name: 'copilot', models: [{ id: 'claude-sonnet-5', name: 'Claude Sonnet 5' }] }] };
    const user = withMouse(userEvent.setup());
    render(
      <AppProvider value={{ meta } as AppContextValue} usage={{ quotas: [] } as AccountUsage}>
        <UsageButton />
      </AppProvider>,
    );
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    const overview = within(await screen.findByRole('figure'));
    expect(overview.getByTitle('Claude Sonnet 5 · claude-sonnet-5').textContent).toBe('Claude Sonnet 5');
    expect(overview.getByRole('img', { name: /^Claude Sonnet 5 token split/ })).toBeTruthy();
    // A model no catalog lists keeps its ID.
    expect(overview.getByTitle('gpt-6-luna').textContent).toBe('gpt-6-luna');
    await user.click(screen.getByRole('radio', { name: /All models/ }));
    expect(within(screen.getByRole('figure')).getByTitle('Claude Sonnet 5 · claude-sonnet-5').textContent).toBe(
      'Claude Sonnet 5',
    );
  });

  test('draws every model bar in ink, Cache as its lightest shade', async () => {
    vi.spyOn(api, 'tokenUsage').mockResolvedValue(tokenUsageFixture());
    const user = withMouse(userEvent.setup());
    render(<UsageButton />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    const bars = within(await screen.findByRole('figure')).getAllByRole('img', { name: /token split:/ });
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

  test('combines the same model across tools, shows the top five in Overview and every model the same way in All models', async () => {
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
    render(<UsageButton />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    const info = await screen.findByRole('button', { name: 'About claude-sonnet-5 token split' });
    expect(screen.getAllByRole('button', { name: 'About claude-sonnet-5 token split' })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'About 2 other models token split' })).toBeTruthy();
    expect(screen.getByRole('figure').textContent).toContain('$2.87 · 1.5M');
    expect(screen.queryByRole('button', { name: 'About model-5 token split' })).toBeNull();
    await user.click(info);
    await waitFor(() => {
      const tooltip = document.querySelector('[role="tooltip"]')!;
      expect(tooltip.textContent).toContain('190K');
      expect(tooltip.textContent).toContain('50K');
      expect(tooltip.textContent).toContain('1.3M');
      expect(tooltip.textContent).toContain('By tool');
      expect(tooltip.textContent).toMatch(/copilot/i);
      expect(tooltip.textContent).toMatch(/claude/i);
      expect(tooltip.textContent).toContain('1.3M tokens');
      expect(tooltip.textContent).toContain('208K tokens');
    });
    await user.keyboard('{Escape}');
    const rowsIn = (view: HTMLElement) =>
      [...view.querySelectorAll('figure > div > div')].map((row) => ({
        name: row.querySelector('[title]')!.textContent,
        line: row.firstElementChild!.lastElementChild!.textContent,
        bar: row.querySelector('[role="img"]')!.getAttribute('aria-label'),
      }));
    const region = () => screen.getByRole('region', { name: 'Model usage' });
    expect(screen.getByRole('heading', { name: 'Top 5 models' })).toBeTruthy();
    const overview = rowsIn(region());
    expect(overview).toHaveLength(6);
    expect(overview[5].name).toBe('2 other models');
    await user.click(screen.getByRole('radio', { name: 'All models · 7' }));
    expect(screen.getByRole('heading', { name: 'All models' })).toBeTruthy();
    // The reader scrolls the long list; the keyboard goes through it by the button that each model has.
    expect(within(region()).getAllByRole('button', { name: /^About .* token split$/ })).toHaveLength(7);
    const all = rowsIn(region());
    expect(all).toHaveLength(7);
    // The same rows, in the same order, carrying the same values; All models only goes on past the top five.
    expect(all.slice(0, 5)).toEqual(overview.slice(0, 5));
    expect(all[0].line).toContain('$2.87 · 1.5M');
    expect(all.map((row) => row.name)).not.toContain('2 other models');
    // One model past the top five reads in the singular.
    const sixth = render(<ModelRows models={groupUsageModels(models).slice(0, 6)} colors={new Map()} limit={5} />);
    expect(sixth.container.textContent).toContain('1 other model');
    expect(sixth.container.textContent).not.toContain('1 other models');
    sixth.unmount();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
  });

  test('keeps recorded usage available when the no-cache price lookup fails', async () => {
    vi.mocked(api.tokenPrices).mockRejectedValue(new Error('prices offline'));
    vi.spyOn(api, 'tokenUsage').mockResolvedValue(tokenUsageFixture());
    const user = withMouse(userEvent.setup());
    render(<UsageButton />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    expect(await screen.findByRole('button', { name: 'About claude-sonnet-5 token split' })).toBeTruthy();
    await waitFor(() => expect(summaryCost('Cache saving').textContent).toBe('—'));
    expect(summaryCost('Estimated cost').textContent).toBe('$1.87');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('group', { name: 'Total token split' })).toBeTruthy();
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
    render(<UsageButton />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    await screen.findByRole('button', { name: 'About claude-sonnet-5 token split' });
    expect(summaryCost('Cache saving').textContent).toBe('Loading…');
    refresh();
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByText('Total tokens').closest('dt')!.nextElementSibling!.textContent).toBe('9.2M'),
    );
    expect(summaryCost('Estimated cost').textContent).toBe('$13.08');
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
    render(<UsageButton />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    await screen.findByRole('button', { name: 'About claude-sonnet-5 token split' });
    refresh();
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      expect.stringContaining('Showing the last read'),
    );
    expect(screen.getByRole('button', { name: 'About claude-sonnet-5 token split' })).toBeTruthy();
  });
});
