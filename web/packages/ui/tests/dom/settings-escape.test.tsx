// Escape closes a form of Settings only while it says what is saved. A draft that came back with its page is no less
// written than one that was typed just now.
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { api } from '../../src/api';
import type { User } from './render';
import { openSettings, savedSettings, toList, toPage } from './settings-page';

afterEach(() => void vi.restoreAllMocks());

interface Form {
  page: string;
  open: string | RegExp;
  form: string;
  field: string;
  saved?: string;
}
const FORMS: Form[] = [
  {
    page: 'Git and pipelines',
    open: 'Change Commit messages',
    form: 'Commit messages',
    field: 'Commit messages',
    saved: 'Short',
  },
  {
    page: 'New threads',
    open: 'Change Instructions',
    form: 'Instructions',
    field: 'Instructions',
    saved: 'Work well',
  },
  { page: 'New threads', open: 'Add style', form: 'Add a style', field: 'Style text' },
  { page: 'New threads', open: 'Edit Terse', form: 'Edit Terse', field: 'Style text', saved: 'Be terse.' },
  { page: 'Access', open: 'Add domain', form: 'Add a trusted domain', field: 'Domain' },
  { page: 'Accounts', open: 'Add host', form: 'Add a GitLab host', field: 'Host' },
  {
    page: 'Accounts',
    open: 'Edit gitlab.example.com',
    form: 'Edit gitlab.example.com',
    field: 'Host',
    saved: 'gitlab.example.com',
  },
  { page: 'Models', open: 'Add provider', form: 'Add a provider', field: 'Base URL' },
  { page: 'Models', open: /^Price of Qwen3 Coder/, form: 'Prices of Qwen3 Coder', field: 'Input', saved: '2' },
];

const type = async (user: User, field: HTMLInputElement, text: string) => {
  await user.clear(field);
  if (text) await user.type(field, text);
};

test.each(FORMS)('$page, $form', async ({ page: name, open, form: title, field: label, saved = '' }) => {
  savedSettings({
    commit_prompt: 'Short',
    own_prompt: true,
    agent_prompt: 'Work well',
    output_styles: [{ name: 'Terse', text: 'Be terse.' }],
    gitlab_hosts: [{ host: 'gitlab.example.com', auth_source: 'auto', token_present: false }],
  });
  vi.spyOn(api, 'tokenPrices').mockResolvedValue({
    models: [
      { provider: 'copilot', model: 'openrouter/qwen/qwen3-coder', rates: { input: 2, output: 8 }, source: 'manual' },
    ],
  } as Awaited<ReturnType<typeof api.tokenPrices>>);
  vi.spyOn(api, 'gitlabStatus').mockReturnValue(new Promise(() => {}));
  const { user } = await openSettings(name);
  if (name === 'Access') await toList(user, 'Trusted domains');
  const form = () => screen.queryByRole('form', { name: title });
  const field = () =>
    within(form()!)
      .getAllByLabelText<HTMLInputElement>(new RegExp(`^${label}`))
      .find((el) => el.matches('input, textarea'))!;
  await user.click(await screen.findByRole('button', { name: open }));
  const other = saved && name === 'Models' ? '3' : 'other.example.com';
  await type(user, field(), other);
  await toPage(user, 'Health');
  await toPage(user, name);
  await waitFor(() => expect(form()).toBeTruthy());
  field().focus();
  await user.keyboard('{Escape}');
  expect(field().value).toBe(other);
  // Emptied, it is not what is saved either.
  if (saved) {
    await type(user, field(), '');
    await user.keyboard('{Escape}');
    expect(field().value).toBe('');
  }
  await type(user, field(), saved);
  await toPage(user, 'Health');
  await toPage(user, name);
  await waitFor(() => expect(form()).toBeTruthy());
  field().focus();
  await user.keyboard('{Escape}');
  await waitFor(() => expect(form()).toBeNull());
  // Settings stay open under it.
  expect(screen.getByRole('navigation', { name: 'Settings pages' })).toBeTruthy();
});

test('a press beside the window closes Settings, but not while a secret is typed, which nothing keeps', async () => {
  const { user } = await openSettings('Models');
  const beside = () => user.click(document.querySelector('.nd-backdrop')!);
  await user.click(await screen.findByRole('button', { name: 'Add provider' }));
  const form = within(screen.getByRole('form', { name: 'Add a provider' }));
  const key = form.getAllByLabelText<HTMLInputElement>(/^API key/).find((el) => el.type === 'password')!;
  await user.type(key, 'typed-only');
  await beside();
  expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy();
  expect(key.value).toBe('typed-only');
  await user.clear(key);
  await beside();
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull());
});
