import { render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import type { Interaction } from '../../src/api';
import { DecidedRow } from '../../src/components/interactions/parts';
import { ask, openAsk } from './ask';
import { checked, modelButton, off, openModels, openTask, withUam } from './render';

test('Assisted is an opt-in, clearly labelled mode where the provider supports it', async () => {
  const { user } = await openTask('t1');
  const button = await modelButton(/, Permissions: Safe$/);
  const menu = await openModels(user);
  const item = menu.getByRole('radio', { name: 'Assisted' });
  expect(checked(item)).toBe('false');
  await user.click(item);
  expect(menu.getByText('A small model approves; the rest ask you.')).toBeTruthy();
  expect(checked(menu.getByRole('radio', { name: 'Assisted' }))).toBe('true');
  expect(await modelButton(/, Permissions: Assisted$/)).toBe(button);
});

test('a Task whose provider lacks assisted permissions does not offer it', async () => {
  const { user } = await openTask('t3');
  const menu = await openModels(user);
  expect(menu.getByRole('radio', { name: 'Allow all' })).toBeTruthy();
  expect(menu.queryByRole('radio', { name: 'Assisted' })).toBeNull();
});

test('a runtime that refused assisted shows it disabled with the reason', async () => {
  const { user } = await openTask('t4');
  const menu = await openModels(user);
  expect(off(menu.getByRole('radio', { name: 'Assisted' }))).toBe(true);
  expect(menu.getByText(/^Asks before risky actions\. .*kept permission mode "manual"/)).toBeTruthy();
});

const request: Interaction = {
  id: 'p',
  kind: 'permission',
  title: 'Write file',
  detail: 'a.txt',
  state: 'pending',
  time: '2026-10-09T00:00:00Z',
  options: [
    { id: 'approve_once', label: 'Allow once', allow_once: true },
    { id: 'reject', label: 'Deny', reject: true },
  ],
};

test('a request the reviewer did not approve says why it still asks', async () => {
  await openAsk({
    ...request,
    assisted: { recommendation: 'requireApproval', model: 'gpt-6-luna', reason: 'writes outside the thread' },
  });
  expect(
    ask().getByText('Assisted review (gpt-6-luna) asks for your decision: writes outside the thread'),
  ).toBeTruthy();
  expect(ask().getByRole('button', { name: 'Allow once' })).toBeTruthy();
});

test('a request UAM holds after an approving review says why it still waits', async () => {
  const why =
    "It names UAM's own command, port or address. UAM works with the owner's rights, so only the owner can allow this.";
  const view = await openAsk({
    ...request,
    title: 'Fetch URL',
    detail: 'http://localhost:8443/api/meta',
    assisted: { recommendation: 'approve', model: 'gpt-6-luna', reason: 'reads public metadata' },
    hold: why,
  });
  expect(ask().getByText('Assisted review (gpt-6-luna) approved it: reads public metadata')).toBeTruthy();
  expect(ask().getByText(withUam(why))).toBeTruthy();
  expect(ask().getByRole('button', { name: 'Allow once' })).toBeTruthy();
  view.unmount();
  // Without a hold the form shows the review alone.
  await openAsk({ ...request, assisted: { recommendation: 'requireApproval', model: 'gpt-6-luna' } });
  expect(ask().getByText('Assisted review (gpt-6-luna) asks for your decision.')).toBeTruthy();
  expect(ask().queryByText(/only the owner can allow/)).toBeNull();
});

test('an unreviewed request shows no review, and an approved one reads as reviewed', async () => {
  const view = await openAsk(request);
  expect(ask().queryByText(/Assisted review/)).toBeNull();
  view.unmount();
  render(<DecidedRow interaction={{ ...request, state: 'answered', resolution: 'allowed (assisted review)' }} />);
  expect(screen.getByText('reviewed')).toBeTruthy();
});

test("a permission shows the agent's reason, and none when it gave none", async () => {
  const view = await openAsk({ ...request, intention: 'Record the release notes' });
  expect(ask().getByText('Record the release notes')).toBeTruthy();
  view.unmount();
  await openAsk(request);
  expect(ask().queryByText('Record the release notes')).toBeNull();
});
