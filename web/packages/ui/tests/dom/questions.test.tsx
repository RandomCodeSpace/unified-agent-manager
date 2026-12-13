// A question with one question is the composer's extension: its options are chosen there, the
// composer holds the typed answer, Decline and Answer sit in its action row, and the answer is
// exactly one of the chosen options or the typed text, with nothing sent beside it.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import * as data from '../../src/mock/data';
import { ARRIVAL_GUARD_MS } from '../../src/lib/arrivalGuard';
import { composer, log, openTask } from './render';

/** The composer's surface, where the question sits (the transcript's question block repeats the text once answered). */
const box = () => within(composer().form!);
// Within the composer: the sidebar's Needs you row has its own Answer.
const answerButton = () => box().getByRole('button', { name: /^Answer|^Submitting/ });
const declineButton = () => box().getByRole('button', { name: 'Decline' });
const textFile = () => new File(['hello from a log\n'], 'build.log', { type: 'text/plain' });

/** Opens another Task by its hash, as the sidebar does; the composer remounts for it. */
async function switchTo(id: string, title?: string) {
  history.pushState(null, '', `/#task=${id}`);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  if (title) await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(title));
  else await waitFor(() => expect(box().getByText('Needs answer')).toBeTruthy());
}

describe('answering from the composer', () => {
  test('the question sits on the composer: an option is chosen there, another replaces it, choosing it again keeps it, and Answer sends it', async () => {
    const { user, mock } = await openTask('t16');
    expect(screen.queryByRole('group', { name: 'How should the retry be bounded?' })).toBeNull();
    expect(box().getByText('Needs answer')).toBeTruthy();
    expect(box().getByText('Pick a bound for the retry, or describe one')).toBeTruthy();
    // The first option arrives staged: Answer is live and the placeholder offers the alternative.
    expect(composer().placeholder).toBe('Or type your own answer…');
    expect(answerButton().getAttribute('aria-disabled')).toBeNull();
    const once = box().getByRole('radio', { name: 'Retry once' });
    const thrice = box().getByRole('radio', { name: 'Retry up to 3 times' });
    expect(once.getAttribute('aria-checked')).toBe('true');
    await user.click(thrice);
    expect(once.getAttribute('aria-checked')).toBe('false');
    expect(thrice.getAttribute('aria-checked')).toBe('true');
    await user.click(once);
    expect(once.getAttribute('aria-checked')).toBe('true');
    expect(thrice.getAttribute('aria-checked')).toBe('false');
    await user.click(thrice);
    expect(thrice.getAttribute('aria-checked')).toBe('true');
    // Select, then confirm (owner pick 3A): a second click, or a double click, on the chosen option sends nothing.
    expect(box().queryByText('Click again to answer')).toBeNull();
    await user.click(thrice);
    await user.dblClick(thrice);
    expect(thrice.getAttribute('aria-checked')).toBe('true');
    expect(mock.received).toEqual([]);
    await user.click(answerButton());
    await waitFor(() => expect(box().queryByRole('radio')).toBeNull());
    expect(mock.received.map((r) => r.route)).toEqual(['answer']);
    expect(mock.received[0].body.answers).toEqual([['Retry up to 3 times']]);
  });

  test('an answer that could not reach the server stops saying so once the question is answered elsewhere', async () => {
    const { user } = await openTask('t16');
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
    await waitFor(() => expect(box().queryByText('Needs answer')).toBeNull());
    expect(box().queryByText(/Could not reach the server/)).toBeNull();
  });

  test('a double click on Answer sends one answer', async () => {
    const { user, mock } = await openTask('t16');
    await user.dblClick(answerButton());
    await waitFor(() => expect(box().queryByRole('radio')).toBeNull());
    expect(mock.received.map((r) => r.route)).toEqual(['answer']);
  });

  test('Enter in the chosen option answers with it, as a native radio submits its form; Space does not', async () => {
    const { user, mock } = await openTask('t16');
    box().getByRole('radio', { name: 'Retry once' }).focus();
    await user.keyboard(' ');
    expect(mock.received).toEqual([]);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(box().queryByRole('radio')).toBeNull());
    expect(mock.received[0].body.answers).toEqual([['Retry once']]);
  });

  test('a question that takes several says so, and its checkboxes toggle without sending', async () => {
    const { user, mock } = await openTask('t19');
    expect(box().getByText('Choose any that apply')).toBeTruthy();
    expect(box().queryByText('Click again to answer')).toBeNull();
    const arm = box().getByRole('checkbox', { name: 'linux/arm64' });
    await user.click(arm);
    await user.click(arm);
    expect(arm.getAttribute('aria-checked')).toBe('false');
    expect(mock.received).toEqual([]);
  });

  test('the action row reads Stop, Decline, Answer', async () => {
    await openTask('t16');
    const order = within(screen.getByRole('main'))
      .getAllByRole('button')
      .map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim() ?? '')
      .filter((name) => ['Stop turn', 'Decline', 'Answer'].includes(name));
    expect(order).toEqual(['Stop turn', 'Decline', 'Answer']);
    // In words on a desktop (owner pick 3A), so the neutral Decline never reads as the red Stop beside it.
    expect(declineButton().textContent).toBe('Decline');
    expect(answerButton().textContent).toContain('Answer');
  });

  test('typed text answers a free-text question on Enter; nothing is steered', async () => {
    const { user, mock } = await openTask('t18');
    expect(composer().placeholder).toBe('Type your answer…');
    await user.type(composer(), 'Copilot web goes stable');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(box().queryByText('Name the headline change for v0.12 in a sentence')).toBeNull());
    expect(mock.received.map((r) => r.route)).toEqual(['answer']);
    expect(mock.received[0].body.answers).toEqual([['Copilot web goes stable']]);
    await waitFor(() => expect(composer().value).toBe(''));
    expect(await log().findByText('Copilot web goes stable')).toBeTruthy();
    expect(box().queryByText('Needs answer')).toBeNull();
  });

  test('a question with options takes a typed answer, which clears the staged option, and sends it as the answer', async () => {
    const { user, mock } = await openTask('t16');
    await user.type(composer(), 'Retry twice, then fail loudly');
    expect(
      box()
        .getAllByRole('radio')
        .some((r) => r.getAttribute('aria-checked') === 'true'),
    ).toBe(false);
    expect(answerButton().getAttribute('aria-disabled')).toBeNull();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(box().queryByText('Pick a bound for the retry, or describe one')).toBeNull());
    expect(mock.received.map((r) => r.route)).toEqual(['answer']);
    expect(mock.received[0].body.answers).toEqual([['Retry twice, then fail loudly']]);
  });

  test('typing clears a chosen option and the typed text is the answer', async () => {
    const { user, mock } = await openTask('t16');
    const thrice = box().getByRole('radio', { name: 'Retry up to 3 times' });
    await user.click(thrice);
    expect(thrice.getAttribute('aria-checked')).toBe('true');
    await user.type(composer(), 'Only on CI');
    expect(thrice.getAttribute('aria-checked')).toBe('false');
    expect(composer().placeholder).toBe('Type your answer…');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(box().queryByRole('radio')).toBeNull());
    expect(mock.received.map((r) => r.route)).toEqual(['answer']);
    expect(mock.received[0].body.answers).toEqual([['Only on CI']]);
  });

  test('choosing an option after typing clears the text and sends only the option', async () => {
    const { user, mock } = await openTask('t16');
    await user.type(composer(), 'Only on CI');
    await user.click(box().getByRole('radio', { name: 'Retry up to 3 times' }));
    expect(composer().value).toBe('');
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
        .some((c) => c.getAttribute('aria-checked') === 'true'),
    ).toBe(false);
    await user.click(answerButton());
    await waitFor(() => expect(box().queryByRole('checkbox')).toBeNull());
    expect(mock.received[0].body.answers).toEqual([['linux only']]);
  });

  test('files cannot go with an answer: Attach says why and a file is refused', async () => {
    const { user, mock } = await openTask('t16');
    const attach = box().getByRole('button', { name: /^Attach files/ });
    expect(attach.getAttribute('aria-disabled')).toBe('true');
    expect(attach.getAttribute('aria-label')).toBe('Attach files. Answer the question first.');
    await user.upload(document.querySelector<HTMLInputElement>('form input[type="file"]')!, textFile());
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Answer the question first.');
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
    const attach = box().getByRole('button', { name: /^Attach files/ });
    expect(attach.getAttribute('aria-disabled')).toBeNull();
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
    await waitFor(() => expect(box().queryByText('Needs answer')).toBeNull());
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
    expect(mock.received[0].body.answers).toEqual([['linux/arm64', 'linux/amd64']]);
  });

  test('Decline in the action row ends answer mode', async () => {
    const { user, mock } = await openTask('t17');
    await user.click(declineButton());
    await waitFor(() => expect(box().queryByRole('radio')).toBeNull());
    expect(mock.received.map((r) => r.route)).toEqual(['answer']);
    expect(mock.received[0].body.reject).toBe(true);
    await waitFor(() => expect(box().queryByRole('button', { name: 'Decline' })).toBeNull());
    expect(composer().placeholder).toBe('Send now to guide this turn, or after it…');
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
    expect(box().queryByText('Needs answer')).toBeNull();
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

  test('a request with several questions keeps its form on the card', async () => {
    await openTask('t2');
    const card = within(screen.getByRole('group', { name: 'Which terminals should the explanation cover?' }));
    expect(card.getByRole('button', { name: 'Answer' })).toBeTruthy();
    expect(card.getByRole('button', { name: 'Decline' })).toBeTruthy();
    expect(card.getAllByRole('textbox', { name: 'Your answer' })).toHaveLength(2);
    expect(box().queryByText('Needs answer')).toBeNull();
    expect(box().queryByRole('button', { name: 'Decline' })).toBeNull();
    expect(composer().placeholder).toBe('Send now to guide this turn, or after it…');
  });
});

// An option whose label ends with "(Recommended)" is staged when its question arrives, once; the owner still sends.
describe('a recommended option', () => {
  const recommended = () => box().getByRole('radio', { name: 'pnpm (Recommended)' });

  test('arrives staged, sends nothing by itself, and Answer sends its label as offered', async () => {
    const { user, mock } = await openTask('t17');
    expect(recommended().getAttribute('aria-checked')).toBe('true');
    expect(answerButton().getAttribute('aria-disabled')).toBeNull();
    expect(mock.received).toEqual([]);
    await user.click(answerButton());
    await waitFor(() => expect(box().queryByRole('radio')).toBeNull());
    expect(mock.received.map((r) => r.route)).toEqual(['answer']);
    expect(mock.received[0].body.answers).toEqual([['pnpm (Recommended)']]);
  });

  test('another option replaces it', async () => {
    const { user, mock } = await openTask('t17');
    await user.click(box().getByRole('radio', { name: 'yarn' }));
    expect(recommended().getAttribute('aria-checked')).toBe('false');
    await user.click(answerButton());
    await waitFor(() => expect(box().queryByRole('radio')).toBeNull());
    expect(mock.received[0].body.answers).toEqual([['yarn']]);
  });

  test('a click on it keeps it chosen; Answer sends it as offered', async () => {
    const { user, mock } = await openTask('t17');
    expect(box().queryByText('Click again to answer')).toBeNull();
    await user.click(recommended());
    expect(recommended().getAttribute('aria-checked')).toBe('true');
    expect(mock.received).toEqual([]);
    await user.click(answerButton());
    await waitFor(() => expect(box().queryByRole('radio')).toBeNull());
    expect(mock.received.map((r) => r.route)).toEqual(['answer']);
    expect(mock.received[0].body.answers).toEqual([['pnpm (Recommended)']]);
  });

  test('cleared by typing, it is not staged again after a task switch', async () => {
    const { user } = await openTask('t17');
    await user.type(composer(), 'x');
    await user.keyboard('{Backspace}');
    expect(recommended().getAttribute('aria-checked')).toBe('false');
    await switchTo('t4', 'Bump GitHub Actions pins');
    await switchTo('t17');
    expect(
      box()
        .getAllByRole('radio')
        .some((r) => r.getAttribute('aria-checked') === 'true'),
    ).toBe(false);
    expect(answerButton().getAttribute('aria-disabled')).toBe('true');
  });

  test('another option picked stays staged after a task switch', async () => {
    const { user, mock } = await openTask('t17');
    await user.click(box().getByRole('radio', { name: 'yarn' }));
    await switchTo('t4', 'Bump GitHub Actions pins');
    await switchTo('t17');
    expect(box().getByRole('radio', { name: 'yarn' }).getAttribute('aria-checked')).toBe('true');
    expect(recommended().getAttribute('aria-checked')).toBe('false');
    await user.click(answerButton());
    await waitFor(() => expect(box().queryByRole('radio')).toBeNull());
    expect(mock.received[0].body.answers).toEqual([['yarn']]);
  });

  test('without one, the first option is staged; a question that takes several starts empty', async () => {
    await openTask('t16');
    expect(
      box()
        .getAllByRole('radio')
        .map((r) => r.getAttribute('aria-checked') === 'true'),
    ).toEqual([true, false, false]);
    expect(answerButton().getAttribute('aria-disabled')).toBeNull();
    await switchTo('t4', 'Bump GitHub Actions pins');
    await switchTo('t19');
    expect(
      box()
        .getAllByRole('checkbox')
        .some((c) => c.getAttribute('aria-checked') === 'true'),
    ).toBe(false);
  });

  test('typing replaces it, the typed text alone is sent, and the task draft comes back', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'], shouldAdvanceTime: true });
    onTestFinished(() => vi.useRealTimers());
    localStorage.setItem('uam.draft.t17', JSON.stringify({ text: 'half a thought', files: [], attachments: [] }));
    const { user, mock } = await openTask('t17');
    expect(composer().value).toBe('');
    expect(recommended().getAttribute('aria-checked')).toBe('true');
    await user.type(composer(), 'bun');
    // Wait past both the 250ms draft debounce and the 600ms arrival guard (the question arrived over a saved draft).
    await vi.advanceTimersByTimeAsync(ARRIVAL_GUARD_MS + 50);
    expect(composer().value).toBe('bun');
    expect(recommended().getAttribute('aria-checked')).toBe('false');
    expect(localStorage.getItem('uam.draft.t17')).toContain('half a thought');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(box().queryByRole('radio')).toBeNull());
    expect(mock.received.map((r) => r.route)).toEqual(['answer']);
    expect(mock.received[0].body.answers).toEqual([['bun']]);
    await waitFor(() => expect(composer().value).toBe('half a thought'));
  });
});
