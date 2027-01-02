import { waitFor, within } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import { api } from '../../src/api';
import { DEFAULT_AGENT_PROMPT } from '../../src/api/agent-prompt';
import { checked } from './render';
import { openSettings } from './settings-page';

test("UAM's instructions are off at first; on, their text can be changed and put back", async () => {
  const save = vi.spyOn(api, 'updateWebSettings');
  onTestFinished(() => save.mockRestore());
  const { user, page } = await openSettings('New threads');
  const on = page.getByRole('switch', { name: 'Use the instructions of UAM' });
  expect(checked(on)).toBe('false');
  expect(page.queryByRole('button', { name: 'Change Instructions' })).toBeNull();
  await user.click(on);
  await waitFor(() => expect(save).toHaveBeenLastCalledWith({ own_prompt: true }));
  const change = await page.findByRole('button', { name: 'Change Instructions' });
  await user.click(change);
  // The form starts with the default, which nobody writes anew.
  const form = within(page.getByRole('form', { name: 'Instructions' }));
  const field = form.getByRole<HTMLTextAreaElement>('textbox', { name: 'Instructions' });
  expect(field.value).toBe(DEFAULT_AGENT_PROMPT);
  const button = form.getByRole<HTMLButtonElement>('button', { name: 'Save' });
  expect(button.disabled).toBe(true);
  expect(form.queryByRole('button', { name: 'Reset to default' })).toBeNull();
  await user.click(field);
  await user.paste(' Greet first.');
  const text = field.value;
  expect(text).toContain('Greet first.');
  await user.click(button);
  await waitFor(() => expect(save).toHaveBeenLastCalledWith({ agent_prompt: text.trim() }));
  expect(await page.findByText('Your own text')).toBeTruthy();
  await user.click(change);
  await user.click(page.getByRole('button', { name: 'Reset to default' }));
  await waitFor(() => expect(save).toHaveBeenLastCalledWith({ agent_prompt: '' }));
  await waitFor(() => expect(page.queryByText('Your own text')).toBeNull());
});
