// The output styles on the page New threads: one row for each style, and one form for a new one or a change.
import { waitFor, within } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import { api } from '../../src/api';
import { off } from './render';
import { openSettings, savedSettings, setting } from './settings-page';

const watch = () => {
  const save = vi.spyOn(api, 'updateWebSettings');
  onTestFinished(() => save.mockRestore());
  return save;
};
async function openStyles() {
  const view = await openSettings('New threads');
  return { ...view, styles: within(view.page.getByRole('group', { name: 'Output styles' })) };
}

test('a new style is saved trimmed, with the others, and a used or reserved name is refused', async () => {
  savedSettings({ output_styles: [{ name: 'Terse', text: 'Be terse.' }] });
  const send = watch();
  const { user, styles } = await openStyles();
  await user.click(styles.getByRole('button', { name: 'Add style' }));
  const form = within(styles.getByRole('form', { name: 'Add a style' }));
  const name = form.getByRole('textbox', { name: 'Style name' });
  const save = form.getByRole('button', { name: 'Save style' });
  expect(off(save)).toBe(true);
  await user.type(form.getByRole('textbox', { name: 'Style text' }), 'Be warm.');
  for (const used of ['terse', 'Copilot', 'simplified technical english']) {
    await user.clear(name);
    await user.type(name, used);
    expect(form.getByText('Another style has this name.'), used).toBeTruthy();
    expect(off(save)).toBe(true);
  }
  await user.clear(name);
  await user.type(name, ' Warm ');
  await user.click(save);
  expect(send).toHaveBeenCalledWith({
    output_styles: [
      { name: 'Terse', text: 'Be terse.' },
      { name: 'Warm', text: 'Be warm.' },
    ],
  });
  await waitFor(() => expect(styles.queryByRole('form')).toBeNull());
  expect(styles.getByRole('button', { name: 'Edit Warm' })).toBeTruthy();
});

test('a removed style is gone at once, and Undo puts it back at its place, as the default if it was that', async () => {
  savedSettings({
    output_styles: [
      { name: 'A', text: 'One.' },
      { name: 'B', text: 'Two.' },
    ],
    output_style: 'A',
  });
  const send = watch();
  const { user, styles } = await openStyles();
  await user.click(styles.getByRole('button', { name: 'Remove A' }));
  expect(send).toHaveBeenLastCalledWith({ output_styles: [{ name: 'B', text: 'Two.' }] });
  await waitFor(() => expect(styles.queryByRole('button', { name: 'Remove A' })).toBeNull());
  await user.click(await styles.findByRole('button', { name: /^Undo/ }));
  expect(send).toHaveBeenLastCalledWith({
    output_styles: [
      { name: 'A', text: 'One.' },
      { name: 'B', text: 'Two.' },
    ],
    output_style: 'A',
  });
  await waitFor(() =>
    expect(styles.getAllByRole('button', { name: /^Remove / }).map((b) => b.getAttribute('aria-label'))).toEqual([
      'Remove A',
      'Remove B',
    ]),
  );
});

test('a built-in style shows its complete text, can be the default, and cannot be changed', async () => {
  const send = watch();
  const { user, styles } = await openStyles();
  const name = 'Simplified Technical English';
  const row = within(setting(`style ${name}`));
  expect(row.getByText(/^Built in\./)).toBeTruthy();
  expect(row.queryByRole('button', { name: /^(Edit|Remove)/ })).toBeNull();
  await user.click(row.getByRole('button', { name: /^More/ }));
  expect(row.getByRole('button', { name: /^Less/ })).toBeTruthy();
  await user.click(styles.getByRole('button', { name: `Make ${name} the default` }));
  expect(send).toHaveBeenCalledWith({ output_style: name });
  await waitFor(() => expect(row.getByText('Default')).toBeTruthy());
});

test('a changed name goes with the default, and a refused change stays in the form', async () => {
  savedSettings({ output_styles: [{ name: 'Terse', text: 'Be terse.' }], output_style: 'Terse' });
  const send = watch().mockRejectedValueOnce(new Error('no room'));
  const { user, styles } = await openStyles();
  await user.click(styles.getByRole('button', { name: 'Edit Terse' }));
  const form = within(styles.getByRole('form', { name: 'Edit Terse' }));
  const name = form.getByRole<HTMLInputElement>('textbox', { name: 'Style name' });
  await user.clear(name);
  await user.type(name, 'Concise');
  await user.click(form.getByRole('button', { name: 'Save style' }));
  expect(await form.findByText(/no room/)).toBeTruthy();
  expect(name.value).toBe('Concise');
  await user.click(form.getByRole('button', { name: 'Save style' }));
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  expect(send).toHaveBeenLastCalledWith({
    output_styles: [{ name: 'Concise', text: 'Be terse.' }],
    output_style: 'Concise',
  });
  await waitFor(() => expect(styles.queryByRole('form')).toBeNull());
  expect(styles.getByRole('button', { name: 'Edit Concise' })).toBeTruthy();
});
