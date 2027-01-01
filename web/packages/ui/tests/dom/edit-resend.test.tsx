import { act, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import {
  api,
  ApiError,
  type Interaction,
  type ResendResult,
  type RewindPreview,
  type SnapshotData,
} from '../../src/api';
import * as data from '../../src/mock/data';
import { composer, openTask, readIt, renderApp, setBudget, checked } from './render';

function fixture() {
  const state = data.seed();
  const source = state.tasks.find((t) => t.id === 't3')!;
  source.capabilities.rewind = true;
  vi.spyOn(data, 'seed').mockReturnValue(state);
  const preview: RewindPreview = {
    user_item_id: 'i5',
    token: 'token-1',
    turns: 1,
    files_available: true,
    files: {
      status: 'available',
      files: 1,
      additions: 2,
      deletions: 0,
      entries: [{ path: `${source.workdir}/cmd/doctor.go`, kind: 'modified', additions: 2 }],
    },
  };
  vi.spyOn(api, 'itemBody').mockImplementation(async (_id, itemId) => ({
    seq: 1,
    epoch: 'e',
    session_id: 't3',
    item: source.items.find((i) => i.id === itemId)!,
  }));
  const read = vi.spyOn(api, 'rewindPreview').mockResolvedValue(preview);
  return { source, preview, read };
}

const sent: ResendResult = {
  rewind: {
    request_id: 'r',
    user_item_id: 'i5',
    mode: 'conversation-and-files',
    state: 'applied',
    result: { outcome: 'success', events_removed: 4, restored_files: [], skipped_files: [] },
  },
  submission: { request_id: 'p', status: 'accepted', time: new Date().toISOString() } as ResendResult['submission'],
};

/** Edit on the second turn's message (the prompt with attachments). */
const editButton = () =>
  within(document.querySelector<HTMLElement>('[data-history-anchor="i5"]')!).getByRole('button', {
    name: 'Edit message',
  });

const editForm = async () => within(await screen.findByRole('form', { name: /^Edit: your message from / }));
/** What the form says of the one file. */
const fileRow = (form: Awaited<ReturnType<typeof editForm>>) => form.getByRole('list', { name: '1 file' }).textContent;
const send = () => screen.getByRole('button', { name: /^Rewind 1 message.* then send$/ });

/** Opens Edit and resend on that message. */
async function startEdit() {
  const opened = await openTask('t3');
  await opened.user.type(composer(), 'My other draft');
  await opened.user.click(editButton());
  const form = await editForm();
  await waitFor(() => expect(composer().value).toContain('Does it handle `TERM=dumb`?'));
  // Conversation only until the owner chooses files; the files that choice would restore are named first.
  await form.findByRole('button', { name: 'Rewind 1 message, then send' });
  expect(fileRow(form)).toBe('doctor.gocmd/stays as it is');
  return { ...opened, form };
}

describe('edit and resend', () => {
  test('an upload still running when Edit opens comes back finished when editing stops', async () => {
    fixture();
    onTestFinished(() => vi.restoreAllMocks());
    let finish!: (a: { id: string; name: string; mime: string; size: number }) => void;
    vi.spyOn(api, 'upload').mockImplementation(() => ({
      done: new Promise((resolve) => (finish = resolve)),
      abort: () => {},
    }));
    const { user } = await openTask('t3');
    const input = document.querySelector<HTMLInputElement>('form input[type="file"]')!;
    await user.upload(input, new File(['hello from a log\n'], 'build.log', { type: 'text/plain' }));
    await screen.findByRole('button', { name: 'Send. Wait for the upload to finish' });
    await user.click(editButton());
    const form = await editForm();
    // The upload ends while its chip is parked.
    act(() => finish({ id: 'att-txt-9', name: 'build.log', mime: 'text/plain', size: 17 }));
    await user.click(form.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('form', { name: /^Edit: / })).toBeNull());
    expect(screen.getByRole('button', { name: 'Remove build.log' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Send' }).getAttribute('aria-disabled')).toBeNull();
  });

  test('opening parks the draft, prefills the whole prompt and stored attachments; stopping changes nothing', async () => {
    fixture();
    const resend = vi.spyOn(api, 'resend');
    const rewind = vi.spyOn(api, 'rewind');
    const { user, mock, form } = await startEdit();
    expect(within(composer().closest('form')!).getAllByText(/dumb-terminal\.png/).length).toBeGreaterThan(0);
    expect(form.getByText(/1 attachment of the original prompt has no stored copy/)).toBeTruthy();
    await user.click(form.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(composer().value).toBe('My other draft'));
    expect(screen.queryByRole('form', { name: /^Edit: / })).toBeNull();
    // Escape in the box stops editing too.
    await user.click(editButton());
    await waitFor(() => expect(composer().value).toContain('Does it handle'));
    composer().focus();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(composer().value).toBe('My other draft'));
    expect(resend).not.toHaveBeenCalled();
    expect(rewind).not.toHaveBeenCalled();
    expect(mock.received.filter((r) => r.route === 'prompt')).toHaveLength(0);
  });

  test('Set budget while editing saves the budget only: nothing is resent or rewound and the edit stays open', async () => {
    fixture();
    const settings = vi.spyOn(api, 'settings');
    const resend = vi.spyOn(api, 'resend');
    const rewind = vi.spyOn(api, 'rewind');
    const { user, mock } = await startEdit();
    // The row of buttons is the form's: what else the owner can need is in one menu.
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Context and usage' }));
    await screen.findByRole('region', { name: 'Budget' });
    await setBudget(user, '40', within(screen.getByRole('region', { name: 'Context and usage' })));
    await waitFor(() => expect(settings).toHaveBeenCalledWith('t3', { budget: { credits: 40, quota_percent: 0 } }));
    expect(resend).not.toHaveBeenCalled();
    expect(rewind).not.toHaveBeenCalled();
    expect(mock.received.filter((r) => r.route === 'prompt')).toHaveLength(0);
    // Escape closes the page only; the edit is still open.
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Context and usage' })).toBeNull());
    expect(screen.getByRole('form', { name: /^Edit: / })).toBeTruthy();
    expect(composer().value).toContain('Does it handle `TERM=dumb`?');
  });

  test('the text belongs to the form, so the first press on its button sends it', async () => {
    fixture();
    const resend = vi.spyOn(api, 'resend').mockResolvedValue(sent);
    const { user } = await startEdit();
    await readIt();
    await user.click(send());
    await waitFor(() => expect(resend).toHaveBeenCalledTimes(1));
  });

  test('a message of attachments alone keeps Edit and its time, with nothing to copy', async () => {
    const { source } = fixture();
    // The fixture's state stays the mock's seed until restored: the next test starts from a fresh one.
    onTestFinished(() => vi.restoreAllMocks());
    source.items.find((i) => i.id === 'i5')!.text = '';
    await openTask('t3');
    const row = within(document.querySelector<HTMLElement>('[data-history-anchor="i5"]')!);
    expect(row.getByRole('button', { name: 'Edit message' })).toBeTruthy();
    expect(row.getByRole('time')).toBeTruthy();
    expect(row.queryByRole('button', { name: 'Copy message' })).toBeNull();
  });

  test('an edit opened again on the same message starts on Conversation only', async () => {
    fixture();
    const { user, form } = await startEdit();
    await user.click(form.getByRole('radio', { name: 'Conversation and files' }));
    await form.findByRole('button', { name: 'Rewind 1 message and 1 file, then send' });
    await user.click(form.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('form', { name: /^Edit: / })).toBeNull());
    await user.click(editButton());
    const again = await editForm();
    await again.findByRole('button', { name: 'Rewind 1 message, then send' });
    expect(checked(again.getByRole('radio', { name: 'Conversation only' }))).toBe('true');
  });

  test('an edit moved straight to another message and back starts on Conversation only', async () => {
    fixture();
    const { user, form } = await startEdit();
    await user.click(form.getByRole('radio', { name: 'Conversation and files' }));
    await form.findByRole('button', { name: 'Rewind 1 message and 1 file, then send' });
    await user.click(
      within(document.querySelector<HTMLElement>('[data-history-anchor="i1"]')!).getByRole('button', {
        name: 'Edit message',
      }),
    );
    await waitFor(() => expect(composer().value).not.toContain('TERM=dumb'));
    await user.click(editButton());
    const again = await editForm();
    await again.findByRole('button', { name: 'Rewind 1 message, then send' });
    expect(checked(again.getByRole('radio', { name: 'Conversation only' }))).toBe('true');
  });

  test('send rewinds and sends the edit once, then the other draft comes back', async () => {
    fixture();
    const resend = vi.spyOn(api, 'resend').mockResolvedValue(sent);
    const { user, form } = await startEdit();
    await user.clear(composer());
    await user.type(composer(), 'Edited: handle TERM=dumb too');
    // Files go back only when chosen.
    await user.click(form.getByRole('radio', { name: 'Conversation and files' }));
    await form.findByRole('button', { name: 'Rewind 1 message and 1 file, then send' });
    expect(fileRow(form)).toMatch(/^doctor\.gocmd\/goes back2 removed/);
    await user.click(send());
    await waitFor(() => expect(composer().value).toBe('My other draft'));
    expect(resend).toHaveBeenCalledTimes(1);
    const [id, body] = resend.mock.calls[0];
    expect(id).toBe('t3');
    expect(body.rewind).toMatchObject({ user_item_id: 'i5', mode: 'conversation-and-files', token: 'token-1' });
    expect(body.prompt.text).toBe('Edited: handle TERM=dumb too');
    expect(body.prompt.attachments).toEqual(['att-png-seed1', 'att-txt-seed1']);
    expect(body.prompt.request_id).not.toBe(body.rewind.request_id);
    expect(screen.queryByRole('form', { name: /^Edit: / })).toBeNull();
  });

  test.each([
    [
      'uncertain',
      { ...sent, submission: undefined, rewind: { ...sent.rewind, state: 'uncertain', result: undefined } },
      /result was lost.*not sent/,
    ],
    [
      'partial',
      {
        ...sent,
        submission: undefined,
        rewind: {
          ...sent.rewind,
          result: { outcome: 'truncation-failed', restored_files: ['/w/a'], skipped_files: [] },
        },
      },
      /conversation was not rewound\. Your edited prompt was not sent\./,
    ],
    [
      'send rejected',
      { ...sent, submission: undefined, send_error: 'attachment is missing' },
      /not sent: attachment is missing/,
    ],
  ] as [string, ResendResult, RegExp][])(
    '%s keeps the edited draft and never resends by itself',
    async (_name, result, message) => {
      fixture();
      const resend = vi.spyOn(api, 'resend').mockResolvedValue(result);
      const { user, form } = await startEdit();
      await user.type(composer(), ' edited');
      await user.click(send());
      await form.findByText(message);
      expect(composer().value).toContain(' edited');
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(resend).toHaveBeenCalledTimes(1);
    },
  );

  test('after a rewind whose send was refused, a fixed edit reuses that rewind and sends as a new prompt', async () => {
    fixture();
    const resend = vi
      .spyOn(api, 'resend')
      .mockResolvedValueOnce({ ...sent, submission: undefined, send_error: 'attachment is missing' })
      .mockResolvedValueOnce(sent);
    const { user, form } = await startEdit();
    await user.click(send());
    await form.findByText(/not sent: attachment is missing/);
    await user.type(composer(), ' fixed');
    await user.click(send());
    await waitFor(() => expect(composer().value).toBe('My other draft'));
    const [first, second] = resend.mock.calls.map((c) => c[1]);
    expect(second.rewind.request_id).toBe(first.rewind.request_id);
    expect(second.prompt.request_id).not.toBe(first.prompt.request_id);
    expect(second.prompt.text).toContain(' fixed');
  });

  test('a fixed edit after an uncertain send keeps neither request', async () => {
    fixture();
    const resend = vi
      .spyOn(api, 'resend')
      .mockResolvedValueOnce({
        ...sent,
        submission: {
          request_id: 'p',
          status: 'uncertain',
          time: new Date().toISOString(),
        } as ResendResult['submission'],
      })
      .mockResolvedValueOnce(sent);
    const { user, form } = await startEdit();
    await user.click(send());
    await form.findByText(/was rewound, but your edited prompt was not accepted/);
    await user.type(composer(), ' fixed');
    await user.click(send());
    await waitFor(() => expect(resend).toHaveBeenCalledTimes(2));
    const [first, second] = resend.mock.calls.map((c) => c[1]);
    expect(second.rewind.request_id).not.toBe(first.rewind.request_id);
  });

  test('a stale preview is read again and the edit waits for a new send', async () => {
    const { read } = fixture();
    const resend = vi
      .spyOn(api, 'resend')
      .mockRejectedValueOnce(new ApiError(409, 'changed', { code: 'rewind_stale' }))
      .mockResolvedValueOnce(sent);
    const { user } = await startEdit();
    const reads = read.mock.calls.length;
    await user.click(send());
    await screen.findByText(/changed\. Check what goes away, then press again/);
    await waitFor(() => expect(read.mock.calls.length).toBeGreaterThan(reads));
    expect(resend).toHaveBeenCalledTimes(1);
    expect(composer().value).toContain('Does it handle');
    await waitFor(() => expect(send().getAttribute('aria-disabled')).toBeNull());
    await user.click(send());
    await waitFor(() => expect(composer().value).toBe('My other draft'));
    expect(resend.mock.calls[1][1].rewind.request_id).not.toBe(resend.mock.calls[0][1].rewind.request_id);
  });

  test('a plan review arriving mid-edit takes the place of the edit; the two never show together', async () => {
    fixture();
    const opened = renderApp('#task=t3');
    const Source = window.EventSource;
    let stream: EventSource | undefined;
    let snapshot: SnapshotData | undefined;
    window.EventSource = class extends Source {
      constructor(url: string | URL, options?: EventSourceInit) {
        super(url, options);
        if (String(url).startsWith('/api/events?'))
          this.addEventListener('snapshot', (event) => {
            stream = event.target as EventSource;
            snapshot = JSON.parse((event as MessageEvent).data) as SnapshotData;
          });
      }
    };
    try {
      await waitFor(() => expect(snapshot?.session?.id).toBe('t3'));
      await waitFor(() => expect(composer()?.disabled).toBe(false));
      await opened.user.click(editButton());
      await editForm();
      const original = snapshot!;
      const plan: Interaction = {
        id: 'plan-review',
        kind: 'plan_review',
        title: 'Plan ready',
        state: 'pending',
        time: new Date().toISOString(),
        plan: {
          request_id: 'plan-review',
          summary: 'Keep data',
          revision: 1,
          content: '# Plan',
          actions: ['interactive'],
          recommended: 'interactive',
        },
      };
      act(() =>
        stream!.dispatchEvent(
          new MessageEvent('snapshot', {
            data: JSON.stringify({
              ...original,
              seq: 1_000_000,
              sessions: original.sessions.map((session) =>
                session.id === 't3' ? { ...session, state: 'awaiting_answer', pending: 1 } : session,
              ),
              session: {
                ...original.session!,
                state: 'awaiting_answer',
                pending: 1,
                capabilities: { ...original.session!.capabilities, plan: true },
                interactions: [plan],
              },
            }),
          }),
        ),
      );
      const form = within(composer().form!);
      // The owner writes in the edit: the plan waits until they go to it.
      await opened.user.click(await form.findByRole('button', { name: 'Answer it' }));
      await form.findByText('Plan ready');
      expect(screen.queryByRole('form', { name: /^Edit: / })).toBeNull();
      expect(screen.queryByRole('button', { name: /then send$/ })).toBeNull();
      expect(composer().value).toBe('');
    } finally {
      window.EventSource = Source;
    }
  });
});
