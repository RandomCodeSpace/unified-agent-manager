import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { UamApp } from '@uam/ui';
import { api, newRequestId } from '../../src/api';
import { Picker } from '../../src/components/composer/Picker';
import * as mockData from '../../src/mock/data';
import { install } from '../../src/mock/install';
import { choose, composer, fill, log, openMenu, openTask, renderApp, withUam } from './render';

const box = () => within(composer().form!);
const sendButton = (name: string | RegExp) => box().getByRole('button', { name });

describe('settings in the toolbar', () => {
  test('the model picker, Attach and Send stay inside the composer form', async () => {
    await openTask('t3');
    const model = await screen.findByRole('button', { name: /^Model: Fusion/ });
    const form = document.getElementById('composer-text')!.closest('form')!;
    expect(model.closest('form')).toBe(form);
    expect(within(form).getByRole('button', { name: /^Attach files/ })).toBeTruthy();
    expect(within(form).getByRole('button', { name: /^Send/ })).toBeTruthy();
  });

  test('the model menu counts the models hidden in Settings and its last row opens Settings on Models', async () => {
    const state = mockData.seed();
    state.settings.hidden_models = { copilot: ['gpt-5-mini'] };
    vi.spyOn(mockData, 'seed').mockReturnValue(state);
    onTestFinished(() => vi.restoreAllMocks());
    const { user } = await openTask('t3');
    const menu = await openMenu(user, /^Model: Fusion/);
    expect(menu.queryByRole('menuitemradio', { name: /GPT-5 mini/ })).toBeNull();
    await user.click(menu.getByRole('menuitem', { name: '1 hidden model · Manage' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeTruthy();
    expect(
      within(screen.getByRole('navigation', { name: 'Settings sections' }))
        .getByRole('button', { name: 'Models', exact: true })
        .getAttribute('aria-current'),
    ).toBe('page');
  });

  test('choosing a model on an idle task saves it on the task', async () => {
    const { user } = await openTask('t3');
    await choose(user, 'Model: Fusion', /GPT-5 mini/);
    expect(await screen.findByRole('button', { name: 'Model: GPT-5 mini' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Effort and context size: Default' })).toBeTruthy();
  });

  test("a Fusion level the plan lacks shows in the effort menu, off, with GitHub's reason", async () => {
    const { user } = await openTask('t3');
    const menu = await openMenu(user, /^Effort and context size: Default/);
    const max = await menu.findByRole('menuitemradio', { name: /^Max/ });
    expect(max.getAttribute('aria-disabled')).toBe('true');
    expect(max.textContent).toContain('Upgrade your Copilot plan to use this preference.');
    expect(menu.getByRole('menuitemradio', { name: /^High/ }).getAttribute('aria-disabled')).not.toBe('true');
  });

  test('on a running task a new model is a draft setting for the next turn', async () => {
    const { user, mock } = await openTask('t1');
    await choose(user, 'Model: Fusion', /Claude Haiku 4\.5/);
    expect(await screen.findByText(/Draft settings apply when its next turn starts\./)).toBeTruthy();
    expect(screen.getByText(/Send now keeps the current turn’s settings\./)).toBeTruthy();
    // A steer is impossible: Enter queues, and Send now stays in place, dimmed, its name saying why.
    expect(composer().placeholder).toBe('Send after this turn, or now to guide it…');
    await fill(user, composer(), 'next');
    const now = box().getByRole('button', { name: /^Send now\. .*Send now keeps the current turn’s settings\./ });
    expect(now.getAttribute('aria-disabled')).toBe('true');
    expect(now.hasAttribute('aria-keyshortcuts')).toBe(false);
    await user.click(now);
    expect(mock.received.filter((r) => r.route === 'prompt')).toEqual([]);
    expect(box().getByRole('button', { name: 'Queue' }).getAttribute('aria-keyshortcuts')).toBe('Enter');
    await user.click(composer());
    await user.keyboard('{Enter}');
    expect(await screen.findByText('2 waiting')).toBeTruthy();
    expect(mock.received.filter((r) => r.route === 'prompt').map((r) => r.body.mode)).toEqual(['queue']);
    // Queued with its settings, the draft settings are spent.
    await waitFor(() => expect(screen.queryByText(/Draft settings apply/)).toBeNull());
  });

  test('a waiting message and the current model notice say Long context once, and Default context in full', async () => {
    const state = mockData.seed();
    const task = state.tasks.find((t) => t.id === 't1')!;
    task.context_size = 'long_context';
    task.queue = [
      { ...task.queue![0], settings: { model: 'gpt-5-mini', effort: 'high', context_size: 'long_context' } },
      {
        ...task.queue![0],
        request_id: 'q-seed-2',
        settings: { model: 'gpt-5-mini', effort: 'high', context_size: 'default' },
      },
    ];
    task.queued = 2;
    vi.spyOn(mockData, 'seed').mockReturnValue(state);
    onTestFinished(() => vi.restoreAllMocks());
    const { user } = await openTask('t1');
    await user.click(await screen.findByRole('button', { name: '2 waiting', expanded: false }));
    expect(await screen.findByText('GPT-5 mini · High effort · Long context')).toBeTruthy();
    expect(screen.getByText('GPT-5 mini · High effort · Default context')).toBeTruthy();
    await choose(user, 'Model: Fusion', /Claude Haiku 4\.5/);
    const notice = await screen.findByText(/Draft settings apply when its next turn starts\./);
    expect(notice.textContent).toContain('· Long context. Draft settings');
    expect(document.body.textContent).not.toContain('Long context context');
  });

  test('effort and context size come from the chosen model', async () => {
    const { user } = await openTask('t2');
    await choose(user, /^Effort and context size: Default · 200K/, 'High');
    expect(await screen.findByRole('button', { name: /^Effort and context size: High · 200K/ })).toBeTruthy();
    await choose(user, /^Effort and context size: High/, /Long context · 1M/);
    expect(await screen.findByRole('button', { name: /^Effort and context size: High · 1M/ })).toBeTruthy();
  });

  test('a thread can reset an effort its custom model no longer offers', async () => {
    const state = mockData.seed();
    const task = state.tasks.find((t) => t.id === 't3')!;
    task.model = 'openrouter/qwen/qwen3-coder';
    task.effort = 'high';
    vi.spyOn(mockData, 'seed').mockReturnValue(state);
    onTestFinished(() => vi.restoreAllMocks());
    const { user } = await openTask('t3');
    await choose(user, /^Effort and context size: High/, 'Default');
    expect(await screen.findByRole('button', { name: /^Effort and context size: Default/ })).toBeTruthy();
  });

  test('Yolo with Autopilot is confirmed before it applies', async () => {
    const { user } = await openTask('t1');
    const safe = await openMenu(user, 'Permissions and execution: Safe · Interactive');
    const allowAll = await safe.findByRole('menuitemradio', { name: /^Allow all/ });
    expect(allowAll.textContent).toContain('It starts a new thread only at your request. Spending limits still apply.');
    await user.click(allowAll);
    expect(
      await screen.findByRole('button', { name: 'Permissions and execution: Allow all · Interactive' }),
    ).toBeTruthy();
    // A choice closes the menu, as the Model menu does: it no longer covers the conversation.
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    const menu = await openMenu(user, 'Permissions and execution: Allow all · Interactive');
    const autopilot = await menu.findByRole('menuitemradio', { name: /^Autopilot/ });
    // The execution controls wait for the command list that carries /autopilot.
    await waitFor(() => expect(autopilot.hasAttribute('aria-disabled')).toBe(false));
    await user.click(autopilot);
    const confirm = await screen.findByRole('alertdialog', { name: 'Switch to Allow all with Autopilot?' });
    await user.click(within(confirm).getByRole('button', { name: 'Switch' }));
    expect(
      await screen.findByRole('button', { name: 'Permissions and execution: Allow all · Autopilot' }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Stop autopilot' })).toBeTruthy();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  test('a read-only task is one row: its state, why nothing can change, and its model and mode as text, not pickers', async () => {
    renderApp('#task=t12');
    expect(await screen.findByText('This thread is read-only.')).toBeTruthy();
    // The values replace the skeleton once /api/meta answers, which can be after the snapshot.
    const values = await screen.findByRole('button', {
      name: 'Model: Fusion. Effort and context size: Default. Permissions and execution: Safe. This thread is read-only.',
    });
    expect(values.textContent).toBe('Fusion · Default · Safe');
    const row = values.closest('[data-fold]')!;
    expect(row.textContent).toMatch(/^ArchivedUnarchiveThis thread is read-only\./);
    expect(within(row as HTMLElement).queryByRole('button', { name: 'Reopen' })).toBeNull();
    for (const id of ['composer-model', 'composer-effort-context', 'composer-mode', 'composer-text'])
      expect(document.getElementById(id)).toBeNull();
    expect(row.querySelector('[aria-disabled="true"], :disabled')).toBeNull();
  });

  test("an archived thread's bar unarchives it in one press, as a settled one's Reopen", async () => {
    const { user } = renderApp('#task=t12');
    expect(await screen.findByText('This thread is read-only.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Unarchive' }));
    await waitFor(() => expect(screen.queryByText('This thread is read-only.')).toBeNull());
    expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveProperty('disabled', false);
  });

  test("while the catalogs load, the pickers' slot keeps their height: one bar with the Loading line over it", async () => {
    // The snapshot lands first and /api/meta waits, as it can on the service.
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    history.replaceState(null, '', '/#task=t3');
    install();
    const mocked = window.fetch;
    window.fetch = async (input, init) => {
      if (String(input).includes('/api/meta')) await held;
      return mocked(input, init);
    };
    render(<UamApp />);
    const line = (await screen.findByText('Loading the model catalog…')).closest('output')!;
    // Out of the flow over a bar in the pickers' 28px height (css.test.ts), so the row, and the composer, do not move when they land.
    expect(line.parentElement!.firstElementChild!.getAttribute('aria-hidden')).toBe('true');
    release();
    expect(await screen.findByRole('button', { name: /^Model: Fusion/ })).toBeTruthy();
    expect(screen.queryByText('Loading the model catalog…')).toBeNull();
  });

  test('a narrow toolbar folds the lower-priority labels first and keeps the model and the actions', async () => {
    // The environment has no layout: the row overflows until it carries four folds.
    const proto = HTMLElement.prototype;
    const saved = {
      scroll: Object.getOwnPropertyDescriptor(proto, 'scrollWidth'),
      client: Object.getOwnPropertyDescriptor(proto, 'clientWidth'),
    };
    const folds = (el: HTMLElement) => (el.dataset.fold ? el.dataset.fold.split(' ').length : 0);
    Object.defineProperty(proto, 'scrollWidth', {
      configurable: true,
      get(this: HTMLElement) {
        if (!this.hasAttribute('data-fold')) return 0;
        return folds(this) < 4 ? 500 : 400;
      },
    });
    Object.defineProperty(proto, 'clientWidth', {
      configurable: true,
      get(this: HTMLElement) {
        return this.hasAttribute('data-fold') ? 400 : 0;
      },
    });
    try {
      await openTask('t1');
      const model = await screen.findByRole('button', { name: /^Model: Fusion/ });
      const row = model.parentElement!;
      await waitFor(() => expect(row.dataset.fold).toBe('execution tuning permissions more'));
      // Each control names the fold that shortens it (css.test.ts holds which): the mode loses its execution word, then its label;
      // effort and context its label; both move into More; the model's name goes last and may truncate only to a few letters.
      const mode = document.getElementById('composer-mode')!;
      expect(within(mode).getByText('· Interactive', { exact: false })).toBeTruthy();
      expect(within(document.getElementById('composer-effort-context')!).getByText('Default')).toBeTruthy();
      expect(document.getElementById('composer-more')).toBeTruthy();
      expect(within(model).getByText('Fusion').hasAttribute('data-squeeze')).toBe(true);
      // The worded actions take the Button corners; Stop, an icon alone, stays a circle.
      expect(screen.getByRole('button', { name: 'Send now' }).classList.contains('rounded-full')).toBe(false);
      expect(screen.getByRole('button', { name: 'Queue' }).classList.contains('rounded-full')).toBe(false);
      expect(screen.getByRole('button', { name: 'Stop turn' }).classList.contains('rounded-full')).toBe(true);
    } finally {
      Object.defineProperty(proto, 'scrollWidth', saved.scroll ?? { configurable: true, value: 0 });
      Object.defineProperty(proto, 'clientWidth', saved.client ?? { configurable: true, value: 0 });
    }
  });
});

describe('attachments', () => {
  const png = () =>
    new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])], 'shot.png', {
      type: 'image/png',
    });

  test('an attached file uploads, shows as a chip and goes with the message', async () => {
    const { user } = await openTask('t3');
    const input = document.querySelector<HTMLInputElement>('form input[type="file"]')!;
    await user.upload(input, new File(['hello from a log\n'], 'build.log', { type: 'text/plain' }));
    const remove = await box().findByRole('button', { name: 'Remove build.log' });
    // An upload in flight, with no text yet, is not a message.
    expect(
      (await box().findByRole('button', { name: 'Send. Wait for the upload to finish' })).getAttribute('aria-disabled'),
    ).toBe('true');
    await fill(user, composer(), 'See the log');
    await waitFor(() => expect(sendButton('Send').getAttribute('aria-disabled')).toBeNull(), { timeout: 3000 });
    expect(remove).toBeTruthy();
    await user.keyboard('{Enter}');
    expect(await log().findByText('See the log')).toBeTruthy();
    await waitFor(() => expect(box().queryByRole('button', { name: 'Remove build.log' })).toBeNull());
  });

  test('an attachment alone is a message: Enter sends it without the blanks typed, and the transcript shows its chip', async () => {
    const { user, mock } = await openTask('t3');
    expect(sendButton('Send').getAttribute('aria-disabled')).toBe('true');
    await user.type(composer(), '  ');
    expect(sendButton('Send').getAttribute('aria-disabled')).toBe('true');
    const input = document.querySelector<HTMLInputElement>('form input[type="file"]')!;
    await user.upload(input, new File(['hello from a log\n'], 'build.log', { type: 'text/plain' }));
    await waitFor(() => expect(sendButton('Send').getAttribute('aria-disabled')).toBeNull(), { timeout: 3000 });
    await user.click(composer());
    await user.keyboard('{Enter}');
    await waitFor(() => expect(box().queryByRole('button', { name: 'Remove build.log' })).toBeNull());
    const sent = mock.received.filter((r) => r.route === 'prompt');
    expect(sent).toHaveLength(1);
    expect(sent[0].body.text).toBe('');
    expect(sent[0].body.attachments).toHaveLength(1);
    // Chips only: no text, and no Copy for text it does not have.
    const bubble = (await log().findByTitle('Open build.log')).closest<HTMLElement>('[data-history-anchor]')!;
    expect(bubble.textContent).toMatch(/^You: build\.log17 B/);
    // Its foot still has Edit, the only way to send it again changed.
    expect(within(bubble).getByRole('button', { name: /^Edit message/ })).toBeTruthy();
    expect(within(bubble).queryByRole('button', { name: 'Copy message' })).toBeNull();
    await waitFor(() => expect(composer().value).toBe(''));
  });

  test('an attachment alone steers a running turn with Enter', async () => {
    const { user, mock } = await openTask('t1');
    const input = document.querySelector<HTMLInputElement>('form input[type="file"]')!;
    await user.upload(input, new File(['hello from a log\n'], 'build.log', { type: 'text/plain' }));
    await waitFor(() => expect(sendButton('Send now').getAttribute('aria-disabled')).toBeNull(), { timeout: 3000 });
    await user.click(composer());
    await user.keyboard('{Enter}');
    await waitFor(() => expect(box().queryByRole('button', { name: 'Remove build.log' })).toBeNull());
    const sent = mock.received.filter((r) => r.route === 'prompt');
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toMatchObject({ text: '', mode: 'steer' });
    expect(sent[0].body.attachments).toHaveLength(1);
    expect(await log().findByTitle('Open build.log')).toBeTruthy();
  });

  test('an attachment alone queues with its name as the label', async () => {
    const { user } = await openTask('t1');
    const input = document.querySelector<HTMLInputElement>('form input[type="file"]')!;
    await user.upload(input, new File(['hello from a log\n'], 'build.log', { type: 'text/plain' }));
    await waitFor(() => expect(sendButton('Send now').getAttribute('aria-disabled')).toBeNull(), { timeout: 3000 });
    await user.click(composer());
    await user.keyboard('{Control>}{Enter}{/Control}');
    await user.click(await screen.findByRole('button', { name: '2 waiting' }));
    await user.click(screen.getByRole('button', { name: 'Cancel waiting message: build.log' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Cancel this waiting message?' });
    expect(within(dialog).getByText('It will not be sent; nothing else changes.')).toBeTruthy();
    expect(within(dialog).getByText('build.log')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel message' }));
    expect(await screen.findByText('1 waiting')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Edit waiting message: Then describe/ })).toBeTruthy();
  });

  test('after a stopped attachment-only turn, Resend puts its upload back', async () => {
    const { user } = await openTask('t3');
    const input = document.querySelector<HTMLInputElement>('form input[type="file"]')!;
    await user.upload(input, new File(['hello from a log\n'], 'build.log', { type: 'text/plain' }));
    await waitFor(() => expect(sendButton('Send').getAttribute('aria-disabled')).toBeNull(), { timeout: 3000 });
    await user.click(composer());
    await user.keyboard('{Enter}');
    await user.click(await screen.findByRole('button', { name: 'Stop turn' }));
    expect(await log().findByText('Turn stopped.')).toBeTruthy();
    await user.click(await screen.findByRole('button', { name: 'Resend last prompt' }));
    expect(await screen.findByRole('button', { name: 'Remove build.log' })).toBeTruthy();
    expect(composer().value).toBe('');
    expect(sendButton('Send').getAttribute('aria-disabled')).toBeNull();
  });

  test('Resend puts back only the uploads still stored', async () => {
    const { user } = await openTask('t5');
    expect(await log().findByText('old-notes.txt')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Resend last prompt' }));
    expect(await screen.findByRole('button', { name: 'Remove tmux-pane.png' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Remove old-notes.txt' })).toBeNull();
    expect(composer().value).toBe('');
    expect(sendButton('Send').getAttribute('aria-disabled')).toBeNull();
  });

  test('a message of only file references reads "No text", and Resend offers no older prompt', async () => {
    const { user } = await openTask('t3');
    await api.prompt('t3', '', newRequestId(), 'send', { files: ['internal/vterm/redraw_test.go'] });
    expect(await log().findByText('No text')).toBeTruthy();
    await user.click(await screen.findByRole('button', { name: 'Stop turn' }));
    expect(await log().findByText('Turn stopped.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Resend last prompt' })).toBeNull();
  });

  test('a paste over 8 KiB becomes a text attachment; a shorter one stays text', async () => {
    const { user, mock } = await openTask('t3');
    await user.click(composer());
    await user.paste('short note');
    expect(composer().value).toBe('short note');
    expect(screen.queryByRole('button', { name: 'Remove pasted-text.txt' })).toBeNull();
    await user.paste('a log line\n'.repeat(900));
    expect(await screen.findByRole('button', { name: 'Remove pasted-text.txt' })).toBeTruthy();
    expect(composer().value).toBe('short note');
    await waitFor(() => expect(sendButton('Send').getAttribute('aria-disabled')).toBeNull(), { timeout: 3000 });
    await user.keyboard('{Enter}');
    await waitFor(() => expect(mock.received.filter((r) => r.route === 'prompt')).toHaveLength(1));
    const sent = mock.received.filter((r) => r.route === 'prompt')[0];
    expect(sent.body.text).toBe('short note');
    expect(sent.body.attachments).toHaveLength(1);
    expect(await log().findByTitle('Open pasted-text.txt')).toBeTruthy();
  });

  test('Keep as text puts a long paste back in the message', async () => {
    const { user } = await openTask('t3');
    const long = 'a log line\n'.repeat(900);
    await user.click(composer());
    await user.paste(long);
    await user.click(await screen.findByRole('button', { name: 'Keep pasted-text.txt as text' }));
    expect(screen.queryByRole('button', { name: 'Remove pasted-text.txt' })).toBeNull();
    expect(composer().value).toBe(long);
  });

  test('long typed text stays text', async () => {
    await openTask('t3');
    const long = 'a log line\n'.repeat(900);
    fireEvent.change(composer(), { target: { value: long } });
    expect(composer().value).toBe(long);
    expect(screen.queryByRole('button', { name: 'Remove pasted-text.txt' })).toBeNull();
  });

  test('a paste with text beside its files keeps the text and attaches only the files', async () => {
    await openTask('t3');
    const clip = (types: string[]) => ({
      clipboardData: {
        files: [png()],
        types,
        getData: (t: string) => (t === 'text/plain' ? 'A1\tB1' : ''),
      },
    });
    // A spreadsheet range: the browser pastes its text; only the image becomes a chip.
    expect(fireEvent.paste(composer(), clip(['text/plain', 'Files']))).toBe(true);
    expect(await box().findByRole('button', { name: 'Remove shot.png' })).toBeTruthy();
    // A copied image alone has no text to paste.
    expect(fireEvent.paste(composer(), clip(['Files']))).toBe(false);
  });

  test('choosing a model that refuses a finished image blocks Send with its reason and keeps the chip', async () => {
    const { user } = await openTask('t3');
    const input = document.querySelector<HTMLInputElement>('form input[type="file"]')!;
    await user.upload(input, png());
    await waitFor(() => expect(sendButton('Send').getAttribute('aria-disabled')).toBeNull(), { timeout: 3000 });
    await choose(user, /^Model: /, /Kimi K3/);
    const send = await box().findByRole('button', { name: 'Send. Kimi K3 does not accept images' });
    expect(send.getAttribute('aria-disabled')).toBe('true');
    expect(box().getByRole('button', { name: 'Remove shot.png' })).toBeTruthy();
  });

  test('a model without image input refuses an image before it uploads', async () => {
    const { user } = await openTask('t9');
    const input = document.querySelector<HTMLInputElement>('form input[type="file"]')!;
    await user.upload(input, png());
    expect(await screen.findByText(/Kimi K3 does not accept images/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Remove the attachment that was refused/ })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Remove shot.png' }));
    expect(screen.queryByText(/does not accept images/i)).toBeNull();
  });
});

describe('background tasks', () => {
  test('a running background shell can be stopped after confirming', async () => {
    const { user } = await openTask('t1');
    await user.click(screen.getByRole('button', { name: 'Background tasks: 1 running' }));
    const dialog = await screen.findByRole('dialog', { name: 'Background tasks' });
    expect(within(dialog).getByText('Repeat the redraw tests')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Stop background task: Repeat the redraw tests' }));
    const confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', { name: /Stop/ }));
    // The reader stays open on the list, its head saying none runs; Esc closes it and hands focus back to the chip.
    await within(dialog).findByText('0 running');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(document.querySelector('[role="dialog"][aria-label="Background tasks"]')).toBeNull());
    // The chip counts running shells, as its name says: with none running it shows the glyph alone.
    const chip = await screen.findByRole('button', { name: 'Background tasks: 0 running' });
    expect(document.activeElement).toBe(chip);
    expect(chip.textContent).not.toMatch(/\d/);
  });

  test('a refused stop is no longer shown once the shell has ended', async () => {
    const refusal = 'Copilot refused the stop and still lists it as running, so it keeps running until it ends.';
    vi.spyOn(api, 'cancelBackgroundTask').mockRejectedValue(new Error(refusal));
    onTestFinished(() => vi.restoreAllMocks());
    const { user, mock } = await openTask('t1');
    await user.click(screen.getByRole('button', { name: 'Background tasks: 1 running' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Background tasks' }));
    await user.click(dialog.getByRole('button', { name: 'Stop background task: Repeat the redraw tests' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: /Stop/ }));
    expect((await dialog.findByRole('alert')).textContent).toBe(refusal);
    // The shell ends by itself; the service lists it as completed.
    const tasks = mockData.seed().tasks.find((t) => t.id === 't1')!.background_tasks!.tasks;
    mock.broadcast('background_tasks', {
      session_id: 't1',
      background_tasks: { known: true, tasks: tasks.map((t) => ({ ...t, status: 'completed' })) },
    });
    await dialog.findByText('0 running');
    expect(dialog.queryByRole('alert')).toBeNull();
  });

  test('a shell its agent waits on is not a background task: neither counted nor listed', async () => {
    const state = mockData.seed();
    const task = state.tasks.find((t) => t.id === 't1')!;
    task.background_tasks = {
      known: true,
      tasks: [
        ...task.background_tasks!.tasks,
        { id: 'fg-step', description: 'Run the unit tests', command: 'go test ./...', status: 'running', sync: true },
      ],
    };
    vi.spyOn(mockData, 'seed').mockReturnValue(state);
    onTestFinished(() => vi.restoreAllMocks());
    const { user } = await openTask('t1');
    const chip = await screen.findByRole('button', { name: 'Background tasks: 1 running' });
    expect(chip.textContent).toBe('1 shell');
    await user.click(chip);
    const dialog = within(await screen.findByRole('dialog', { name: 'Background tasks' }));
    expect(dialog.getByText('Repeat the redraw tests')).toBeTruthy();
    expect(dialog.queryByText('Run the unit tests')).toBeNull();
    expect(dialog.queryByRole('button', { name: 'Stop background task: Run the unit tests' })).toBeNull();
  });
});

describe('stopping', () => {
  test('Stop says what it ends: the turn with the attached background shells, then the thread’s background work', async () => {
    // Mock t1 runs a turn and has a background shell: once the turn is stopped, the same button stops the rest.
    const { user } = await openTask('t1');
    const stop = await screen.findByRole('button', { name: 'Stop turn' });
    await user.hover(stop);
    expect((await screen.findByRole('tooltip')).textContent).toBe(
      'Stop the turn and the agent’s attached background shells, and hold the waiting messages',
    );
    await user.click(stop);
    const rest = await screen.findByRole('button', { name: 'Stop thread' });
    await user.unhover(rest);
    await user.hover(rest);
    await waitFor(() =>
      expect(screen.getByRole('tooltip').textContent).toBe(
        'Stop this thread’s background work and the threads it started',
      ),
    );
  });

  test('a shell the provider refused to stop is listed, not counted, and has no Stop', async () => {
    const state = mockData.seed();
    const task = state.tasks.find((t) => t.id === 't1')!;
    task.background_tasks = {
      known: true,
      tasks: task.background_tasks!.tasks.map((t) => (t.id === 'bg-watch' ? { ...t, stop_refused: true } : t)),
    };
    vi.spyOn(mockData, 'seed').mockReturnValue(state);
    onTestFinished(() => vi.restoreAllMocks());
    const { user } = await openTask('t1');
    await user.click(await screen.findByRole('button', { name: 'Background tasks: 0 running · 1 UAM cannot stop' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Background tasks' }));
    expect(
      dialog.getByText(
        withUam('UAM cannot stop this shell: Copilot refused the stop. It runs until it ends by itself.'),
      ),
    ).toBeTruthy();
    expect(dialog.queryByRole('button', { name: /Stop background task/ })).toBeNull();
  });
});

describe('composer menus and notices', () => {
  test('a menu of choices opens on the current choice, headed by the provider, so Enter keeps the setting', async () => {
    const { user } = await openTask('t2');
    const model = await screen.findByRole('button', { name: /^Model: Claude Haiku 4\.5/ });
    model.focus();
    await user.keyboard('{Enter}');
    const menu = within(await screen.findByRole('menu'));
    expect(menu.getByText('GitHub Copilot')).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-checked')).toBe('true'));
    expect(document.activeElement?.textContent).toMatch(/^Claude Haiku 4\.5/);
    expect(document.activeElement?.hasAttribute('data-highlighted')).toBe(true);
  });

  test('the model menu lines prices up in columns under one unit, says when one is unknown, and leads with the new-thread default', async () => {
    vi.restoreAllMocks();
    const state = mockData.seed();
    const copilot = state.meta.providers.find((p) => p.name === 'copilot')!;
    const auto = copilot.models!.find((m) => m.id === 'auto')!;
    auto.discount_percent = 10;
    auto.fusion_promos = [
      { effort: 'fusion-standard', default: true, discount_percent: 30, ends_at: '2099-01-01T00:00:00Z' },
    ];
    state.tasks.find((t) => t.id === 't3')!.last_model = 'gpt-5-mini';
    copilot.models = copilot.models!.map((m) =>
      m.id === 'claude-haiku-4.5'
        ? { ...m, prices: { input: 1, output: 5 } }
        : m.id === 'gpt-5-mini'
          ? // Priced per 100K tokens: the column reads it per 1M, as every other row.
            { ...m, prices: { input: 0.25, output: 2, batch_size: 100_000 } }
          : m,
    );
    vi.spyOn(mockData, 'seed').mockReturnValue(state);
    onTestFinished(() => vi.restoreAllMocks());
    const { user } = await openTask('t3');
    await user.click(await screen.findByRole('button', { name: 'Model: Fusion' }));
    const menu = within(await screen.findByRole('menu'));
    // The unit once, above Model, Input and Output.
    expect(menu.getAllByText('AI credits per 1M tokens')).toHaveLength(1);
    expect(menu.getByText('Input')).toBeTruthy();
    expect(menu.getByText('Output')).toBeTruthy();
    const rows = menu.getAllByRole('menuitemradio');
    // The model new threads start on (Settings, New threads) is the favourite: first, starred and said so.
    expect(rows[0].textContent).toMatch(/^Claude Haiku 4\.5/);
    expect(rows[0].textContent).toContain('Default for new threads');
    expect(rows[0].textContent).toContain('Input 1, output 5 AI credits per 1M tokens');
    const mini = rows.find((r) => r.textContent?.startsWith('GPT-5 mini'))!;
    expect(mini.textContent).toContain('Input 2.5, output 20 AI credits per 1M tokens');
    const fusion = rows.find((r) => r.textContent?.startsWith('Fusion'))!;
    expect(fusion.textContent).toContain('Varies by model');
    expect(fusion.textContent).toContain('30% off usage through Dec 31, 2098');
    expect(fusion.textContent).toContain('Example · GPT-5 mini · 1.75 in / 14 out after discount');
    expect(fusion.textContent).not.toContain('10% off');
    expect(fusion.textContent).not.toContain('Estimate');
    expect(menu.getAllByText('Unknown').length).toBeGreaterThan(0);
    expect(fusion.textContent).not.toContain('Default for new threads');
    // A custom provider bills on its own: its row has no AI credit cells or notes.
    const custom = rows.find((r) => r.textContent?.startsWith('Qwen3 Coder'))!;
    expect(custom.textContent).toBe('Qwen3 Coder');
    expect(custom.querySelector('.sr-only')).toBeNull();
  });

  test('a model choice closes the menu and leaves focus on the same picker while it saves', async () => {
    const { user } = await openTask('t3');
    const model = await screen.findByRole('button', { name: 'Model: Fusion' });
    await user.click(model);
    await user.click(within(await screen.findByRole('menu')).getByRole('menuitemradio', { name: /GPT-5 mini/ }));
    await waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
    expect(await screen.findByRole('button', { name: 'Model: GPT-5 mini' })).toBe(model);
    expect(document.activeElement).toBe(model);
  });

  test('on a phone the model choices are a bottom sheet, as the other toolbar readers, opened on the current choice', async () => {
    const width = window.innerWidth;
    onTestFinished(() => {
      window.innerWidth = width;
    });
    window.innerWidth = 390;
    const { user } = await openTask('t3');
    const model = await screen.findByRole('button', { name: 'Model: Fusion' });
    expect(model.getAttribute('aria-haspopup')).toBe('dialog');
    await user.click(model);
    const sheet = within(await screen.findByRole('dialog', { name: 'Model' }));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(sheet.getByText('GitHub Copilot')).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-checked')).toBe('true'));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(document.querySelector('[role="dialog"][aria-label="Model"]')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(model));
    // A choice saves and closes the sheet, as it closes the menu.
    await user.click(model);
    await user.click(
      within(await screen.findByRole('dialog', { name: 'Model' })).getByRole('radio', { name: /GPT-5 mini/ }),
    );
    expect(await screen.findByRole('button', { name: 'Model: GPT-5 mini' })).toBeTruthy();
    expect(document.querySelector('[role="dialog"][aria-label="Model"]')).toBeNull();
  });

  test('choices that all have a group show no empty heading, and the price columns head the first group, in the menu and on a phone', async () => {
    const picker = () => (
      <Picker
        id="picker"
        icon={null}
        label="Model"
        heading="GitHub Copilot"
        value="mock/m1"
        display="m1"
        choices={[{ value: 'mock/m1', label: 'm1', group: 'mock' }]}
        disabled={false}
        columns={<span>Price columns</span>}
        onChange={() => {}}
      />
    );
    const user = userEvent.setup();
    const desktop = render(picker());
    await user.click(screen.getByRole('button', { name: 'Model: m1' }));
    const menu = within(await screen.findByRole('menu'));
    expect(menu.getByText('mock')).toBeTruthy();
    expect(menu.getByRole('menuitemradio', { name: 'm1' })).toBeTruthy();
    expect(menu.queryByText('GitHub Copilot')).toBeNull();
    expect(menu.getByText('Price columns')).toBeTruthy();
    desktop.unmount();

    const width = window.innerWidth;
    onTestFinished(() => {
      window.innerWidth = width;
    });
    window.innerWidth = 390;
    render(picker());
    await user.click(screen.getByRole('button', { name: 'Model: m1' }));
    const sheet = within(await screen.findByRole('dialog', { name: 'Model' }));
    expect(sheet.getByText('mock')).toBeTruthy();
    expect(sheet.getByRole('radio', { name: 'm1' })).toBeTruthy();
    expect(sheet.queryByText('GitHub Copilot')).toBeNull();
    expect(sheet.getByText('Price columns')).toBeTruthy();
  });

  test('the toolbar has no empty Tools menu and Attach has a clean name', async () => {
    await openTask('t4');
    expect(screen.queryByRole('button', { name: 'Tools' })).toBeNull();
    expect(screen.getByRole('button', { name: /^Attach files/ }).getAttribute('aria-label')).not.toMatch(/\.$/);
  });

  test('a settled task is one row with Reopen, working Tools and no disabled pickers; Reopen brings the text field back, focused', async () => {
    const { user } = renderApp('#task=t11');
    const reopen = await screen.findByRole('button', { name: 'Reopen' });
    const row = reopen.closest('[data-fold]') as HTMLElement;
    expect(row.textContent).toMatch(/^SettledReopen/);
    // The model and mode are text; Tools is the live control, and the branch sits on the same row.
    expect(
      (await within(row).findByRole('button', { name: /^Model: Claude Haiku 4\.5\. .*This thread is read-only\.$/ }))
        .textContent,
    ).toBe('Claude Haiku 4.5 · Default · 200K · Safe');
    for (const id of ['composer-model', 'composer-effort-context', 'composer-mode', 'composer-text'])
      expect(document.getElementById(id)).toBeNull();
    expect(row.querySelector('[aria-disabled="true"], :disabled')).toBeNull();
    expect(row.querySelector('[data-composer-foot] [data-place]')).not.toBeNull();
    await user.click(within(row).getByRole('button', { name: /^Tools/ }));
    expect(await screen.findByRole('dialog', { name: 'Tools' })).toBeTruthy();
    await user.keyboard('{Escape}');
    await user.click(reopen);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Reopen' })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(composer()));
  });
});

describe('changing the execution mode', () => {
  test('keeps the conversation where the reader is: older pages read stay', async () => {
    const original = mockData.seed;
    const seed = vi.spyOn(mockData, 'seed').mockImplementation(() => {
      const state = original();
      const task = mockData.perfTask(state.projects.find((p) => p.id === 'p1')!.dir, 100);
      state.tasks.push(
        Object.assign(task, {
          open: true,
          execution: { known: true, mode: 'interactive' },
          capabilities: { ...task.capabilities, execution_modes: true },
        }),
      );
      return state;
    });
    onTestFinished(() => seed.mockRestore());
    const { user } = await openTask('t-perf');
    const oldest = () => log().queryAllByText(/^Package 1: removed/).length > 0;
    expect(oldest()).toBe(false);
    fireEvent.wheel(screen.getByRole('region', { name: 'Conversation' }), { deltaY: -100 });
    await waitFor(() => expect(oldest()).toBe(true));
    // The service's detail reply carries its newest seq, past this Thread's frames once anything else has happened.
    const fetched = window.fetch;
    const fetch = vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
      const res = await fetched(input, init);
      if (!/\/api\/sessions\/t-perf(\?|$)/.test(String(input)) || (init?.method ?? 'GET') !== 'GET') return res;
      return new Response(JSON.stringify({ ...(await res.json()), seq: 1e9 }), {
        headers: { 'Content-Type': 'application/json' },
      });
    });
    onTestFinished(() => fetch.mockRestore());
    const menu = await openMenu(user, 'Permissions and execution: Safe · Interactive');
    const autopilot = await menu.findByRole('menuitemradio', { name: /^Autopilot/ });
    await waitFor(() => expect(autopilot.hasAttribute('aria-disabled')).toBe(false));
    await user.click(autopilot);
    expect(await screen.findByRole('button', { name: 'Permissions and execution: Safe · Autopilot' })).toBeTruthy();
    await waitFor(() =>
      expect(fetch.mock.calls.some(([input]) => /\/api\/sessions\/t-perf(\?|$)/.test(String(input)))).toBe(true),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(oldest()).toBe(true);
  });
});

describe('the permissions picker and the requests it bypasses', () => {
  const grant = (id: string, hint: string, detail: string, time: string) => ({
    id,
    kind: 'permission' as const,
    title: 'Run shell command',
    detail,
    state: 'answered' as const,
    resolution: 'Allow for this session',
    time,
    decided_at: time,
    options: [
      { id: 'approve_once', label: 'Allow once', allow_once: true },
      { id: 'approve_session', label: 'Allow for this session', hint },
      { id: 'reject', label: 'Deny', reject: true },
    ],
  });

  test('Allow all names the waiting request it also allows; the grants list each with Revoke, and Clear all drops them', async () => {
    const state = mockData.seed();
    const task = state.tasks.find((t) => t.id === 't6')!;
    task.open = true;
    const waiting = task.interactions[0];
    waiting.options = [
      { id: 'once', label: 'Allow once', allow_once: true },
      { id: 'deny', label: 'Deny', reject: true },
    ];
    const at = new Date(Date.now() - 60_000).toISOString();
    task.interactions = [
      grant('g1', 'Allows every file write without asking until this Copilot session ends.', 'notes.txt\n\ndiff', at),
      grant(
        'g2',
        'Allows every mkdir or touch command without asking until this Copilot session ends.',
        'mkdir -p tmp',
        at,
      ),
      grant('g3', 'Allows every file write without asking until this Copilot session ends.', 'b.txt\n\ndiff', at),
      waiting,
    ];
    const seed = vi.spyOn(mockData, 'seed').mockReturnValue(state);
    onTestFinished(() => seed.mockRestore());
    const { user } = await openTask('t6');
    const menu = await openMenu(user, /^Permissions and execution: Safe · .*2 allowed$/);
    const allowAll = menu.getByRole('menuitemradio', { name: /^Allow all/ });
    expect(allowAll.textContent).toContain('Also allows 1 waiting request');
    expect(allowAll.textContent).toContain('chmod 0644 ~/.config/zsh/aliases.zsh && rm -f ~/.zcompdump*');
    const grants = menu.getByRole('group', { name: 'Allowed for this session' });
    const rows = within(grants).getAllByRole('menuitem', { name: /^Revoke/ });
    expect(rows.map((r) => r.getAttribute('aria-label'))).toEqual([
      'Revoke Every file write. Copilot clears every session grant at once.',
      'Revoke Every mkdir or touch command. Copilot clears every session grant at once.',
    ]);
    expect(rows[0].textContent).toContain('Since notes.txt');
    expect(grants.textContent).toContain('Revoke clears every grant: Copilot cannot drop one alone.');
    await user.click(within(grants).getByRole('menuitem', { name: 'Clear all' }));
    expect(await screen.findByRole('button', { name: /^Permissions and execution: Safe(?!.*allowed)/ })).toBeTruthy();
  });

  test("a grant names a file in the Thread's folder relative to it, a file outside by its whole path and a command as written", async () => {
    const state = mockData.seed();
    const task = state.tasks.find((t) => t.id === 't6')!;
    task.open = true;
    const at = new Date(Date.now() - 60_000).toISOString();
    task.interactions = [
      grant(
        'g1',
        'Allows every file write without asking until this Copilot session ends.',
        `${task.workdir}/zsh/aliases.zsh\n\ndiff`,
        at,
      ),
      grant('g2', 'Allows every file read without asking until this Copilot session ends.', '/etc/hosts', at),
      grant(
        'g3',
        'Allows every python command without asking until this Copilot session ends.',
        `${task.workdir}/.venv/bin/python -m pytest`,
        at,
      ),
    ];
    const seed = vi.spyOn(mockData, 'seed').mockReturnValue(state);
    onTestFinished(() => seed.mockRestore());
    const { user } = await openTask('t6');
    const menu = await openMenu(user, /^Permissions and execution: Safe · .*3 allowed$/);
    const rows = within(menu.getByRole('group', { name: 'Allowed for this session' })).getAllByRole('menuitem', {
      name: /^Revoke/,
    });
    expect(rows[0].textContent).toMatch(/Since zsh\/aliases\.zsh, /);
    expect(rows[1].textContent).toMatch(/Since \/etc\/hosts, /);
    // A command keeps its absolute program path, as on its card.
    expect(rows[2].textContent).toContain(`Since ${task.workdir}/.venv/bin/python -m pytest, `);
  });
});
