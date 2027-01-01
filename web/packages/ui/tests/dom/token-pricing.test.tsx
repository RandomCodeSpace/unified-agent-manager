import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { sidebar } from './render';
import { closeSettings, openSettings, toPage } from './settings-page';

const field = (form: ReturnType<typeof within>, name: string) =>
  form.getByRole<HTMLInputElement>('spinbutton', { name, exact: true });

describe('model token prices', () => {
  test('each model has its price at its row; the models that only the usage names stand in one line', async () => {
    const { user, page } = await openSettings('Models');
    const own = within(page.getByRole('group', { name: 'GitHub Copilot' }));
    expect(await own.findByRole('button', { name: 'Price of GPT-5 mini: No price' })).toBeTruthy();
    const others = within(await page.findByRole('list', { name: 'Prices of other models', hidden: true }));
    expect(others.getByRole('button', { name: 'Price of gpt-6-luna: No price', hidden: true })).toBeTruthy();
    // A press opens the form below the row, with the prices that stand now and where they come from.
    await user.click(
      others.getByRole('button', { name: 'Price of claude-sonnet-5: 3.00 in, 15.00 out', hidden: true }),
    );
    const form = within(others.getByRole('form', { name: 'Prices of claude-sonnet-5', hidden: true }));
    expect(form.getByText(/^From LiteLLM\./).textContent).not.toContain('take their place');
    await user.click(form.getByRole('button', { name: 'About these prices', hidden: true }));
    expect(screen.getByRole('tooltip').textContent).toBe(
      'For the estimates in Usage only. Prices that you save take their place.',
    );
    expect(field(form, 'Input').value).toBe('3');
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
    const usage = within(await screen.findByRole('region', { name: 'Usage' }));
    await usage.findByText('$0.08');
    expect(usage.queryByText(/missing prices/)).toBeNull();
    expect(usage.queryByRole('button', { name: /^Add prices/ })).toBeNull();
    await user.click(usage.getByRole('button', { name: 'Close usage' }));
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
