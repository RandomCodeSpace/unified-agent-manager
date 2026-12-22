// A question with one question is the composer's extension: its options are chosen there, the
// composer holds the typed answer, Decline and Answer sit in its action row, and the answer is
// exactly one of the chosen options or the typed text, with nothing sent beside it.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import * as data from '../../src/mock/data';
import { ARRIVAL_GUARD_MS } from '../../src/lib/arrivalGuard';
import { ADVANCE_MS } from '../../src/components/composer/useComposerModes';
import { LATE_CLICK_MS } from '../../src/components/Interactions';
import { PHONE } from '../../src/components/ui/dialog';
import { composer, log, openMenu, openTask } from './render';

/** The composer's surface, where the question sits (the transcript's question block repeats the text once answered). */
const box = () => within(composer().form!);
// Within the composer: the sidebar's Needs you row has its own Answer.
const answerButton = () => box().getByRole('button', { name: /^Answer|^Submitting/ });
const declineButton = () => box().getByRole('button', { name: 'Decline' });
/** The composer holds a question: its options are there. */
const asked = () => box().queryAllByRole('radio').length + box().queryAllByRole('checkbox').length > 0;
const textFile = () => new File(['hello from a log\n'], 'build.log', { type: 'text/plain' });

/** A question that just came takes no Enter: waits until it does. */
const readIt = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, ARRIVAL_GUARD_MS)));

/** Opens another Task by its hash, as the sidebar does; the composer remounts for it. */
async function switchTo(id: string, title?: string) {
  history.pushState(null, '', `/#task=${id}`);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  if (title) await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(title));
  else await waitFor(() => expect(asked()).toBe(true));
}

describe('answering from the composer', () => {
  test('the question sits on the composer: an option is chosen there, another replaces it, choosing it again keeps it, and Answer sends it', async () => {
    const { user, mock } = await openTask('t16');
    expect(screen.queryByRole('group', { name: 'How should the retry be bounded?' })).toBeNull();
    // The header and the Thread row say Needs answer; the card does not repeat it (V2-07).
    expect(box().queryByText('Needs answer')).toBeNull();
    expect(box().getByText('Pick a bound for the retry, or describe one')).toBeTruthy();
    // Nothing arrives staged: Answer waits for a pick or typed text; the text field is the other way to answer.
    expect(composer().placeholder).toBe('Or type your own answer…');
    expect(answerButton().getAttribute('aria-disabled')).toBe('true');
    // Answer and Decline read in words, with the Button corners rather than a pill.
    expect(answerButton().classList.contains('rounded-full')).toBe(false);
    expect(declineButton().classList.contains('rounded-full')).toBe(false);
    const once = box().getByRole('radio', { name: 'Retry once' });
    const thrice = box().getByRole('radio', { name: 'Retry up to 3 times' });
    expect(once.getAttribute('aria-checked')).toBe('false');
    await user.click(once);
    expect(composer().placeholder).toBe('Or type your own answer…');
    expect(answerButton().getAttribute('aria-disabled')).toBeNull();
    await user.click(thrice);
    expect(once.getAttribute('aria-checked')).toBe('false');
    expect(thrice.getAttribute('aria-checked')).toBe('true');
    await user.click(once);
    expect(once.getAttribute('aria-checked')).toBe('true');
    expect(thrice.getAttribute('aria-checked')).toBe('false');
    await user.click(thrice);
    expect(thrice.getAttribute('aria-checked')).toBe('true');
    // A second click on the chosen option sends nothing; a double click confirms it, as Answer does (owner, 2026-12-17).
    expect(box().queryByText('Click again to answer')).toBeNull();
    await user.click(thrice);
    expect(thrice.getAttribute('aria-checked')).toBe('true');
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
    expect(box().getByText('Choose any that apply')).toBeTruthy();
    expect(box().queryByText('Click again to answer')).toBeNull();
    const arm = box().getByRole('checkbox', { name: 'linux/arm64' });
    await user.click(arm);
    await user.click(arm);
    expect(arm.getAttribute('aria-checked')).toBe('false');
    expect(mock.received).toEqual([]);
  });

  test('the action row reads Decline, Answer; Stop waits in More actions, away from them', async () => {
    const { user } = await openTask('t16');
    const order = within(screen.getByRole('main'))
      .getAllByRole('button')
      .map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim() ?? '')
      .filter((name) => ['More actions', 'Stop turn', 'Decline', 'Answer'].includes(name));
    expect(order).toEqual(['More actions', 'Decline', 'Answer']);
    // The model and the settings wait for the answer: the row holds what answers.
    expect(document.getElementById('composer-model')).toBeNull();
    expect(declineButton().textContent).toBe('Decline');
    expect(answerButton().textContent).toContain('Answer');
    const menu = await openMenu(user, 'More actions');
    expect(menu.getByRole('menuitem', { name: 'Stop turn' })).toBeTruthy();
  });

  test('in Allow all the settings chip stays on the answer row, in the attention colour; in Safe it waits', async () => {
    const state = data.seed();
    state.tasks.find((t) => t.id === 't16')!.mode = 'yolo';
    const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
    onTestFinished(() => seed.mockRestore());
    await openTask('t16');
    const chip = await screen.findByRole('button', { name: /^Settings: (.+ · )?Allow all$/ });
    expect(within(chip).getByText('Allow all').className).toContain('text-attention');
    expect(document.getElementById('composer-model')).toBeNull();
  });

  test('on a phone Decline is a word and Stop leaves the row while the question waits', async () => {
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
    expect(within(screen.getByRole('main')).queryByRole('button', { name: 'Stop turn' })).toBeNull();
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
        .some((r) => r.getAttribute('aria-checked') === 'true'),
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
    expect(thrice.getAttribute('aria-checked')).toBe('true');
    await user.type(composer(), 'Only on CI');
    expect(thrice.getAttribute('aria-checked')).toBe('false');
    await readIt();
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

  test('files cannot go with an answer: there is no Attach and a file is refused', async () => {
    const { user, mock } = await openTask('t16');
    expect(box().queryByRole('button', { name: /^Attach files/ })).toBeNull();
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
    expect(mock.received[0].body.answers).toEqual([['linux/arm64', 'linux/amd64']]);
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

  test('a request with several questions sits on the composer too, one tab per question, each keeping its own answer', async () => {
    const { user, mock } = await openTask('t2');
    // No card: the composer holds the form (owner, 2026-12-17).
    expect(screen.queryByRole('group', { name: 'Which terminals should the explanation cover?' })).toBeNull();
    expect(composer().placeholder).not.toBe('Answer in the card above…');
    const tabs = box().getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual([
      'Pick the terminals to cover, not answered',
      'Anything specific the doctor line should say?, not answered',
    ]);
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    expect(box().getByText('0 of 2 answered')).toBeTruthy();
    // A question that takes several never moves on by itself.
    await user.click(box().getByRole('checkbox', { name: 'GNOME Terminal' }));
    await user.click(box().getByRole('checkbox', { name: 'tmux inside either' }));
    expect(box().getAllByRole('tab')[0].getAttribute('aria-selected')).toBe('true');
    expect(box().getByText('1 of 2 answered')).toBeTruthy();
    await user.click(box().getAllByRole('tab')[1]);
    expect(box().queryByRole('checkbox')).toBeNull();
    expect(composer().value).toBe('');
    await user.type(composer(), 'Say which glyph set won');
    expect(box().getByText('2 of 2 answered')).toBeTruthy();
    // The textarea answers the open tab: going back shows the first tab's picks and an empty textarea, then the text returns.
    await user.click(box().getAllByRole('tab')[0]);
    expect(composer().value).toBe('');
    expect(box().getByRole('checkbox', { name: 'GNOME Terminal' }).getAttribute('aria-checked')).toBe('true');
    await user.click(box().getAllByRole('tab')[1]);
    expect(composer().value).toBe('Say which glyph set won');
    expect(mock.received).toEqual([]);
    await user.click(answerButton());
    await waitFor(() => expect(box().queryByRole('tab')).toBeNull());
    const sent = mock.received;
    expect(sent.map((r) => r.route)).toEqual(['answer']);
    expect(sent[0].body.answers).toEqual([['GNOME Terminal', 'tmux inside either'], ['Say which glyph set won']]);
  });

  test('options below the foot of their box show a fade that says so, gone once the list is read to its end', async () => {
    const watched = new Map<Element, (visible: boolean) => void>();
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(private callback: IntersectionObserverCallback) {}
        observe(target: Element) {
          const report = (visible: boolean) =>
            this.callback(
              [{ target, isIntersecting: visible } as IntersectionObserverEntry],
              this as unknown as IntersectionObserver,
            );
          watched.set(target, report);
          report(false);
        }
        unobserve() {}
        disconnect() {}
      },
    );
    onTestFinished(() => vi.unstubAllGlobals());
    await openTask('t16');
    await waitFor(() => expect(box().getByText('More below')).toBeTruthy());
    // The list's end: the last thing in the options' box, in the composer.
    const end = [...watched.keys()].find((el) => composer().form!.contains(el) && !el.nextElementSibling)!;
    act(() => watched.get(end)!(true));
    await waitFor(() => expect(box().queryByText('More below')).toBeNull());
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
    expect(box().getByText('Asked by').textContent).toContain('Sales region analysis');
    const remove = box().getByRole('radio', { name: 'Yes, delete it — The 12 Dec snapshot is gone.' });
    const keep = box().getByRole('radio', { name: 'No, keep it (Recommended) — The file stays.' });
    // One line each: the label, then its effect, where Recommended and Destructive are words, not badges.
    expect(remove.closest('label')!.textContent).toBe('Yes, delete itDestructive. The 12 Dec snapshot is gone.');
    expect(keep.closest('label')!.textContent).toBe('No, keep itRecommended. The file stays.');
    expect(remove.closest('label')!.querySelector('.text-warning')).not.toBeNull();
    expect([remove, keep].map((r) => r.getAttribute('aria-checked'))).toEqual(['false', 'true']);
    expect(answerButton().getAttribute('aria-disabled')).toBeNull();
  });
});

describe('a recommended option', () => {
  const recommended = () => box().getByRole('radio', { name: 'pnpm (Recommended)' });

  test('is marked Recommended and staged as the question arrives; Answer sends its label as offered', async () => {
    const { user, mock } = await openTask('t17');
    expect(recommended().getAttribute('aria-checked')).toBe('true');
    expect(recommended().closest('label')!.textContent).toBe('pnpmRecommended');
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
    expect(recommended().getAttribute('aria-checked')).toBe('true');
    await readIt();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(box().queryByRole('radio')).toBeNull());
    expect(mock.received.map((r) => r.route)).toEqual(['answer']);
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

  test('without one, nothing is staged either; a question that takes several starts empty', async () => {
    await openTask('t16');
    expect(
      box()
        .getAllByRole('radio')
        .map((r) => r.getAttribute('aria-checked') === 'true'),
    ).toEqual([false, false, false]);
    expect(answerButton().getAttribute('aria-disabled')).toBe('true');
    await switchTo('t4', 'Bump GitHub Actions pins');
    await switchTo('t19');
    expect(
      box()
        .getAllByRole('checkbox')
        .some((c) => c.getAttribute('aria-checked') === 'true'),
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
    expect(recommended().getAttribute('aria-checked')).toBe('false');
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
  const tabNames = () =>
    box()
      .getAllByRole('tab')
      .map((t) => t.textContent);
  const open = (i: number) => box().getAllByRole('tab')[i].getAttribute('aria-selected') === 'true';

  test('each question starts on its recommended option, marked until opened; a click moves on, a double click confirms', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'], shouldAdvanceTime: true });
    onTestFinished(() => vi.useRealTimers());
    seedForm();
    const { user, mock } = await openTask('t2');
    expect(tabNames()).toEqual(['Approach, answered', 'Target, Recommended picked', 'Notes, not answered']);
    expect(box().getByText('1 of 3 answered')).toBeTruthy();
    expect(box().getByRole('radio', { name: 'Rebase onto main (Recommended)' }).getAttribute('aria-checked')).toBe(
      'true',
    );
    // A click picks, and a moment later the next question to answer opens: the one never opened.
    await user.click(box().getByRole('radio', { name: 'Merge main into the branch' }));
    expect(open(0)).toBe(true);
    await vi.advanceTimersByTimeAsync(ADVANCE_MS);
    await waitFor(() => expect(open(1)).toBe(true));
    expect(tabNames()).toEqual(['Approach, answered', 'Target, answered', 'Notes, not answered']);
    expect(box().getByText('2 of 3 answered')).toBeTruthy();
    await vi.advanceTimersByTimeAsync(LATE_CLICK_MS);
    // A double click confirms the pick; a question is still unopened, so it opens and nothing is sent.
    await user.dblClick(box().getByRole('radio', { name: 'production' }));
    await waitFor(() => expect(open(2)).toBe(true));
    expect(mock.received).toEqual([]);
    await user.type(composer(), 'Mention the rollout');
    await user.click(answerButton());
    await waitFor(() => expect(box().queryByRole('tab')).toBeNull());
    expect(mock.received[0].body.answers).toEqual([
      ['Merge main into the branch'],
      ['production'],
      ['Mention the rollout'],
    ]);
  });

  test('once every question has been opened, a double click on an option sends the whole form', async () => {
    seedForm();
    const { user, mock } = await openTask('t2');
    await user.click(box().getAllByRole('tab')[2]);
    await user.click(box().getAllByRole('tab')[1]);
    expect(tabNames()).toEqual(['Approach, answered', 'Target, answered', 'Notes, not answered']);
    await user.click(box().getAllByRole('tab')[0]);
    await new Promise((r) => setTimeout(r, LATE_CLICK_MS));
    await user.dblClick(box().getByRole('radio', { name: 'Rebase onto main (Recommended)' }));
    await waitFor(() => expect(box().queryByRole('tab')).toBeNull());
    expect(mock.received.map((r) => r.route)).toEqual(['answer']);
    expect(mock.received[0].body.answers).toEqual([['Rebase onto main (Recommended)'], ['staging (Recommended)'], []]);
  });

  test('Enter opens each question never opened before it sends; a second press right after, or a held key, does nothing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'], shouldAdvanceTime: true });
    onTestFinished(() => vi.useRealTimers());
    seedForm();
    const { user, mock } = await openTask('t2');
    await vi.advanceTimersByTimeAsync(ARRIVAL_GUARD_MS);
    composer().focus();
    // The button says what Enter does while a question is unopened.
    expect(answerButton().getAttribute('aria-keyshortcuts')).toBeNull();
    await user.keyboard('{Enter}');
    expect(open(1)).toBe(true);
    await user.keyboard('{Enter}');
    expect(open(1)).toBe(true);
    await vi.advanceTimersByTimeAsync(LATE_CLICK_MS);
    fireEvent.keyDown(composer(), { key: 'Enter', repeat: true });
    expect(open(1)).toBe(true);
    // From an option as from the text.
    box().getByRole('radio', { name: 'staging (Recommended)' }).focus();
    await user.keyboard('{Enter}');
    expect(open(2)).toBe(true);
    expect(mock.received).toEqual([]);
    expect(answerButton().getAttribute('aria-keyshortcuts')).toBe('Enter');
    await vi.advanceTimersByTimeAsync(LATE_CLICK_MS);
    composer().focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(box().queryByRole('tab')).toBeNull());
    expect(mock.received.map((r) => r.body.answers)).toEqual([
      [['Rebase onto main (Recommended)'], ['staging (Recommended)'], []],
    ]);
  });

  test('Answer sends every question at once, also with one never opened', async () => {
    seedForm();
    const { user, mock } = await openTask('t2');
    await user.click(answerButton());
    await waitFor(() => expect(box().queryByRole('tab')).toBeNull());
    expect(mock.received.map((r) => r.body.answers)).toEqual([
      [['Rebase onto main (Recommended)'], ['staging (Recommended)'], []],
    ]);
  });

  test('keys move between options without moving on to the next question', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'], shouldAdvanceTime: true });
    onTestFinished(() => vi.useRealTimers());
    seedForm();
    const { user } = await openTask('t2');
    box().getByRole('radio', { name: 'Rebase onto main (Recommended)' }).focus();
    await user.keyboard('{ArrowDown}');
    expect(box().getByRole('radio', { name: 'Merge main into the branch' }).getAttribute('aria-checked')).toBe('true');
    await vi.advanceTimersByTimeAsync(ADVANCE_MS * 2);
    expect(open(0)).toBe(true);
  });

  test('a pick then another tab cancels the move on: coming back later stays put', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'], shouldAdvanceTime: true });
    onTestFinished(() => vi.useRealTimers());
    seedForm();
    const { user } = await openTask('t2');
    await user.click(box().getByRole('radio', { name: 'Merge main into the branch' }));
    await user.click(box().getAllByRole('tab')[2]);
    await vi.advanceTimersByTimeAsync(ADVANCE_MS * 2);
    expect(open(2)).toBe(true);
    await user.click(box().getAllByRole('tab')[0]);
    await vi.advanceTimersByTimeAsync(ADVANCE_MS * 2);
    expect(open(0)).toBe(true);
  });

  test('typing right after a pick keeps the owner on that question', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'], shouldAdvanceTime: true });
    onTestFinished(() => vi.useRealTimers());
    seedForm();
    const { user } = await openTask('t2');
    await user.click(box().getByRole('radio', { name: 'Merge main into the branch' }));
    await user.type(composer(), 'Squash first');
    await vi.advanceTimersByTimeAsync(ADVANCE_MS * 2);
    expect(open(0)).toBe(true);
    expect(composer().value).toBe('Squash first');
  });

  test('keys still choose right after another question opens', async () => {
    seedForm();
    const { user } = await openTask('t2');
    await user.click(box().getAllByRole('tab')[1]);
    box().getByRole('radio', { name: 'staging (Recommended)' }).focus();
    await user.keyboard('{ArrowDown}');
    expect(box().getByRole('radio', { name: 'production' }).getAttribute('aria-checked')).toBe('true');
  });

  test('a click ignored after a question opens never makes the next click a double click that sends', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'], shouldAdvanceTime: true });
    onTestFinished(() => vi.useRealTimers());
    seedForm();
    const { user, mock } = await openTask('t2');
    // Every question opened, so a real double click would send the form.
    await user.click(box().getAllByRole('tab')[2]);
    await user.click(box().getAllByRole('tab')[1]);
    const row = () => box().getByRole('radio', { name: 'production' }).closest('label')!;
    fireEvent.click(row(), { detail: 1 });
    expect(box().getByRole('radio', { name: 'production' }).getAttribute('aria-checked')).toBe('false');
    await vi.advanceTimersByTimeAsync(LATE_CLICK_MS);
    fireEvent.click(row(), { detail: 2 });
    fireEvent.dblClick(row());
    await vi.advanceTimersByTimeAsync(ADVANCE_MS);
    expect(mock.received).toEqual([]);
    expect(box().getAllByRole('tab')).toHaveLength(3);
  });

  test('the open question keeps its typed text across a task switch', async () => {
    seedForm();
    const { user } = await openTask('t2');
    await user.click(box().getAllByRole('tab')[2]);
    await user.type(composer(), 'Mention the rollout');
    await switchTo('t4', 'Bump GitHub Actions pins');
    await switchTo('t2', 'Explain how the CPR probe decides the glyph set');
    await waitFor(() => expect(open(2)).toBe(true));
    expect(composer().value).toBe('Mention the rollout');
    expect(tabNames()[2]).toBe('Notes, answered');
  });
});

test("another MCP server's form starts with nothing picked, even an option it marks (Recommended)", async () => {
  const state = data.seed();
  state.tasks.find((t) => t.id === 't17')!.interactions[0].elicitation = { mode: 'form', source: 'deploy-server' };
  const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
  onTestFinished(() => seed.mockRestore());
  await openTask('t17');
  expect(box().getByRole('radio', { name: 'pnpm (Recommended)' }).getAttribute('aria-checked')).toBe('false');
});
