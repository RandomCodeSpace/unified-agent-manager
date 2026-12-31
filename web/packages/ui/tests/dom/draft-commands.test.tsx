// A new Thread's first message that starts with a command name: the draft has no command list yet.
import { screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { api, type SessionSummary } from '../../src/api';
import * as data from '../../src/mock/data';
import { composer, findNewThread, openMenu, openStartAgent, renderApp, setBudget } from './render';

afterEach(() => vi.restoreAllMocks());

/** A draft for notes-site with the given first message typed, if any. */
async function draft(text = '') {
  const create = vi.spyOn(api, 'createSession');
  const command = vi
    .spyOn(api, 'command')
    .mockResolvedValue({ request_id: 'plan', status: 'accepted', time: new Date().toISOString() });
  const prompt = vi.spyOn(api, 'prompt');
  const rendered = renderApp('#new=p3');
  await findNewThread('notes-site');
  if (text) await rendered.user.type(composer(), text);
  return { ...rendered, create, command, prompt };
}

test('/plan with a task as the first message starts the Thread and runs /plan with that task, never as a prompt', async () => {
  const { user, create, command, prompt } = await draft('/');
  expect(
    await screen.findByText(
      'Commands are available after the first message. /plan with a task starts the thread in Plan.',
    ),
  ).toBeTruthy();
  await user.type(composer(), 'plan Add a file named PLAN-TEST.md');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(command).toHaveBeenCalledOnce());
  expect(create).toHaveBeenCalledOnce();
  const created = (await create.mock.results[0].value) as SessionSummary;
  expect(command.mock.calls[0].slice(0, 3)).toEqual([created.id, 'plan', 'Add a file named PLAN-TEST.md']);
  expect(prompt).not.toHaveBeenCalled();
});

test("/plan as the first message keeps the draft's budget and Autopilot in the Thread's launch", async () => {
  const state = data.seed();
  state.settings.autopilot = true;
  const copilot = state.meta.providers.find((p) => p.name === 'copilot')!;
  copilot.capabilities = { ...copilot.capabilities, execution_modes: true, usage: true };
  vi.spyOn(data, 'seed').mockReturnValue(state);
  const { user, create, command, prompt } = await draft();
  const menu = await openMenu(user, /^Permissions: (.+ · )?Safe$/);
  await user.click(menu.getByRole('menuitemcheckbox', { name: /^Autopilot/ }));
  await user.keyboard('{Escape}');
  expect(await screen.findByRole('button', { name: /^Permissions: (.+ · )?Safe · Autopilot$/ })).toBeTruthy();
  const budget = await setBudget(user, '40', await openStartAgent(user));
  expect(await budget.findByText('stops at 40')).toBeTruthy();
  await user.keyboard('{Escape}');
  await user.type(composer(), '/plan Add a file named PLAN-TEST.md');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(command).toHaveBeenCalledOnce());
  expect(create).toHaveBeenCalledOnce();
  expect(create.mock.calls[0][0]).toMatchObject({ autopilot: true, budget: { credits: 40, quota_percent: 0 } });
  expect(command.mock.calls[0].slice(1, 3)).toEqual(['plan', 'Add a file named PLAN-TEST.md']);
  expect(prompt).not.toHaveBeenCalled();
});

test('a first /plan the service refuses leaves the created Thread with the message in its composer and a notice', async () => {
  const { user, create, command, prompt } = await draft('/plan Add a file named PLAN-TEST.md');
  command.mockRejectedValue(new Error('the service refused the command'));
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(window.location.hash).toMatch(/^#task=t\d+$/));
  expect(create).toHaveBeenCalledOnce();
  expect(
    await screen.findByText(
      'The thread was created, but its first message was not sent: the service refused the command. The message is in its composer.',
    ),
  ).toBeTruthy();
  await waitFor(() => expect(composer().value).toBe('/plan Add a file named PLAN-TEST.md'));
  expect(prompt).not.toHaveBeenCalled();
});

test('/plan without a task as the first message is refused and kept', async () => {
  const { user, create, command, prompt } = await draft('/plan');
  expect(await screen.findByText('/plan needs a task as the first message.')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: /^Send/ }));
  expect(create).not.toHaveBeenCalled();
  expect(command).not.toHaveBeenCalled();
  expect(prompt).not.toHaveBeenCalled();
  expect(composer().value).toBe('/plan');
});

test('another command name as the first message is refused and kept: /allow-all never changes the mode', async () => {
  const { user, create, command, prompt } = await draft('/allow-all on');
  expect(await screen.findByText('/allow-all runs once the thread has started. Send a message first.')).toBeTruthy();
  const send = screen.getByRole('button', { name: /^Send/ });
  expect(send.getAttribute('aria-disabled')).toBe('true');
  await user.click(send);
  await user.type(composer(), '{Enter}');
  expect(create).not.toHaveBeenCalled();
  expect(command).not.toHaveBeenCalled();
  expect(prompt).not.toHaveBeenCalled();
  expect(composer().value).toBe('/allow-all on');
  expect(screen.getByRole('button', { name: /^Permissions:.*Safe/ })).toBeTruthy();
  // Its alias too.
  await user.clear(composer());
  await user.type(composer(), '/yolo');
  expect(await screen.findByText('/yolo runs once the thread has started. Send a message first.')).toBeTruthy();
});

test('text that only starts with a slash, such as a path, still goes as the first message', async () => {
  const { user, create, command, prompt } = await draft('/etc/hosts has a typo');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(prompt).toHaveBeenCalledOnce());
  expect(create).toHaveBeenCalledOnce();
  expect(prompt.mock.calls[0][1]).toBe('/etc/hosts has a typo');
  expect(command).not.toHaveBeenCalled();
});
