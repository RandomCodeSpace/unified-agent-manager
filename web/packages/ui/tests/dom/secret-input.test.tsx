// A command that waits for a password or a token is answered on the composer in a field of its own. The value goes
// to the answer route only: never into the message box, the tab's or the browser's storage, or the transcript.
import { createEvent, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test } from 'vitest';
import type { Interaction, ToolCall } from '../../src/api';
import { questionOf } from '../../src/lib/transcript';
import { ARRIVAL_GUARD_MS } from '../../src/lib/arrivalGuard';
import { composer, log, openTask, renderApp } from './render';

const VALUE = 'Fake-Token-31x';

async function openSecret(kind: string) {
  history.replaceState(null, '', `/?secret=${kind}#task=t-secret`);
  onTestFinished(() => history.replaceState(null, '', '/'));
  const rendered = renderApp();
  const send = await screen.findByRole('button', { name: /^(Run with secret|Send to git|Answer yes)$/ });
  return { ...rendered, send, box: within(send.closest('form')!) };
}

const stored = () => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]);

describe('a command that waits for a secret', () => {
  test('shows the exact command, masks the value, and sends it to the command only', async () => {
    const { user, mock, box, send } = await openSecret('token');
    expect(box.getByRole('group', { name: 'Command' }).textContent).toBe('npm publish --access public');
    expect(box.getByText('The agent asks')).toBeTruthy();
    expect(composer()).toBeNull(); // no message box for the value to end up in
    expect(send.getAttribute('aria-disabled')).toBe('true');

    const input = box.getByLabelText<HTMLInputElement>('NPM_TOKEN', { selector: 'input' });
    expect(input.type).toBe('password');
    await user.type(input, VALUE);
    expect(send.getAttribute('aria-disabled')).toBeNull();
    await user.click(box.getByRole('button', { name: 'Show the value' }));
    expect(input.type).toBe('text');
    // The composer writes its drafts and picks after a pause and when the page is left.
    await new Promise((r) => setTimeout(r, 600));
    window.dispatchEvent(new Event('pagehide'));
    expect(stored()).not.toContain(VALUE);

    await user.type(input, '{Enter}');
    await waitFor(() => expect(composer()).not.toBeNull());
    expect(mock.received).toEqual([{ route: 'answer', session: 't-secret', body: { answers: [[VALUE]] } }]);
    expect(composer().value).toBe('');
    expect(document.body.innerHTML).not.toContain(VALUE);
    expect(stored()).not.toContain(VALUE);
    expect(log().queryByText('You wrote')).toBeNull();
  });

  test('a value is remembered only with the check box, and the time without a question goes with it', async () => {
    const { user, mock, box, send } = await openSecret('token');
    expect(box.getAllByText('npm @acme').length).toBeGreaterThan(0); // which credential, as one variable can take several
    const remember = box.getByRole<HTMLInputElement>('checkbox', { name: 'Remember for 24 hours' });
    expect(remember.checked).toBe(false);
    expect(box.queryByRole('combobox')).toBeNull();
    await user.type(box.getByLabelText('NPM_TOKEN', { selector: 'input' }), VALUE);
    await user.click(remember);
    await user.selectOptions(box.getByRole('combobox', { name: 'When this command asks' }), 'Do not ask for 4 hours');
    await user.click(send);
    await waitFor(() => expect(mock.received).toHaveLength(1));
    expect(mock.received[0].body).toEqual({ answers: [[VALUE]], keep: { quiet_minutes: 240 } });
    expect(stored()).not.toContain(VALUE);
  });

  test('a remembered value goes without typing, and the browser does not have it', async () => {
    const { user, mock, box, send } = await openSecret('saved');
    const input = box.getByLabelText<HTMLInputElement>('NPM_TOKEN', { selector: 'input' });
    expect(input.value).toBe('');
    expect(box.getByText('21h left')).toBeTruthy();
    expect(send.getAttribute('aria-disabled')).toBeNull();
    input.focus();
    await new Promise((r) => setTimeout(r, ARRIVAL_GUARD_MS + 50));
    await user.keyboard('{Enter}');
    await waitFor(() => expect(mock.received).toHaveLength(1));
    expect(mock.received[0].body).toEqual({ saved: true });
  });

  test('another value takes the place of the remembered one for this command', async () => {
    const { user, mock, box, send } = await openSecret('saved');
    await user.type(box.getByLabelText('NPM_TOKEN', { selector: 'input' }), VALUE);
    expect(box.queryByText('21h left')).toBeNull();
    await user.click(send);
    await waitFor(() => expect(mock.received).toHaveLength(1));
    expect(mock.received[0].body).toEqual({ answers: [[VALUE]] });
  });

  test('Forget empties the field', async () => {
    const { user, box, send } = await openSecret('saved');
    await user.click(box.getByRole('button', { name: 'Forget the saved value' }));
    await waitFor(() => expect(send.getAttribute('aria-disabled')).toBe('true'));
    expect(box.getByRole('checkbox', { name: 'Remember for 24 hours' })).toBeTruthy();
  });

  test('a value that the same command just used, or that the agent refuses, says so', async () => {
    const { mock, box } = await openSecret('token');
    const again = (secret: object) =>
      mock.broadcast('interaction', {
        session_id: 't-secret',
        interaction: {
          id: 'secret-1',
          kind: 'question',
          title: 'Secret for NPM_TOKEN',
          state: 'pending',
          time: new Date().toISOString(),
          questions: [{ text: 'It needs a token.', custom: true }],
          secret: { name: 'NPM_TOKEN', credential: 'npm @acme', command: 'npm publish', input: 'secret', ...secret },
        },
      });
    const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
    again({ saved: { id: 's', until: at(600), used_at: at(-1) } });
    expect(await box.findByText(/This command already used the saved value/)).toBeTruthy();
    again({ another: true });
    expect(await box.findByText(/the saved value does not work/)).toBeTruthy();
    expect(box.queryByText(/already used/)).toBeNull();
  });

  test('a request that ends while the owner types leaves nothing in the message box', async () => {
    const { user, mock, box } = await openSecret('git');
    expect(box.getByText('git asks')).toBeTruthy();
    await user.type(box.getByLabelText('Password'), VALUE);
    const ended = {
      id: 'secret-1',
      kind: 'question',
      title: 'Password for git',
      state: 'expired',
      time: new Date().toISOString(),
    };
    mock.broadcast('interaction', { session_id: 't-secret', interaction: ended });
    await waitFor(() => expect(composer()).not.toBeNull());
    expect(composer().value).toBe('');
    expect(document.body.innerHTML + stored()).not.toContain(VALUE);
    fireEvent.keyDown(composer(), { key: 'Enter' });
    expect(mock.received).toEqual([]);
  });

  test('a host key check is a yes or a decline, with nothing to type', async () => {
    const { user, mock, box, send } = await openSecret('host');
    expect(box.queryByRole('textbox')).toBeNull();
    expect(box.getByText('ED25519 key')).toBeTruthy();
    expect(box.getByText('Trust this server?', { ignore: '[data-request] *' })).toBeTruthy();
    await user.click(send);
    await waitFor(() => expect(mock.received).toHaveLength(1));
    expect(mock.received[0].body).toEqual({ answers: [['yes']] });
  });

  test('a second request waits for the first: it is never a plain text card, and Enter cannot slip to it', async () => {
    const { user, mock, box } = await openSecret('token');
    const second = {
      id: 'secret-2',
      kind: 'question',
      title: 'Confirm for ssh',
      state: 'pending',
      time: new Date().toISOString(),
      questions: [{ text: 'Are you sure you want to continue connecting?', custom: true }],
      secret: { program: 'ssh', command: 'ssh build.example.org', input: 'confirm' },
    };
    mock.broadcast('interaction', { session_id: 't-secret', interaction: second });
    await user.type(box.getByLabelText('NPM_TOKEN', { selector: 'input' }), VALUE);
    expect(screen.queryByText('Are you sure you want to continue connecting?')).toBeNull();
    // The first one ends elsewhere while the owner is about to press Enter.
    mock.broadcast('interaction', {
      session_id: 't-secret',
      interaction: { ...second, id: 'secret-1', state: 'expired' },
    });
    const yes = await screen.findByRole('button', { name: 'Answer yes' });
    expect(yes.textContent).toBe('Answer yes'); // Enter does nothing here, so it is not named
    yes.focus();
    await user.keyboard('{Enter}');
    expect(mock.received).toEqual([]);
  });

  test('Decline gives no value', async () => {
    const { user, mock, box } = await openSecret('token');
    await user.type(box.getByLabelText('NPM_TOKEN', { selector: 'input' }), VALUE);
    await user.click(box.getByRole('button', { name: 'Decline' }));
    await waitFor(() => expect(mock.received).toHaveLength(1));
    expect(mock.received[0].body).toEqual({ reject: true });
  });

  test('takes no file, and a file that is dropped on it does not open in place of UAM', async () => {
    const { box, send } = await openSecret('token');
    expect(box.queryByRole('button', { name: /^Attach/ })).toBeNull();
    const over = createEvent.dragOver(send, { dataTransfer: { types: ['Files'], dropEffect: 'copy' } });
    fireEvent(send, over);
    expect(over.defaultPrevented).toBe(true);
  });

  test('a draft written before the request comes back after it', async () => {
    const { user, mock } = await openTask('t1');
    await user.type(composer(), 'my own words');
    const secret = { name: 'NPM_TOKEN', command: 'npm publish', input: 'secret' };
    const asked = {
      id: 'secret-9',
      kind: 'question',
      title: 'Secret for NPM_TOKEN',
      state: 'pending',
      time: new Date().toISOString(),
      questions: [{ text: 'It needs a token.', custom: true }],
      secret,
    };
    mock.broadcast('interaction', { session_id: 't1', interaction: asked });
    // The words stay until the owner goes to the request.
    const go = await screen.findByRole('button', { name: 'Answer it' });
    expect(composer().value).toBe('my own words');
    await user.click(go);
    await screen.findByLabelText('NPM_TOKEN', { selector: 'input' });
    expect(screen.getByText('Draft kept: my own words')).toBeTruthy();
    mock.broadcast('interaction', { session_id: 't1', interaction: { ...asked, state: 'expired' } });
    await waitFor(() => expect(composer()?.value).toBe('my own words'));
  });
});

test('a command that waited for a secret stays a command in the conversation, not a question', () => {
  const secret = { name: 'NPM_TOKEN', command: 'npm publish', input: 'secret' as const };
  const interaction = { id: 'i', kind: 'question', state: 'answered', secret } as Interaction;
  const tool = { name: 'uam_run_with_secret', status: 'completed', output: 'Exit code 0.' } as ToolCall;
  expect(questionOf(tool, interaction, false)).toBeNull();
  expect(questionOf(tool, { ...interaction, secret: undefined }, false)).not.toBeNull();
});

test('Settings list what UAM remembers, and Forget takes one away', async () => {
  const { user } = renderApp('#settings/access');
  const list = within(await screen.findByRole('list', { name: 'Saved passwords and tokens' }));
  expect(list.getAllByRole('listitem')).toHaveLength(2);
  expect(list.getByText(/A command runs without asking/)).toBeTruthy();
  await user.click(list.getByRole('button', { name: 'Forget npm @acme' }));
  await waitFor(() => expect(list.getAllByRole('listitem')).toHaveLength(1));
  expect(list.queryByText('npm @acme')).toBeNull();
});
