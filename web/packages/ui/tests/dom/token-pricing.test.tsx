import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { sidebar } from './render';
import { closeSettings, openSettings, savedSettings, toPage } from './settings-page';

const field = (form: ReturnType<typeof within>, name: string) =>
  form.getByRole<HTMLInputElement>('spinbutton', { name, exact: true });

describe('model token prices', () => {
  test("Copilot's own models have the price that Copilot bills, which nobody edits; a model of another provider has a price of its own", async () => {
    const { user, page } = await openSettings('Models');
    const own = within(page.getByRole('group', { name: 'GitHub Copilot' }));
    expect(await own.findByText('1.00 in, 5.00 out')).toBeTruthy();
    expect(own.getByText('Varies by model')).toBeTruthy();
    expect(own.queryByRole('button', { name: /^Price of / })).toBeNull();
    // The name says which model it is: no ID beside it.
    expect(own.queryByText('claude-haiku-4.5')).toBeNull();
    await user.click(page.getByRole('button', { name: 'Price of Qwen3 Coder: No price' }));
    const form = within(page.getByRole('form', { name: 'Prices of Qwen3 Coder' }));
    await user.click(form.getByRole('button', { name: 'About these prices' }));
    expect(screen.getByRole('tooltip').textContent).toBe(
      'For the estimates in Usage only. Input and output are necessary for an estimate.',
    );
    // What only the usage names stands in one line.
    const others = within(await page.findByRole('list', { name: 'Prices of other models', hidden: true }));
    expect(others.getByRole('button', { name: 'Price of gpt-6-luna: No price', hidden: true })).toBeTruthy();
    expect(others.getByText('3.00 in, 15.00 out')).toBeTruthy();
  });

  test('the models of the menus come first; one that a press hides stays at its place until the page opens again', async () => {
    savedSettings({ hidden_models: { copilot: ['claude-haiku-4.5'] } });
    const { user, page } = await openSettings('Models');
    const names = (of: typeof page) =>
      within(of.getByRole('group', { name: 'GitHub Copilot' }))
        .getAllByRole('switch')
        .map((s) => s.getAttribute('aria-label'));
    expect(names(page).at(-1)).toBe('Show Claude Haiku 4.5');
    const [first] = names(page);
    await user.click(page.getByRole('switch', { name: first! }));
    await waitFor(() => expect(page.getByRole<HTMLInputElement>('switch', { name: first! }).checked).toBe(false));
    expect(names(page)[0]).toBe(first);
    await toPage(user, 'Features');
    const again = await toPage(user, 'Models');
    expect(names(again).slice(-2)).toEqual(['Show Claude Haiku 4.5', first]);
  });

  test('saves input and output without cache, keeps them, and recalculates Usage; Remove my prices takes them back', async () => {
    const { user, page } = await openSettings('Models');
    const others = async () => within(await page.findByRole('list', { name: 'Prices of other models', hidden: true }));
    await user.click(
      await (await others()).findByRole('button', { name: 'Price of gpt-6-luna: No price', hidden: true }),
    );
    const form = within((await others()).getByRole('form', { name: 'Prices of gpt-6-luna', hidden: true }));
    const save = form.getByRole('button', { name: 'Save prices' });
    expect(save).toHaveProperty('disabled', true);
    await user.type(field(form, 'Input'), '2');
    await user.type(field(form, 'Output'), '10');
    expect(field(form, 'Cache read').value).toBe('');
    expect(field(form, 'Cache write').value).toBe('');
    await user.click(save);
    expect(
      await (await others()).findByRole('button', { name: 'Price of gpt-6-luna: 2.00 in, 10.00 out', hidden: true }),
    ).toBeTruthy();
    await closeSettings(user);

    const nav = await sidebar();
    await user.click(nav.getByRole('button', { name: /^Usage/ }));
    const usage = within(await screen.findByRole('dialog', { name: 'Usage' }));
    await usage.findByText('$0.08');
    expect(usage.queryByText(/missing prices/)).toBeNull();
    expect(usage.queryByRole('button', { name: /^Add prices/ })).toBeNull();
    await user.click(usage.getByRole('button', { name: 'Close' }));
    await user.click((await sidebar()).getByRole('button', { name: 'Settings', exact: true }));

    const again = await toPage(user, 'Models');
    const row = await again.findByRole('button', { name: 'Price of gpt-6-luna: 2.00 in, 10.00 out', hidden: true });
    await user.click(row);
    const mine = within(again.getByRole('form', { name: 'Prices of gpt-6-luna', hidden: true }));
    expect(mine.getByText(/^These prices are yours\./)).toBeTruthy();
    // Zero is a price: a cache that costs nothing is not a cache without a price.
    await user.type(field(mine, 'Cache read'), '0');
    await user.click(mine.getByRole('button', { name: 'Save prices' }));
    await waitFor(() => expect(again.queryByRole('form', { hidden: true })).toBeNull());
    await user.click(row);
    const last = within(again.getByRole('form', { name: 'Prices of gpt-6-luna', hidden: true }));
    expect(field(last, 'Cache read').value).toBe('0');
    await user.click(last.getByRole('button', { name: 'Remove my prices' }));
    expect(await again.findByRole('button', { name: 'Price of gpt-6-luna: No price', hidden: true })).toBeTruthy();
  });
});
