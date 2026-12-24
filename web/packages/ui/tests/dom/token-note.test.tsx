// A token in the text of the composer holds it: Enter and Send send nothing until the owner takes the token out or
// chooses Send anyway. The forms themselves are in ../tokens.test.ts.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { api, type PlanReview } from '../../src/api';
import * as data from '../../src/mock/data';
import { composer, fill, openTask, readIt, renderApp, type User } from './render';

afterEach(() => vi.restoreAllMocks());

/** Clearly false, and built from parts for the scanners of this repository. */
const TOKEN = `gl${'pat-'}UamFakeUamFakeUamFake`;
const NPM = `npm${'_'}${'UamFake12'.repeat(4)}`;
const TEXT = `Publish it with ${TOKEN} please`;
const TAKEN_OUT = 'Publish it with [GitLab token] please';

/** The mock with the setting on, and what `change` does to it. */
function seed(change: (state: data.MockState) => void = () => {}) {
  const state = data.seed();
  state.settings.token_warning = true;
  change(state);
  vi.spyOn(data, 'seed').mockReturnValue(state);
}

const box = () => within(composer().form!);
const note = () => box().queryByRole('alert');
const button = (name: string | RegExp) => box().getByRole<HTMLButtonElement>('button', { name });
/** Enter, Ctrl+Enter and the button: the ways to send that the note stops. */
async function trySending(user: User, send: RegExp) {
  await user.click(composer());
  await user.keyboard('{Enter}{Control>}{Enter}{/Control}');
  await user.click(button(send));
  fireEvent.submit(composer().form!);
}

describe('a thread', () => {
  test('is off by default: the message goes as it is', async () => {
    const { user, mock } = await openTask('t3');
    await fill(user, composer(), TEXT);
    expect(note()).toBeNull();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(mock.received.map((r) => r.body.text)).toEqual([TEXT]));
  });

  test('the note says what it found, once, and leaves the focus in the text; its buttons are before the text for Tab', async () => {
    seed();
    const { user } = await openTask('t3');
    await user.click(composer());
    await user.type(composer(), 'Publish it with ');
    expect(note()).toBeNull();
    await user.paste(TOKEN);
    const said = note()!;
    expect(said.textContent).toBe(
      'GitLab token in your message. The agent and the model can read it, and it stays in the history. Enter does not send it.',
    );
    expect(within(said).queryByRole('button')).toBeNull();
    expect(document.activeElement).toBe(composer());
    // What a screen reader has read stays as it is while the owner types on.
    const changed = vi.fn();
    const watch = new MutationObserver(changed);
    watch.observe(said, { childList: true, characterData: true, subtree: true });
    await user.type(composer(), ' please');
    expect(note()).toBe(said);
    expect(watch.takeRecords()).toEqual([]);
    expect(changed).not.toHaveBeenCalled();
    expect(button(/^Send\. /).getAttribute('aria-label')).toBe(
      'Send. GitLab token in the text: choose in the note above',
    );
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(button('Send anyway'));
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(button('Take it out'));
  });

  test('Take it out puts the name in its place and the caret back, and then Enter sends', async () => {
    seed();
    const { user, mock } = await openTask('t3');
    await fill(user, composer(), TEXT);
    await trySending(user, /^Send\. /);
    expect(mock.received).toEqual([]);
    await user.click(button('Take it out'));
    expect(composer().value).toBe(TAKEN_OUT);
    expect(note()).toBeNull();
    expect(document.activeElement).toBe(composer());
    expect(composer().selectionStart).toBe(TAKEN_OUT.length);
    await user.keyboard(', now{Enter}');
    await waitFor(() => expect(mock.received).toHaveLength(1));
    expect(mock.received[0].body).toMatchObject({ text: `${TAKEN_OUT}, now`, mode: 'send' });
  });

  test('Take it out is one edit of the text box, for its own undo', async () => {
    seed();
    const insert = vi.fn((_command: string, _ui?: boolean, words?: string) => {
      const el = composer();
      el.setRangeText(words!, el.selectionStart, el.selectionEnd, 'end');
      fireEvent.input(el);
      return true;
    });
    Object.assign(document, { execCommand: insert });
    onTestFinished(() => void Reflect.deleteProperty(document, 'execCommand'));
    const { user } = await openTask('t3');
    await fill(user, composer(), `One ${TOKEN} two ${NPM} three`);
    act(() => composer().setSelectionRange(4 + TOKEN.length + 4, 4 + TOKEN.length + 4));
    expect(note()!.textContent).toMatch(/^GitLab token and npm token in your message\./);
    await user.click(button('Take it out'));
    expect(insert.mock.calls).toEqual([['insertText', false, '[GitLab token] two [npm token]']]);
    expect(composer().value).toBe('One [GitLab token] two [npm token] three');
    expect(composer().value.slice(0, composer().selectionStart)).toBe('One [GitLab token] two');
  });

  test('Send anyway sends this text once; the next token is held again', async () => {
    seed();
    const { user, mock } = await openTask('t3');
    await fill(user, composer(), TEXT);
    await user.click(button('Send anyway'));
    await waitFor(() => expect(composer().value).toBe(''));
    expect(mock.received.map((r) => [r.route, r.body.mode, r.body.text])).toEqual([['prompt', 'send', TEXT]]);
    expect(note()).toBeNull();
    await fill(user, composer(), TEXT);
    expect(note()).not.toBeNull();
    await trySending(user, /^Send now\. /);
    expect(mock.received).toHaveLength(1);
  });

  test('a message that did not go is held again', async () => {
    seed();
    const { user } = await openTask('t3');
    const prompt = vi.spyOn(api, 'prompt').mockRejectedValue(new TypeError('Failed to fetch'));
    await fill(user, composer(), TEXT);
    await user.click(button('Send anyway'));
    await waitFor(() => expect(composer().disabled).toBe(false));
    expect(composer().value).toBe(TEXT);
    await trySending(user, /^Send\. /);
    expect(prompt).toHaveBeenCalledOnce();
  });

  for (const way of ['steer', 'queue'] as const)
    test(`while a turn runs, Send anyway does what Enter would: ${way}`, async () => {
      seed((state) => (state.settings.send_default = way));
      const { user, mock } = await openTask('t1');
      await fill(user, composer(), TEXT);
      await trySending(user, /^(Send now|After this turn)\. /);
      expect(mock.received).toEqual([]);
      await user.click(button('Send anyway'));
      await waitFor(() => expect(mock.received.map((r) => [r.body.mode, r.body.text])).toEqual([[way, TEXT]]));
    });

  test('Send anyway waits with what else holds the message', async () => {
    seed();
    const { user } = await openTask('t3');
    vi.spyOn(api, 'upload').mockImplementation(() => ({ done: new Promise(() => {}), abort: () => {} }));
    await fill(user, composer(), TEXT);
    expect(button('Send anyway').disabled).toBe(false);
    await user.upload(
      composer().form!.querySelector<HTMLInputElement>('input[type="file"]')!,
      new File(['log\n'], 'build.log', { type: 'text/plain' }),
    );
    await waitFor(() => expect(button('Send anyway').disabled).toBe(true));
    expect(button('Take it out').disabled).toBe(false);
  });

  test('a side question is held too', async () => {
    seed();
    const { user } = await openTask('t3');
    const ask = vi.spyOn(api, 'askAside');
    await user.click(composer());
    await user.type(composer(), '/btw what is ');
    await user.paste(TOKEN);
    await screen.findByRole('button', { name: /^Ask aside\. / });
    await trySending(user, /^Ask aside\. /);
    expect(ask).not.toHaveBeenCalled();
    await user.click(button('Send anyway'));
    await waitFor(() => expect(ask).toHaveBeenCalledOnce());
    expect(ask.mock.calls[0][2]).toBe(`what is ${TOKEN}`);
  });

  test('an edited prompt is held too', async () => {
    seed((state) => {
      const task = state.tasks.find((t) => t.id === 't3')!;
      task.capabilities.rewind = true;
      const item = task.items.find((i) => i.id === 'i5')!;
      item.text = TEXT;
      vi.spyOn(api, 'itemBody').mockResolvedValue({ seq: 1, epoch: 'e', session_id: 't3', item });
    });
    vi.spyOn(api, 'rewindPreview').mockResolvedValue({
      user_item_id: 'i5',
      token: 'preview-1',
      turns: 1,
      files_available: false,
      files: { status: 'unavailable', files: 0, additions: 0, deletions: 0, entries: [] },
    });
    const resend = vi.spyOn(api, 'resend').mockRejectedValue(new TypeError('Failed to fetch'));
    const { user } = await openTask('t3');
    await user.click(
      within(document.querySelector<HTMLElement>('[data-history-anchor="i5"]')!).getByRole('button', {
        name: 'Edit message',
      }),
    );
    await waitFor(() => expect(composer().value).toBe(TEXT));
    await waitFor(() => expect(button('Send anyway').disabled).toBe(false));
    await trySending(user, /^Rewind and send\. /);
    expect(resend).not.toHaveBeenCalled();
    await user.click(button('Send anyway'));
    await waitFor(() => expect(resend).toHaveBeenCalledOnce());
    expect(resend.mock.calls[0][1].prompt.text).toBe(TEXT);
  });
});

test('the first message of a new thread is held too', async () => {
  seed();
  const create = vi.spyOn(api, 'createSession');
  const { user, mock } = renderApp('#new=p3');
  await screen.findByText('New thread in notes-site');
  await fill(user, composer(), TEXT);
  await trySending(user, /^Send\. /);
  expect(create).not.toHaveBeenCalled();
  await user.click(button('Send anyway'));
  await waitFor(() => expect(create).toHaveBeenCalledOnce());
  await waitFor(() =>
    expect(mock.received.filter((r) => r.route === 'prompt').map((r) => r.body.text)).toEqual([TEXT]),
  );
});

describe('an answer', () => {
  test('typed to a question is held, and the note calls it an answer', async () => {
    seed();
    const { user, mock } = await openTask('t16');
    await fill(user, composer(), TEXT);
    await readIt();
    expect(note()!.textContent).toMatch(/^GitLab token in your answer\./);
    await trySending(user, /^Answer\. /);
    expect(mock.received).toEqual([]);
    await user.click(button('Send anyway'));
    await waitFor(() => expect(mock.received.map((r) => r.body.answers)).toEqual([[[TEXT]]]));
  });

  test('on another tab of a form is held, and Take it out takes it out there', async () => {
    seed();
    const { user, mock } = await openTask('t2');
    await user.click(box().getByRole('checkbox', { name: 'GNOME Terminal' }));
    await user.click(box().getAllByRole('tab')[1]);
    await fill(user, composer(), TEXT);
    await user.click(box().getAllByRole('tab')[0]);
    expect(composer().value).toBe('');
    expect(note()).not.toBeNull();
    await trySending(user, /^Answer\. /);
    expect(mock.received).toEqual([]);
    await user.click(button('Take it out'));
    expect(note()).toBeNull();
    // The open tab has no text to change, and the focus still goes to its text box.
    expect(document.activeElement).toBe(composer());
    await user.click(button('Answer'));
    await waitFor(() => expect(mock.received).toHaveLength(1));
    expect(mock.received[0].body.answers).toEqual([['GNOME Terminal'], [TAKEN_OUT]]);
  });

  test('to a plan is held', async () => {
    seed((state) => {
      const task = state.tasks.find((t) => t.id === 't16')!;
      const plan: PlanReview = { request_id: 'plan', content: '# Plan', revision: 1, actions: ['interactive'] };
      task.capabilities.plan = true;
      task.interactions = [
        {
          id: 'plan',
          kind: 'plan_review',
          title: 'Plan ready',
          state: 'pending',
          time: task.interactions[0].time,
          plan,
        },
      ];
    });
    const { user, mock } = await openTask('t16');
    await fill(user, composer(), TEXT);
    await readIt();
    await trySending(user, /^Send plan feedback\. /);
    expect(mock.received).toEqual([]);
    await user.click(button('Send anyway'));
    await waitFor(() => expect(mock.received.map((r) => r.body.plan)).toEqual([{ feedback: TEXT }]));
  });

  test('in the hidden field for a secret gives no note', async () => {
    seed();
    history.replaceState(null, '', '/?secret=token#task=t-secret');
    const { user, mock } = renderApp();
    const send = await screen.findByRole('button', { name: 'Run with secret' });
    await user.type(within(send.closest('form')!).getByLabelText('NPM_TOKEN'), NPM);
    expect(within(send.closest('form')!).queryByText(/in your answer/)).toBeNull();
    await user.click(send);
    await waitFor(() => expect(mock.received.map((r) => r.body.answers)).toEqual([[[NPM]]]));
    history.replaceState(null, '', '/');
  });
});

describe('a message that waits', () => {
  test('is held while its new words have a token', async () => {
    seed();
    const save = vi.spyOn(api, 'editQueued');
    const { user } = await openTask('t1');
    await user.click(await screen.findByRole('button', { name: /waiting$/, expanded: false }));
    await user.click(await screen.findByRole('button', { name: /^Edit waiting message/ }));
    const list = within(await screen.findByRole('dialog', { name: 'Queued messages' }));
    const field = list.getByRole<HTMLTextAreaElement>('textbox', { name: 'Edit waiting message' });
    const before = field.value;
    await user.type(field, ' ');
    await user.paste(TOKEN);
    expect(list.getByRole('alert').textContent).toBe(
      'GitLab token in your message. The agent and the model can read it, and it stays in the history.',
    );
    expect(list.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true);
    // A browser that refuses the edit keeps the caret too.
    const refuse = vi.fn(() => false);
    Object.assign(document, { execCommand: refuse });
    onTestFinished(() => void Reflect.deleteProperty(document, 'execCommand'));
    act(() => field.setSelectionRange(4, 4));
    await user.click(list.getByRole('button', { name: 'Take it out' }));
    expect(refuse).toHaveBeenCalledOnce();
    expect(field.value).toBe(`${before} [GitLab token]`);
    expect(document.activeElement).toBe(field);
    expect([field.selectionStart, field.selectionEnd]).toEqual([4, 4]);
    act(() => field.setSelectionRange(field.value.length, field.value.length));
    expect(list.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(false);
    await user.type(field, ' ');
    await user.paste(TOKEN);
    expect(save).not.toHaveBeenCalled();
    await user.click(list.getByRole('button', { name: 'Save anyway' }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0][2]).toBe(`${before} [GitLab token] ${TOKEN}`);
  });

  test('is not made of a kept draft that has a token: the draft waits for the answer', async () => {
    seed();
    localStorage.setItem('uam.draft.t17', JSON.stringify({ text: TEXT, files: [], attachments: [] }));
    const { user, mock } = await openTask('t17');
    const queue = button(/^Queue it/);
    expect(queue.getAttribute('aria-label')).toBe('Queue it. GitLab token in the draft. Send it after your answer');
    await user.click(queue);
    expect(mock.received).toEqual([]);
    await user.click(box().getByRole('radio', { name: 'yarn' }));
    await user.click(button(/^Answer/));
    await waitFor(() => expect(composer().value).toBe(TEXT));
    expect(note()!.textContent).toMatch(/^GitLab token in your message\./);
    expect(mock.received.map((r) => r.route)).toEqual(['answer']);
  });
});

test('the switch is found in Settings, off, and saves', async () => {
  const { user } = renderApp('#settings');
  await user.type(await screen.findByRole('searchbox', { name: 'Find a setting' }), 'leak');
  await user.click(await screen.findByRole('button', { name: /Warn before you send a token/ }));
  const toggle = await screen.findByRole('switch', { name: 'Warn before you send a token' });
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  const save = vi.spyOn(api, 'updateWebSettings');
  await user.click(toggle);
  await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
  expect(save).toHaveBeenCalledWith({ token_warning: true });
});
