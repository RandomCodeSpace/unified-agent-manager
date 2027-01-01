// Settings that are one list or one object of several rows: a row changes, takes back and tries again only its own part.
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { api, type Settings } from '../../src/api';
import { checked, pickOption } from './render';
import { openSettings, savedSettings, setting } from './settings-page';

afterEach(() => void vi.restoreAllMocks());

const stored = () => api.webSettings();
const show = (name: string) => screen.getByRole('switch', { name: `Show ${name}` });
const rowOf = (name: string) => within(show(name).closest('li')!);

test('Undo at a hidden model shows that model, and another one that was hidden since stays hidden', async () => {
  const { user } = await openSettings('Models');
  for (const name of ['Kimi K3', 'Qwen3 Coder']) {
    await user.click(show(name));
    await rowOf(name).findByText('Saved');
  }
  const hidden = (await stored()).hidden_models!.copilot!;
  expect(hidden).toHaveLength(2);
  await user.click(rowOf('Kimi K3').getByRole('button', { name: 'Undo' }));
  await waitFor(async () => expect((await stored()).hidden_models?.copilot).toEqual([hidden[1]]));
  expect(checked(show('Kimi K3'))).toBe('true');
  expect(checked(show('Qwen3 Coder'))).toBe('false');
  // And the other way: a model that is shown, with one that was shown after it.
  await user.click(rowOf('Qwen3 Coder').getByRole('button', { name: 'Undo' }));
  await waitFor(async () => expect((await stored()).hidden_models?.copilot ?? []).toEqual([]));
});

test('Try again at a refused model keeps what another row saved since', async () => {
  const { user } = await openSettings('Models');
  const save = vi.spyOn(api, 'updateWebSettings').mockRejectedValueOnce(new Error('the disk is full'));
  await user.click(show('Kimi K3'));
  const again = await rowOf('Kimi K3').findByRole('button', { name: 'Try again' });
  await user.click(show('Qwen3 Coder'));
  await rowOf('Qwen3 Coder').findByText('Saved');
  const other = (await stored()).hidden_models!.copilot!;
  expect(other).toHaveLength(1);
  await user.click(again);
  await waitFor(async () => expect((await stored()).hidden_models?.copilot).toHaveLength(2));
  expect((await stored()).hidden_models!.copilot).toEqual(expect.arrayContaining(other));
  expect(save).toHaveBeenCalledTimes(3);
});

test('a change that waits behind a refused one is saved without it', async () => {
  const { user } = await openSettings('Models');
  let refuse!: (why: Error) => void;
  vi.spyOn(api, 'updateWebSettings').mockImplementationOnce(
    () => new Promise<Settings>((_, reject) => (refuse = reject)),
  );
  await user.click(show('Kimi K3'));
  await user.click(show('Qwen3 Coder'));
  refuse(new Error('the disk is full'));
  await rowOf('Qwen3 Coder').findByText('Saved');
  expect(checked(show('Kimi K3'))).toBe('true');
  expect((await stored()).hidden_models?.copilot).toHaveLength(1);
});

test('Undo at the Utility model of one provider keeps the choice for another one', async () => {
  const real = api.meta.bind(api);
  vi.spyOn(api, 'meta').mockImplementation(async () => {
    const meta = structuredClone(await real());
    const copilot = meta.providers.find((p) => p.name === 'copilot')!;
    meta.providers.push({ ...copilot, name: 'second', display_name: 'Second' });
    return meta;
  });
  savedSettings({ title_model: { copilot: 'gpt-5-mini', second: 'gpt-5-mini' } });
  const { user } = await openSettings('Background AI');
  const row = (name: string) => within(setting(`utility-model-${name}`));
  await waitFor(() => setting('utility-model-second'));
  for (const name of ['copilot', 'second']) {
    await pickOption(user, row(name).getByRole('combobox'), 'None (no utility AI)');
    await row(name).findByText('Saved');
  }
  expect((await stored()).title_model).toEqual({ copilot: 'none', second: 'none' });
  await user.click(row('copilot').getByRole('button', { name: 'Undo' }));
  await waitFor(async () => expect((await stored()).title_model).toEqual({ copilot: 'gpt-5-mini', second: 'none' }));
});

test('Undo at the co-author switch keeps the name that was saved since', async () => {
  savedSettings({ coauthor: { enabled: false, name: 'Before <before@example.com>' } });
  const { user } = await openSettings('Git and pipelines');
  const row = (id: string) => within(setting(id));
  await user.click(row('git-coauthor').getByRole('switch'));
  await row('git-coauthor').findByText('Saved');
  const name = await waitFor(() => row('git-coauthor-name').getByRole('textbox'));
  await user.clear(name);
  await user.type(name, 'After <after@example.com>{Enter}');
  await row('git-coauthor-name').findByText('Saved');
  await user.click(row('git-coauthor').getByRole('button', { name: 'Undo' }));
  await waitFor(async () =>
    expect((await stored()).coauthor).toEqual({ enabled: false, name: 'After <after@example.com>' }),
  );
});
