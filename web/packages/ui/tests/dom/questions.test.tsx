// The agent's questions on the message field: the options are chosen there, the field holds the typed answer, Decline and
// Answer stand in its foot, and the answer is exactly one of the chosen options or the typed text, with nothing sent
// beside it.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import * as data from '../../src/mock/data';
import { COMPOSER_FORM } from '../../src/components/composer/shared';
import { ARRIVAL_GUARD_MS } from '../../src/lib/arrivalGuard';
import { PHONE } from '../../src/lib/phone';
import { checked, composer, log, off, openTask, readIt, renderApp, said } from './render';

/** The composer's surface, where the question sits (the transcript's question block repeats the text once answered). */
const box = () => within(document.getElementById(COMPOSER_FORM)!);
// Within the composer: the sidebar's Needs you row has its own Answer.
const answerButton = () => box().getByRole('button', { name: /^Answer|^Submitting/ });
const declineButton = () => box().getByRole('button', { name: 'Decline' });
/** The composer holds a question: its options are there. */
const asked = () => {
  const form = document.getElementById(COMPOSER_FORM);
  return !!form?.querySelector('[type="radio"], [type="checkbox"]');
};
const textFile = () => new File(['hello from a log\n'], 'build.log', { type: 'text/plain' });

/** Opens another Task by its hash, as the sidebar does; the composer remounts for it. */
async function switchTo(id: string, title?: string) {
  history.pushState(null, '', `/#task=${id}`);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  if (title) await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(title));
  else await waitFor(() => expect(asked()).toBe(true));
}

/** The Thread with a request of several questions: it has no use for the message field. */
async function openSeveral() {
  const rendered = renderApp('#task=t2');
  await waitFor(() => expect(asked()).toBe(true));
  return rendered;
}

describe('answering from the composer', () => {
  test('the question sits on the composer: an option is chosen there, another replaces it, choosing it again keeps it, and Answer sends it', async () => {
    const { user, mock } = await openTask('t16');
    expect(screen.queryByRole('group', { name: 'How should the retry be bounded?' })).toBeNull();
    // The header and the Thread row say Needs answer; the card does not repeat it (V2-07).
    expect(box().queryByText('Needs answer')).toBeNull();
    // The head has the question; where that is too narrow for it, the body has it too.
    expect(box().getAllByText('Pick a bound for the retry, or describe one').length).toBeGreaterThan(0);
    // Nothing arrives staged: Answer waits for a pick or typed text; the text field is the other way to answer.
    expect(composer().placeholder).toBe('Or type your own answer…');
    expect(answerButton().getAttribute('aria-disabled')).toBe('true');
    // Answer and Decline read in words, not as a send mark.
    expect(answerButton().textContent).toContain('Answer');
    expect(declineButton().textContent).toBe('Decline');
    const once = box().getByRole('radio', { name: 'Retry once' });
    const thrice = box().getByRole('radio', { name: 'Retry up to 3 times' });
    expect(checked(once)).toBe('false');
    await user.click(once);
    expect(composer().placeholder).toBe('Or type your own answer…');
    expect(answerButton().getAttribute('aria-disabled')).toBeNull();
    await user.click(thrice);
    expect(checked(once)).toBe('false');
    expect(checked(thrice)).toBe('true');
    await user.click(once);
    expect(checked(once)).toBe('true');
    expect(checked(thrice)).toBe('false');
    await user.click(thrice);
    expect(checked(thrice)).toBe('true');
    // A second click on the chosen option sends nothing; a double click confirms it, as Answer does (owner, 2026-12-17).
    expect(box().queryByText('Click again to answer')).toBeNull();
    await user.click(thrice);
    expect(checked(thrice)).toBe('true');
    expect(mock.received).toEqual([]);
    await user.dblClick(once);
    await waitFor(() => expect(box().queryByRole('radio')).toBeNull());
    expect(mock.received.map((r) => r.route)).toEqual(['answer']);
    expect(mock.received[0].body.answers).toEqual([['Retry once']]);
  });

  test('an answer that could not reach the server stops saying so once the question is answered elsewhere', async () => {
    const { user } = await openTask('t16');
    await user.click(box().getByRole('radio', { name: 'Retry once' }));
    const real = window.fetch;
    let sent: [RequestInfo | URL, RequestInit | undefined] | null = null;
    window.fetch = async (input, init) => {
      if (String(input).includes('/interactions/') && init?.method === 'POST') {
        sent = [input, init];
        throw new TypeError('Failed to fetch');
      }
      return real(input, init);
    };
    onTestFinished(() => {
      window.fetch = real;
    });
    await user.click(answerButton());
    expect((await box().findByRole('alert')).textContent).toContain('Could not reach the server');
    // Another tab answers it; this one hears the question resolve over its stream.
    window.fetch = real;
    await real(...sent!);
    await waitFor(() => expect(asked()).toBe(false));
    expect(box().queryByText(/Could not reach the server/)).toBeNull();
  });

  test('a double click on Answer sends one answer', async () => {
    const { user, mock } = await openTask('t16');
    await user.click(box().getByRole('radio', { name: 'Retry once' }));
    await user.dblClick(answerButton());
    await waitFor(() => expect(box().queryByRole('radio')).toBeNull());
    expect(mock.received.map((r) => r.route)).toEqual(['answer']);
  });

  test('Enter in the chosen option answers with it, as a native radio submits its form; Space does not', async () => {
    const { user, mock } = await openTask('t16');
    box().getByRole('radio', { name: 'Retry once' }).focus();
    await readIt();
    await user.keyboard(' ');
    expect(mock.received).toEqual([]);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(box().queryByRole('radio')).toBeNull());
    expect(mock.received[0].body.answers).toEqual([['Retry once']]);
  });

  test('a question that takes several says so, and its checkboxes toggle without sending', async () => {
    const { user, mock } = await openTask('t19');
    expect(box().getByText('0 of 12 picked')).toBeTruthy();
    expect(box().queryByText('Click again to answer')).toBeNull();
    const arm = box().getByRole('checkbox', { name: 'linux/arm64' });
    await user.click(arm);
    expect(box().getByText('1 of 12 picked')).toBeTruthy();
    await user.click(arm);
    expect(checked(arm)).toBe('false');
    expect(mock.received).toEqual([]);
  });

  test('the foot reads More actions, Stop, Decline, Answer: what answers is away from Stop', async () => {
    await openTask('t16');
    const order = box()
      .getAllByRole('button')
      .map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim() ?? '')
      .filter((name) => ['More actions', 'Stop turn', 'Decline', 'Answer'].includes(name));
    expect(order).toEqual(['More actions', 'Stop turn', 'Decline', 'Answer']);
    // The model and the settings wait for the answer: the row holds what answers.
    expect(document.getElementById('composer-model')).toBeNull();
    expect(declineButton().textContent).toBe('Decline');
    expect(answerButton().textContent).toContain('Answer');
  });

  test('in Allow all the settings chip stays on the answer row, in the attention colour; in Safe it waits', async () => {
    const state = data.seed();
    state.tasks.find((t) => t.id === 't16')!.mode = 'yolo';
    const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
    onTestFinished(() => seed.mockRestore());
    await openTask('t16');
    const chip = await screen.findByRole('button', { name: /^Permissions: (.+ · )?Allow all$/ });
    expect(within(chip).getByText('Allow all').className).toContain('text-attention');
    expect(document.getElementById('composer-model')).toBeNull();
  });

  test('on a phone Decline is a word and Stop stays at the other end of the foot', async () => {
    const original = window.matchMedia.bind(window);
    const media = vi
      .spyOn(window, 'matchMedia')
      .mockImplementation((query) =>
        query === PHONE
          ? ({ matches: true, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList)
          : original(query),
      );
    onTestFinished(() => media.mockRestore());
    await openTask('t16');
    expect(declineButton().textContent).toBe('Decline');
    expect(box().getByRole('button', { name: 'Stop turn' })).toBeTruthy();
  });

  test('typed text answers a free-text question on Enter; nothing is steered', async () => {
    const { user, mock } = await openTask('t18');
    expect(composer().placeholder).toBe('Type your answer…');
    await user.type(composer(), 'Copilot web goes stable');
    await readIt();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(box().queryByText('Name the headline change for v0.12 in a sentence')).toBeNull());
    expect(mock.received.map((r) => r.route)).toEqual(['answer']);
    expect(mock.received[0].body.answers).toEqual([['Copilot web goes stable']]);
    await waitFor(() => expect(composer().value).toBe(''));
    expect(await log().findByText('Copilot web goes stable')).toBeTruthy();
    expect(asked()).toBe(false);
  });

  test('a question with options takes a typed answer, which clears the staged option, and sends it as the answer', async () => {
    const { user, mock } = await openTask('t16');
    await user.type(composer(), 'Retry twice, then fail loudly');
    expect(
      box()
        .getAllByRole('radio')
        .some((r) => checked(r) === 'true'),
    ).toBe(false);
    expect(answerButton().getAttribute('aria-disabled')).toBeNull();
    await readIt();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(box().queryByText('Pick a bound for the retry, or describe one')).toBeNull());
    expect(mock.received.map((r) => r.route)).toEqual(['answer']);
    expect(mock.received[0].body.answers).toEqual([['Retry twice, then fail loudly']]);
  });

  test('typing clears a chosen option and the typed text is the answer', async () => {
    const { user, mock } = await openTask('t16');
    const thrice = box().getByRole('radio', { name: 'Retry up to 3 times' });
    await user.click(thrice);
    expect(checked(thrice)).toBe('true');
    await user.type(composer(), 'Only on CI');
    expect(checked(thrice)).toBe('false');
    await readIt();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(box().queryByRole('radio')).toBeNull());
    expect(mock.received.map((r) => r.route)).toEqual(['answer']);
    expect(mock.received[0].body.answers).toEqual([['Only on CI']]);
  });

  test('choosing an option after typing keeps the text and sends only the option', async () => {
    const { user, mock } = await openTask('t16');
    await user.type(composer(), 'Only on CI');
    await user.click(box().getByRole('radio', { name: 'Retry up to 3 times' }));
    expect(composer().value).toBe('Only on CI');
    expect(box().getByText('Your text stays here. The choice above is sent, not the text.')).toBeTruthy();
    await user.click(answerButton());
    await waitFor(() => expect(box().queryByRole('radio')).toBeNull());
    expect(mock.received.map((r) => r.route)).toEqual(['answer']);
    expect(mock.received[0].body.answers).toEqual([['Retry up to 3 times']]);
  });

  test('typing clears every chosen option of a question that takes several', async () => {
    const { user, mock } = await openTask('t19');
    await user.click(box().getByRole('checkbox', { name: 'linux/arm64' }));
    await user.click(box().getByRole('checkbox', { name: 'darwin/arm64' }));
    await user.type(composer(), 'linux only');
    expect(
      box()
        .getAllByRole('checkbox')
        .some((c) => checked(c) === 'true'),
    ).toBe(false);
    await user.click(answerButton());
    await waitFor(() => expect(box().queryByRole('checkbox')).toBeNull());
    expect(mock.received[0].body.answers).toEqual([['linux only']]);
  });

  test('files cannot go with an answer: Attach is off and a file is refused, with the reason', async () => {
    const { user, mock } = await openTask('t16');
    expect(off(box().getByRole('button', { name: 'Attach files' }))).toBe(true);
    await user.upload(document.querySelector<HTMLInputElement>('form input[type="file"]')!, textFile());
    expect(await box().findByText('Answer the question first.')).toBeTruthy();
    expect(box().queryByRole('button', { name: 'Remove build.log' })).toBeNull();
    expect(mock.received).toEqual([]);
  });

  test('a question that takes images is answered with an attached image alone; other files stay out', async () => {
    const state = data.seed();
    const q = state.tasks.find((t) => t.id === 't16')!.interactions[0].questions![0];
    q.choices = undefined;
    q.images = { mime_types: ['image/png'], max_bytes: 3 << 20, max_count: 50 };
    const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
    onTestFinished(() => seed.mockRestore());
    const draftImage = { id: 'private-upload', name: 'draft.png', kind: 'image', size: 42 };
    localStorage.setItem('uam.draft.t16', JSON.stringify({ text: 'later', files: [], attachments: [draftImage] }));
    const { user, mock } = await openTask('t16');
    expect(box().queryByRole('button', { name: 'Remove draft.png' })).toBeNull();
    expect(off(box().getByRole('button', { name: 'Attach files' }))).toBe(false);
    const input = document.querySelector<HTMLInputElement>('form input[type="file"]')!;
    expect(input.accept).toBe('image/png');
    fireEvent.paste(composer(), { clipboardData: { files: [textFile()], getData: () => '' } });
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'An answer takes images only.');
    expect(box().queryByRole('button', { name: 'Remove build.log' })).toBeNull();
    await user.upload(input, new File([new Uint8Array([137, 80, 78, 71])], 'error.png', { type: 'image/png' }));
    await waitFor(() => expect(answerButton().getAttribute('aria-disabled')).toBeNull());
    // Let the stream settle the question while the HTTP response is still in flight.
    const real = window.fetch;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    window.fetch = async (input, init) => {
      const response = await real(input, init);
      if (String(input).includes('/interactions/') && init?.method === 'POST') await held;
      return response;
    };
    await user.click(answerButton());
    await waitFor(() => expect(asked()).toBe(false));
    expect(composer().disabled).toBe(true);
    release();
    await waitFor(() => expect(composer().disabled).toBe(false));
    expect(box().queryByRole('button', { name: 'Remove error.png' })).toBeNull();
    expect(mock.received.map((r) => r.route)).toEqual(['answer']);
    expect(mock.received[0].body.answers).toEqual([[]]);
    expect(mock.received[0].body.attachments).toHaveLength(1);
    expect(mock.received[0].body.attachments).not.toContain(draftImage.id);
    expect(box().getByRole('button', { name: 'Remove draft.png' })).toBeTruthy();
    expect(composer().value).toBe('later');
  });

  test('several options may be chosen where the question allows it', async () => {
    const { user, mock } = await openTask('t19');
    await user.click(box().getByRole('checkbox', { name: 'linux/arm64' }));
    await user.click(box().getByRole('checkbox', { name: 'darwin/arm64' }));
    await user.click(box().getByRole('checkbox', { name: 'linux/amd64' }));
    await user.click(box().getByRole('checkbox', { name: 'darwin/arm64' }));
    await user.click(answerButton());
    await waitFor(() => expect(box().queryByRole('checkbox')).toBeNull());
    expect(mock.received.map((r) => r.route)).toEqual(['answer']);
    expect(mock.received[0].body.answers).toEqual([['linux/amd64', 'linux/arm64']]);
  });

  test('Decline in the action row ends answer mode', async () => {
    const { user, mock } = await openTask('t17');
    await user.click(declineButton());
    await waitFor(() => expect(box().queryByRole('radio')).toBeNull());
    expect(mock.received.map((r) => r.route)).toEqual(['answer']);
    expect(mock.received[0].body.reject).toBe(true);
    await waitFor(() => expect(box().queryByRole('button', { name: 'Decline' })).toBeNull());
    expect(composer().placeholder).toBe('Guide this turn…');
  });

  test('the task draft is kept while answering and comes back once the question is answered', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'], shouldAdvanceTime: true });
    onTestFinished(() => vi.useRealTimers());
    localStorage.setItem('uam.draft.t16', JSON.stringify({ text: 'half a thought', files: [], attachments: [] }));
    const { user } = await openTask('t16');
    expect(composer().value).toBe('');
    await user.type(composer(), 'Once is enough');
    // Typing pauses longer than both the draft delay and the arrival guard (the question arrived over a saved draft).
    await vi.advanceTimersByTimeAsync(ARRIVAL_GUARD_MS + 50);
    expect(localStorage.getItem('uam.draft.t16')).toContain('half a thought');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(box().queryByText('Pick a bound for the retry, or describe one')).toBeNull());
    await waitFor(() => expect(composer().value).toBe('half a thought'));
    expect(asked()).toBe(false);
  });

  test('answered elsewhere: the composer says so and keeps the typed answer', async () => {
    const { user, mock } = await openTask('t16');
    await user.type(composer(), 'see the CI log');
    const real = window.fetch;
    window.fetch = async (input, init) => {
      if (String(input).includes('/interactions/') && init?.method === 'POST')
        return new Response(JSON.stringify({ error: 'already resolved' }), {
          status: 409,
          headers: { 'Content-Type': 'application/json' },
        });
      return real(input, init);
    };
    await user.click(answerButton());
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'This request was already answered elsewhere.',
    );
    expect(mock.received).toEqual([]);
    expect(composer().value).toBe('see the CI log');
  });

  test('a request with several questions shows all of them, each with its own answer', async () => {
    const { user, mock } = await openSeveral();
    expect(screen.queryByRole('group', { name: 'Which terminals should the explanation cover?' })).toBeNull();
    expect(box().queryByRole('tab')).toBeNull();
    // Each question names its own options and its own field.
    const first = box().getByRole('group', { name: /^Pick the terminals to cover/ });
    const say = box().getByRole('textbox', { name: /^Anything specific the doctor line should say/ });
    // The message field has no part in it.
    expect(composer()).toBeNull();
    expect(box().getByText('0 of 2 answered')).toBeTruthy();
    await user.click(within(first).getByRole('checkbox', { name: 'GNOME Terminal' }));
    await user.click(within(first).getByRole('checkbox', { name: 'tmux inside either' }));
    expect(box().getByText('1 of 2 answered')).toBeTruthy();
    await user.type(say, 'Say which glyph set won');
    expect(box().getByText('2 of 2 answered')).toBeTruthy();
    expect(checked(within(first).getByRole('checkbox', { name: 'GNOME Terminal' }))).toBe('true');
    expect(mock.received).toEqual([]);
    await user.click(answerButton());
    await waitFor(() => expect(asked()).toBe(false));
    const sent = mock.received;
    expect(sent.map((r) => r.route)).toEqual(['answer']);
    expect(sent[0].body.answers).toEqual([['GNOME Terminal', 'tmux inside either'], ['Say which glyph set won']]);
  });
});

// An option whose label ends with "(Recommended)" is staged when its question arrives, once; the owner still sends.
describe('the question card', () => {
  test('says why the agent asks, who asks, what each option changes, which it recommends and which destroys something; the recommended one is staged', async () => {
    const state = data.seed();
    const task = state.tasks.find((t) => t.id === 't16')!;
    task.subagents = [
      ...task.subagents,
      {
        id: 'sa',
        parent_tool_call_id: 'call-sa',
        name: 'sales-region',
        label: 'Sales region analysis',
        status: 'running',
        started_at: new Date().toISOString(),
      },
    ];
    const ix = task.interactions[0];
    ix.agent_id = 'sa';
    ix.questions![0].choices = [
      'Yes, delete it — The 12 Dec snapshot is gone.',
      'No, keep it (Recommended) — The file stays.',
    ];
    const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
    onTestFinished(() => seed.mockRestore());
    await openTask('t16');
    // The agent's text before the question stays in the conversation; the card does not repeat it.
    expect(box().queryByRole('region', { name: 'Why the agent asks' })).toBeNull();
    expect(box().getByText('Question from Sales region analysis')).toBeTruthy();
    const remove = box().getByRole('radio', { name: said('Yes, delete it — The 12 Dec snapshot is gone.') });
    const keep = box().getByRole('radio', { name: said('No, keep it (Recommended) — The file stays.') });
    // One line each: the label, then its effect, where Recommended and Destructive are words, not badges.
    expect(remove.closest('label')!.textContent).toBe('Yes, delete it Destructive. The 12 Dec snapshot is gone.');
    expect(keep.closest('label')!.textContent).toBe('No, keep it Recommended. The file stays.');
    expect(remove.closest('label')!.querySelector('[data-tone="warning"]')).not.toBeNull();
    expect([remove, keep].map((r) => checked(r))).toEqual(['false', 'true']);
    expect(answerButton().getAttribute('aria-disabled')).toBeNull();
  });
});

describe('a recommended option', () => {
  const recommended = () => box().getByRole('radio', { name: said('pnpm (Recommended)') });

  test('is marked Recommended and staged as the question arrives; Answer sends its label as offered', async () => {
    const { user, mock } = await openTask('t17');
    expect(checked(recommended())).toBe('true');
    expect(recommended().closest('label')!.textContent).toBe('pnpm Recommended');
    expect(answerButton().getAttribute('aria-disabled')).toBeNull();
    await user.click(answerButton());
    await waitFor(() => expect(box().queryByRole('radio')).toBeNull());
    expect(mock.received.map((r) => r.route)).toEqual(['answer']);
    expect(mock.received[0].body.answers).toEqual([['pnpm (Recommended)']]);
  });

  test('an Enter that lands as the question arrives sends nothing, on an empty composer too; a moment later it does', async () => {
    const { user, mock } = await openTask('t17');
    expect(composer().value).toBe('');
    composer().focus();
    await user.keyboard('{Enter}');
    expect(mock.received).toEqual([]);
    expect(checked(recommended())).toBe('true');
    await readIt();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(box().queryByRole('radio')).toBeNull());
    expect(mock.received.map((r) => r.route)).toEqual(['answer']);
  });

  test('another option replaces it', async () => {
    const { user, mock } = await openTask('t17');
    await user.click(box().getByRole('radio', { name: 'yarn' }));
    expect(checked(recommended())).toBe('false');
    await user.click(answerButton());
    await waitFor(() => expect(box().queryByRole('radio')).toBeNull());
    expect(mock.received[0].body.answers).toEqual([['yarn']]);
  });

  test('a click on it keeps it chosen; Answer sends it as offered', async () => {
    const { user, mock } = await openTask('t17');
    expect(box().queryByText('Click again to answer')).toBeNull();
    await user.click(recommended());
    expect(checked(recommended())).toBe('true');
    expect(mock.received).toEqual([]);
    await user.click(answerButton());
    await waitFor(() => expect(box().queryByRole('radio')).toBeNull());
    expect(mock.received.map((r) => r.route)).toEqual(['answer']);
    expect(mock.received[0].body.answers).toEqual([['pnpm (Recommended)']]);
  });

  test('a typed text answers in its place, and it is staged again once the text is deleted', async () => {
    const { user } = await openTask('t17');
    await user.type(composer(), 'x');
    expect(checked(recommended())).toBe('false');
    await switchTo('t4', 'Bump GitHub Actions pins');
    await switchTo('t17');
    expect(composer().value).toBe('x');
    expect(checked(recommended())).toBe('false');
    await user.type(composer(), '{Backspace}');
    expect(composer().value).toBe('');
    expect(checked(recommended())).toBe('true');
  });

  test('another option picked stays staged after a task switch', async () => {
    const { user, mock } = await openTask('t17');
    await user.click(box().getByRole('radio', { name: 'yarn' }));
    await switchTo('t4', 'Bump GitHub Actions pins');
    await switchTo('t17');
    expect(checked(box().getByRole('radio', { name: 'yarn' }))).toBe('true');
    expect(checked(recommended())).toBe('false');
    await user.click(answerButton());
    await waitFor(() => expect(box().queryByRole('radio')).toBeNull());
    expect(mock.received[0].body.answers).toEqual([['yarn']]);
  });

  test('without one, nothing is staged either; a question that takes several starts empty', async () => {
    await openTask('t16');
    expect(
      box()
        .getAllByRole('radio')
        .map((r) => checked(r) === 'true'),
    ).toEqual([false, false, false]);
    expect(answerButton().getAttribute('aria-disabled')).toBe('true');
    await switchTo('t4', 'Bump GitHub Actions pins');
    await switchTo('t19');
    expect(
      box()
        .getAllByRole('checkbox')
        .some((c) => checked(c) === 'true'),
    ).toBe(false);
  });

  test('a draft typed before the question waits in the queue on Queue it, and the composer comes back empty', async () => {
    localStorage.setItem(
      'uam.draft.t17',
      JSON.stringify({ text: 'Also total the returns', files: [], attachments: [] }),
    );
    const { user, mock } = await openTask('t17');
    await user.click(box().getByRole('button', { name: 'Queue it' }));
    await waitFor(() => expect(box().queryByText(/^Draft kept/)).toBeNull());
    expect(mock.received.map((r) => [r.route, r.body.mode, r.body.text])).toEqual([
      ['prompt', 'queue', 'Also total the returns'],
    ]);
    await user.click(recommended());
    await user.click(answerButton());
    await waitFor(() => expect(box().queryByRole('radio')).toBeNull());
    expect(composer().value).toBe('');
  });

  test('typing replaces it, the typed text alone is sent, and the task draft comes back', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'], shouldAdvanceTime: true });
    onTestFinished(() => vi.useRealTimers());
    localStorage.setItem('uam.draft.t17', JSON.stringify({ text: 'half a thought', files: [], attachments: [] }));
    const { user, mock } = await openTask('t17');
    expect(composer().value).toBe('');
    // The draft is kept for after the question, and says so.
    expect(box().getByText('Draft kept: half a thought')).toBeTruthy();
    await user.click(recommended());
    await user.type(composer(), 'bun');
    // Wait past both the 250ms draft debounce and the 600ms arrival guard (the question arrived over a saved draft).
    await vi.advanceTimersByTimeAsync(ARRIVAL_GUARD_MS + 50);
    expect(composer().value).toBe('bun');
    expect(checked(recommended())).toBe('false');
    expect(localStorage.getItem('uam.draft.t17')).toContain('half a thought');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(box().queryByRole('radio')).toBeNull());
    expect(mock.received.map((r) => r.route)).toEqual(['answer']);
    expect(mock.received[0].body.answers).toEqual([['bun']]);
    await waitFor(() => expect(composer().value).toBe('half a thought'));
  });
});

describe('a form of several questions', () => {
  /** t2's request as three questions: two single choices with a recommended option, and an optional note. */
  function seedForm() {
    const state = data.seed();
    const ix = state.tasks.find((t) => t.id === 't2')!.interactions[0];
    ix.questions = [
      {
        header: 'Approach',
        text: 'How should I bring the branch up to date?',
        choices: ['Rebase onto main (Recommended)', 'Merge main into the branch'],
        custom: true,
      },
      {
        header: 'Target',
        text: 'Where should it deploy?',
        choices: ['staging (Recommended)', 'production'],
        custom: true,
      },
      {
        header: 'Notes',
        text: 'Anything the commit message should mention?',
        custom: true,
        field: { name: 'notes', type: 'string' },
      },
    ];
    const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
    onTestFinished(() => seed.mockRestore());
  }
  const radio = (choice: string) => box().getByRole('radio', { name: said(choice) });
  const note = () => box().getByRole('textbox', { name: /Anything the commit message/ });
  /** The box that scrolls the questions, as a page has it: 200 px of 600 show. */
  function lowWindow() {
    const area = document.querySelector<HTMLElement>(`#${COMPOSER_FORM} > .nd-composer-above`)!;
    area.style.overflowY = 'auto';
    let top = 0;
    Object.defineProperties(area, {
      scrollHeight: { value: 600 },
      clientHeight: { value: 200 },
      scrollTop: { get: () => top },
      scrollBy: {
        value: ({ top: by }: { top: number }) => {
          top = Math.min(400, top + by);
          fireEvent.scroll(area);
        },
      },
    });
    return () => top;
  }

  test('each question starts on its recommended option; a pick changes only its own question and sends nothing', async () => {
    seedForm();
    const { user, mock } = await openSeveral();
    expect(checked(radio('Rebase onto main (Recommended)'))).toBe('true');
    expect(checked(radio('staging (Recommended)'))).toBe('true');
    // The optional note may stay empty, so the form can go.
    expect(box().getByText('2 of 3 answered')).toBeTruthy();
    expect(answerButton().getAttribute('aria-disabled')).toBeNull();
    await user.click(radio('production'));
    expect(checked(radio('Rebase onto main (Recommended)'))).toBe('true');
    await user.type(note(), 'Mention the rollout');
    expect(box().getByText('3 of 3 answered')).toBeTruthy();
    expect(mock.received).toEqual([]);
    await user.click(answerButton());
    await waitFor(() => expect(asked()).toBe(false));
    expect(mock.received[0].body.answers).toEqual([
      ['Rebase onto main (Recommended)'],
      ['production'],
      ['Mention the rollout'],
    ]);
  });

  test('an own answer takes the place of the option of its question, and a pick after it is what goes', async () => {
    seedForm();
    const { user, mock } = await openSeveral();
    const own = box().getByRole('textbox', { name: /^Target Where should it deploy/ });
    await user.type(own, 'the test server');
    expect(checked(radio('staging (Recommended)'))).toBe('false');
    expect(checked(radio('Rebase onto main (Recommended)'))).toBe('true');
    await user.click(radio('production'));
    // The text stays and the form says that it does not go.
    expect((own as HTMLInputElement).value).toBe('the test server');
    expect(box().getByText('Your text stays here. The choice above is sent, not the text.')).toBeTruthy();
    await user.click(answerButton());
    await waitFor(() => expect(asked()).toBe(false));
    expect(mock.received[0].body.answers).toEqual([['Rebase onto main (Recommended)'], ['production'], []]);
  });

  test('a double click on an option sends the whole form', async () => {
    seedForm();
    const { user, mock } = await openSeveral();
    await user.dblClick(radio('Merge main into the branch'));
    await waitFor(() => expect(asked()).toBe(false));
    expect(mock.received.map((r) => r.body.answers)).toEqual([
      [['Merge main into the branch'], ['staging (Recommended)'], []],
    ]);
  });

  test('Enter and a double click go on in the form until its end was on screen; a held key does nothing', async () => {
    seedForm();
    const { user, mock } = await openSeveral();
    const top = lowWindow();
    await readIt();
    radio('Rebase onto main (Recommended)').focus();
    await user.keyboard('{Enter}');
    expect(top()).toBe(160);
    await user.dblClick(radio('Rebase onto main (Recommended)'));
    expect(top()).toBe(320);
    fireEvent.keyDown(radio('Rebase onto main (Recommended)'), { key: 'Enter', repeat: true });
    expect(top()).toBe(320);
    radio('staging (Recommended)').focus();
    await user.keyboard('{Enter}');
    expect(top()).toBe(400);
    expect(mock.received).toEqual([]);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(asked()).toBe(false));
    expect(mock.received.map((r) => r.body.answers)).toEqual([
      [['Rebase onto main (Recommended)'], ['staging (Recommended)'], []],
    ]);
  });

  test('Answer sends every question at once, also with a part never on screen', async () => {
    seedForm();
    const { user, mock } = await openSeveral();
    lowWindow();
    await user.click(answerButton());
    await waitFor(() => expect(asked()).toBe(false));
    expect(mock.received.map((r) => r.body.answers)).toEqual([
      [['Rebase onto main (Recommended)'], ['staging (Recommended)'], []],
    ]);
  });

  test('keys move between the options of one question', async () => {
    seedForm();
    const { user, mock } = await openSeveral();
    radio('Rebase onto main (Recommended)').focus();
    // They stand beside each other.
    await user.keyboard('{ArrowRight}');
    expect(checked(radio('Merge main into the branch'))).toBe('true');
    expect(checked(radio('staging (Recommended)'))).toBe('true');
    expect(mock.received).toEqual([]);
  });

  test('picks and typed texts stay across a task switch and a new version of the request', async () => {
    seedForm();
    const { user, mock } = await openSeveral();
    await user.click(radio('production'));
    await user.type(note(), 'Mention the rollout');
    await switchTo('t4', 'Bump GitHub Actions pins');
    await switchTo('t2');
    expect((note() as HTMLInputElement).value).toBe('Mention the rollout');
    expect(checked(radio('production'))).toBe('true');
    await user.click(answerButton());
    await waitFor(() => expect(asked()).toBe(false));
    expect(mock.received[0].body.answers).toEqual([
      ['Rebase onto main (Recommended)'],
      ['production'],
      ['Mention the rollout'],
    ]);
  });
});

test("another MCP server's form starts with nothing picked, even an option it marks (Recommended)", async () => {
  const state = data.seed();
  const [form] = state.tasks.find((t) => t.id === 't17')!.interactions;
  form.elicitation = { mode: 'form', source: 'deploy-server' };
  // The service lets a server's choice take no text.
  form.questions![0].custom = false;
  const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
  onTestFinished(() => seed.mockRestore());
  renderApp('#task=t17');
  expect(checked(await screen.findByRole('radio', { name: said('pnpm (Recommended)') }))).toBe('false');
});
