import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { UamApp } from '@uam/ui';
import { api, newRequestId } from '../../src/api';
import * as mockData from '../../src/mock/data';
import { install } from '../../src/mock/install';
import { choose, composer, log, openMenu, openTask, renderApp } from './render';

const sendButton = (name: string | RegExp) => screen.getByRole('button', { name });

describe('sending', () => {
  test('Enter sends on an idle task, which has one Send; the composer clears and the task starts working', async () => {
    const { user } = await openTask('t3');
    await user.type(composer(), 'Cover TERM=vt100 too');
    expect(sendButton('Send').getAttribute('aria-disabled')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'After this turn' })).toBeNull();
    await user.keyboard('{Enter}');
    expect(await log().findByText('Cover TERM=vt100 too')).toBeTruthy();
    await waitFor(() => expect(composer().value).toBe(''));
    expect(await screen.findByRole('button', { name: 'Stop turn' })).toBeTruthy();
    await waitFor(() => expect(localStorage.getItem('uam.draft.t3')).toBeNull());
  });

  test('Shift+Enter adds a line instead of sending', async () => {
    const { user } = await openTask('t3');
    await user.type(composer(), 'one{Shift>}{Enter}{/Shift}two');
    expect(composer().value).toBe('one\ntwo');
  });

  test('while a turn runs, Enter steers it and Ctrl+Enter queues a follow-up', async () => {
    const { user } = await openTask('t1');
    expect(composer().placeholder).toBe('Send now to guide this turn, or after it…');
    await user.type(composer(), 'Also check the resize path');
    expect(sendButton('Send now')).toBeTruthy();
    await user.keyboard('{Enter}');
    expect(await log().findByText('Also check the resize path')).toBeTruthy();
    await user.type(composer(), 'Then update the changelog');
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(await screen.findByText('2 waiting')).toBeTruthy();
    expect(screen.getByTitle('Then update the changelog')).toBeTruthy();
  });

  test('while a turn runs, one Send does what Enter does and its menu the other', async () => {
    const { user, mock } = await openTask('t1');
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'After this turn' })).toBeNull();
    await user.type(composer(), 'Steer by button');
    // A glyph only: its name is for screen readers and the tooltip.
    expect(sendButton('Send now').textContent).toBe('');
    await user.click(sendButton('Send now'));
    expect(await log().findByText('Steer by button')).toBeTruthy();
    await user.type(composer(), 'Queue from the menu');
    const menu = await openMenu(user, 'More send options');
    await user.click(menu.getByRole('menuitem', { name: 'After this turn Ctrl+Enter' }));
    expect(await screen.findByText('2 waiting')).toBeTruthy();
    expect(mock.received.filter((r) => r.route === 'prompt').map((r) => r.body.mode)).toEqual(['steer', 'queue']);
    await waitFor(() => expect(document.activeElement).toBe(composer()));
  });

  test('with After this turn as the default, Send and Enter queue, and Ctrl+Enter and the menu steer', async () => {
    const { user, mock } = await openTask('t1');
    await api.updateWebSettings({ send_default: 'queue' });
    expect((await screen.findByRole('button', { name: 'After this turn' })).textContent).toBe('');
    expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull();
    expect(composer().placeholder).toBe('Send after this turn, or now to guide it…');
    await user.type(composer(), 'Queue by Enter');
    await user.keyboard('{Enter}');
    expect(await screen.findByText('2 waiting')).toBeTruthy();
    await user.type(composer(), 'Steer by Ctrl+Enter');
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(await log().findByText('Steer by Ctrl+Enter')).toBeTruthy();
    await user.type(composer(), 'Steer from the menu');
    const menu = await openMenu(user, 'More send options');
    await user.click(menu.getByRole('menuitem', { name: 'Send now Ctrl+Enter' }));
    expect(await log().findByText('Steer from the menu')).toBeTruthy();
    expect(mock.received.filter((r) => r.route === 'prompt').map((r) => r.body.mode)).toEqual(['queue', 'steer', 'steer']);
  });

  test('Stop ends the turn and pauses the queue; Resume sends the queued prompt', async () => {
    const { user } = await openTask('t1');
    await user.click(screen.getByRole('button', { name: 'Stop turn' }));
    expect(await log().findByText('Turn stopped.')).toBeTruthy();
    expect(await screen.findByText('Paused')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(screen.queryByText(/waiting$/)).toBeNull());
    expect(await log().findAllByText(/Then describe the new behaviour/)).not.toHaveLength(0);
  });

  test('Stop says "Stopping…" at once, while the service takes the stop and until the turn ends', async () => {
    await openTask('t1');
    let release = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    const cancel = api.cancel.bind(api);
    const spy = vi.spyOn(api, 'cancel').mockImplementation(async (id) => { await gate; return cancel(id); });
    onTestFinished(() => spy.mockRestore());
    fireEvent.click(screen.getByRole('button', { name: 'Stop turn' }));
    // In the same task as the press, before the service answers.
    expect(screen.getByText('Stopping…')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Stop turn' }).getAttribute('aria-busy')).toBe('true');
    release();
    expect(await log().findByText('Turn stopped.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Stopping…')).toBeNull());
  });

  test('Stop gives focus back to the text box when the turn ends and the button leaves', async () => {
    const { user } = await openTask('t1');
    await user.click(screen.getByRole('button', { name: 'Stop turn' }));
    expect(await log().findByText('Turn stopped.')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(composer()));
  });

  test('Stop gives focus back even when the turn ends before the cancel request answers', async () => {
    const { user } = await openTask('t1');
    let release = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    const cancel = api.cancel.bind(api);
    // The service ends the turn (its events arrive) and only then answers the POST.
    const spy = vi.spyOn(api, 'cancel').mockImplementation(async (id) => { const done = await cancel(id); await gate; return done; });
    onTestFinished(() => spy.mockRestore());
    await user.click(screen.getByRole('button', { name: 'Stop turn' }));
    expect(await log().findByText('Turn stopped.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop turn' })).toBeNull());
    release();
    await waitFor(() => expect(document.activeElement).toBe(composer()));
  });

  test("a turn uam queued itself has no Edit: only the owner's waiting messages are reworded", async () => {
    const state = mockData.seed();
    const task = state.tasks.find((t) => t.id === 't1')!;
    task.queue = [...(task.queue ?? []), { ...task.queue![0], request_id: 'uam-wake-1', text: '[uam] A thread you started ended a turn.' }];
    const spy = vi.spyOn(mockData, 'seed').mockReturnValue(state);
    onTestFinished(() => spy.mockRestore());
    await openTask('t1');
    expect(await screen.findByRole('button', { name: /^Edit waiting message: Then describe/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Cancel waiting message: \[uam\]/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Edit waiting message: \[uam\]/ })).toBeNull();
  });

  test('clearing the queue and cancelling one prompt are confirmed first', async () => {
    const { user } = await openTask('t1');
    await user.click(screen.getByRole('button', { name: /^Cancel waiting message: Then describe/ }));
    const one = await screen.findByRole('alertdialog', { name: 'Cancel this waiting message?' });
    await user.click(within(one).getByRole('button', { name: 'Keep' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(screen.getByText('1 waiting')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    const all = await screen.findByRole('alertdialog', { name: 'Clear the waiting message?' });
    await user.click(within(all).getByRole('button', { name: 'Clear all' }));
    await waitFor(() => expect(screen.queryByText('1 waiting')).toBeNull());
  });

  test('after a failed turn the last prompt can be put back to edit', async () => {
    const { user } = await openTask('t4');
    expect(screen.getByText('Error: provider process exited (code 1).')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Resend last prompt' }));
    expect(composer().value).toBe('Bump every action in .github/workflows to the current release and keep the SHA pins.');
    expect(screen.queryByRole('button', { name: 'Resend last prompt' })).toBeNull();
  });

  test('Up recalls earlier prompts and Escape restores the draft', async () => {
    const { user } = await openTask('t3');
    await user.click(composer());
    await user.keyboard('{ArrowUp}');
    expect(composer().value).toMatch(/^Does it handle `TERM=dumb`\?/);
    await user.keyboard('{ArrowUp}');
    expect(composer().value).toBe('Add a line to `uam doctor` that reports the detected terminal and glyph set.');
    await user.keyboard('{Escape}');
    expect(composer().value).toBe('');
  });

  test('an unsent draft is kept per task across a task switch', async () => {
    const { user } = await openTask('t3');
    await user.type(composer(), 'half a thought');
    await waitFor(() => expect(localStorage.getItem('uam.draft.t3')).toContain('half a thought'));
    history.pushState(null, '', '/#task=t4');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Bump GitHub Actions pins'));
    expect(composer().value).toBe('');
    history.pushState(null, '', '/#task=t3');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await waitFor(() => expect(composer().value).toBe('half a thought'));
    await user.click(screen.getByRole('button', { name: 'Send' }));
  });
});

describe('pickers', () => {
  test('/ lists the commands; picking one runs it', async () => {
    const { user } = await openTask('t3');
    await user.type(composer(), '/');
    const list = within(await screen.findByRole('listbox', { name: 'Commands' }));
    expect(await list.findByRole('option', { name: /^\/review/ })).toBeTruthy();
    expect(list.getByRole('option', { name: /^\/autopilot, aliases \/goal/ })).toBeTruthy();
    await user.type(composer(), 'rev');
    await waitFor(() => expect(list.getAllByRole('option')).toHaveLength(1));
    await user.keyboard('{Enter}');
    expect(composer().value).toBe('/review ');
    expect(sendButton('Run /review')).toBeTruthy();
    await user.keyboard('{Enter}');
    expect(await log().findByText('/review')).toBeTruthy();
  });

  test('a command that cannot run is dimmed and says why', async () => {
    const { user } = await openTask('t3');
    await user.type(composer(), '/share');
    const row = await within(await screen.findByRole('listbox', { name: 'Commands' })).findByRole('option', { name: /^\/share/ });
    expect(row.getAttribute('aria-disabled')).toBe('true');
    expect(await screen.findAllByText('Publishing and remote sessions are not supported by the web client')).not.toHaveLength(0);
  });

  test('a longer command output opens in the side panel, in mono with its lines, not in the composer', async () => {
    const { user } = await openTask('t3');
    await user.type(composer(), '/context');
    await within(await screen.findByRole('listbox', { name: 'Commands' })).findByRole('option', { name: /^\/context/ });
    await user.keyboard('{Enter}');
    expect(composer().value).toBe('/context ');
    await user.keyboard('{Enter}');
    const region = await screen.findByRole('region', { name: 'Output of /context' });
    const out = within(region).getByText(/^Context Usage/);
    expect(out.tagName).toBe('PRE');
    expect(out.textContent?.split('\n')).toHaveLength(4);
    expect(out.textContent).toContain('  · · · · · · · · · ·   ○ System Prompt     9.5k   (7%)');
    expect(screen.queryByText('Command result')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Close command output' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Output of /context' })).toBeNull());
  });

  test('beside the conversation, the output panel keeps composer focus on Esc and gives way to Changes', async () => {
    const happy = (window as unknown as { happyDOM: { setViewport: (v: { width: number; height: number }) => void } }).happyDOM;
    happy.setViewport({ width: 1440, height: 900 });
    try {
      const { user } = await openTask('t3');
      const run = async () => {
        await user.click(composer());
        await user.type(composer(), '/context');
        await within(await screen.findByRole('listbox', { name: 'Commands' })).findByRole('option', { name: /^\/context/ });
        await user.keyboard('{Enter}{Enter}');
        return screen.findByRole('region', { name: 'Output of /context' });
      };
      const region = await run();
      expect(region.closest('aside')?.getAttribute('aria-label')).toBe('Command output');
      expect(screen.getByText('Output of /context is in the side panel.')).toBeTruthy();
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('region', { name: 'Output of /context' })).toBeNull());
      expect(document.activeElement).toBe(composer());
      await run();
      await user.click(screen.getByRole('button', { name: /^Open changes/ }));
      await waitFor(() => expect(screen.queryByRole('region', { name: 'Output of /context' })).toBeNull());
      expect(await screen.findByRole('complementary', { name: 'Changes' })).toBeTruthy();
    } finally {
      happy.setViewport({ width: 1024, height: 768 });
    }
  });

  test('$ lists skills only, and Escape closes the list', async () => {
    const { user } = await openTask('t3');
    await user.type(composer(), '$');
    const list = within(await screen.findByRole('listbox', { name: 'Skills' }));
    expect(await list.findByRole('option', { name: /^\/commit/ })).toBeTruthy();
    expect(list.queryByRole('option', { name: /^\/review/ })).toBeNull();
    await user.keyboard('{ArrowDown}{ArrowUp}{Escape}');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  test('an unknown command says so and a second Enter sends it as text', async () => {
    const { user } = await openTask('t3');
    await user.type(composer(), '/nothing');
    expect(await screen.findByText(/No command matches “\/nothing”/)).toBeTruthy();
    await user.keyboard('{Enter}');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  test('@ searches the project files and adds a file reference chip', async () => {
    const { user } = await openTask('t3');
    await user.type(composer(), 'Look at @redraw_');
    const list = within(await screen.findByRole('listbox', { name: 'Files' }));
    const option = await list.findByRole('option', { name: 'File internal/vterm/redraw_test.go' });
    await user.click(option);
    expect(composer().value).toBe('Look at @internal/vterm/redraw_test.go ');
    expect(screen.getByRole('button', { name: 'Remove file reference internal/vterm/redraw_test.go' })).toBeTruthy();
    await user.keyboard('{Enter}');
    expect(await log().findByText(/Look at/)).toBeTruthy();
  });

  test('@ in a project without Git explains why there is nothing to list', async () => {
    const { user } = await openTask('t6');
    await user.type(composer(), '@');
    expect(await screen.findByText('This directory is not in a Git working tree')).toBeTruthy();
  });
});

describe('settings in the toolbar', () => {
  test('the model picker, Attach and Send stay inside the composer form', async () => {
    await openTask('t3');
    const model = await screen.findByRole('button', { name: /^Model: Fusion/ });
    const form = document.getElementById('composer-text')!.closest('form')!;
    expect(model.closest('form')).toBe(form);
    expect(within(form).getByRole('button', { name: /^Attach files/ })).toBeTruthy();
    expect(within(form).getByRole('button', { name: /^Send/ })).toBeTruthy();
  });

  test('choosing a model on an idle task saves it on the task', async () => {
    const { user } = await openTask('t3');
    await choose(user, 'Model: Fusion', /GPT-5 mini/);
    expect(await screen.findByRole('button', { name: 'Model: GPT-5 mini' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Effort and context size: Default' })).toBeTruthy();
  });

  test('a Fusion level the plan lacks shows in the effort menu, off, with GitHub\'s reason', async () => {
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
    // A steer is impossible: Send and Enter queue, and the menu says why Send now is not offered.
    expect(composer().placeholder).toBe('Send after this turn, or now to guide it…');
    expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull();
    await user.type(composer(), 'next');
    const menu = await openMenu(user, 'More send options');
    expect(menu.getByRole('menuitem', { name: 'Send now' }).getAttribute('aria-disabled')).toBe('true');
    expect(menu.getByText(/Send now keeps the current turn’s settings\./)).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
    expect(screen.getByRole('button', { name: 'After this turn' })).toBeTruthy();
    await user.click(composer());
    await user.keyboard('{Enter}');
    expect(await screen.findByText('2 waiting')).toBeTruthy();
    expect(mock.received.filter((r) => r.route === 'prompt').map((r) => r.body.mode)).toEqual(['queue']);
    // Queued with its settings, the draft settings are spent.
    await waitFor(() => expect(screen.queryByText(/Draft settings apply/)).toBeNull());
  });

  test('effort and context size come from the chosen model', async () => {
    const { user } = await openTask('t2');
    await choose(user, /^Effort and context size: Default · 200K/, 'High');
    expect(await screen.findByRole('button', { name: /^Effort and context size: High · 200K/ })).toBeTruthy();
    await choose(user, /^Effort and context size: High/, /Long context · 1M/);
    expect(await screen.findByRole('button', { name: /^Effort and context size: High · 1M/ })).toBeTruthy();
  });

  test('Yolo with Autopilot is confirmed before it applies', async () => {
    const { user } = await openTask('t1');
    await choose(user, 'Permissions and execution: Safe · Interactive', /^Allow all/);
    expect(await screen.findByRole('button', { name: 'Permissions and execution: Allow all · Interactive' })).toBeTruthy();
    const menu = await openMenu(user, 'Permissions and execution: Allow all · Interactive');
    const autopilot = await menu.findByRole('menuitemradio', { name: /^Autopilot/ });
    // The execution controls wait for the command list that carries /autopilot.
    await waitFor(() => expect(autopilot.hasAttribute('aria-disabled')).toBe(false));
    await user.click(autopilot);
    const confirm = await screen.findByRole('alertdialog', { name: 'Switch to Allow all with Autopilot?' });
    await user.click(within(confirm).getByRole('button', { name: 'Switch' }));
    expect(await screen.findByRole('button', { name: 'Permissions and execution: Allow all · Autopilot' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Stop autopilot' })).toBeTruthy();
  });

  test('a read-only task is one row: its state, why nothing can change, and its model and mode as text, not pickers', async () => {
    renderApp('#task=t12');
    expect(await screen.findByText('This thread is read-only.')).toBeTruthy();
    // The values replace the skeleton once /api/meta answers, which can be after the snapshot.
    const values = await screen.findByRole('button', { name: 'Model: Fusion. Effort and context size: Default. Permissions and execution: Safe. This thread is read-only.' });
    expect(values.textContent).toBe('Fusion · Default · Safe');
    const row = values.closest('[data-fold]')!;
    expect(row.textContent).toMatch(/^ArchivedThis thread is read-only\./);
    expect(within(row as HTMLElement).queryByRole('button', { name: 'Reopen' })).toBeNull();
    for (const id of ['composer-model', 'composer-effort-context', 'composer-mode', 'composer-text']) expect(document.getElementById(id)).toBeNull();
    expect(row.querySelector('[aria-disabled="true"], :disabled')).toBeNull();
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
    // Out of the flow over a bar in the pickers' 28px height (css.test.mjs), so the row, and the composer, do not move when they land.
    expect(line.parentElement!.firstElementChild!.getAttribute('aria-hidden')).toBe('true');
    release();
    expect(await screen.findByRole('button', { name: /^Model: Fusion/ })).toBeTruthy();
    expect(screen.queryByText('Loading the model catalog…')).toBeNull();
  });

  test('a narrow toolbar folds the lower-priority labels first and keeps the model and the actions', async () => {
    // The environment has no layout: the row overflows until it carries four folds.
    const proto = HTMLElement.prototype;
    const saved = { scroll: Object.getOwnPropertyDescriptor(proto, 'scrollWidth'), client: Object.getOwnPropertyDescriptor(proto, 'clientWidth') };
    const folds = (el: HTMLElement) => (el.dataset.fold ? el.dataset.fold.split(' ').length : 0);
    Object.defineProperty(proto, 'scrollWidth', { configurable: true, get(this: HTMLElement) { if (!this.hasAttribute('data-fold')) return 0; return folds(this) < 4 ? 500 : 400; } });
    Object.defineProperty(proto, 'clientWidth', { configurable: true, get(this: HTMLElement) { return this.hasAttribute('data-fold') ? 400 : 0; } });
    try {
      await openTask('t1');
      const model = await screen.findByRole('button', { name: /^Model: Fusion/ });
      const row = model.parentElement!;
      await waitFor(() => expect(row.dataset.fold).toBe('execution tuning permissions more'));
      // Each control names the fold that shortens it (css.test.mjs holds which): the mode loses its execution word, then its label;
      // effort and context its label; both move into More; the model's name goes last and may truncate only to a few letters.
      const mode = document.getElementById('composer-mode')!;
      expect(within(mode).getByText('· Interactive', { exact: false })).toBeTruthy();
      expect(within(document.getElementById('composer-effort-context')!).getByText('Default')).toBeTruthy();
      expect(document.getElementById('composer-more')).toBeTruthy();
      expect(within(model).getByText('Fusion').hasAttribute('data-squeeze')).toBe(true);
      expect(screen.getByRole('button', { name: 'Send now' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'More send options' })).toBeTruthy();
    } finally {
      Object.defineProperty(proto, 'scrollWidth', saved.scroll ?? { configurable: true, value: 0 });
      Object.defineProperty(proto, 'clientWidth', saved.client ?? { configurable: true, value: 0 });
    }
  });
});

describe('attachments', () => {
  const png = () => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])], 'shot.png', { type: 'image/png' });

  test('an attached file uploads, shows as a chip and goes with the message', async () => {
    const { user } = await openTask('t3');
    const input = document.querySelector<HTMLInputElement>('form input[type="file"]')!;
    await user.upload(input, new File(['hello from a log\n'], 'build.log', { type: 'text/plain' }));
    const remove = await screen.findByRole('button', { name: 'Remove build.log' });
    // An upload in flight, with no text yet, is not a message.
    expect((await screen.findByRole('button', { name: 'Send. Wait for the upload to finish' })).getAttribute('aria-disabled')).toBe('true');
    await user.type(composer(), 'See the log');
    await waitFor(() => expect(sendButton('Send').getAttribute('aria-disabled')).toBeNull(), { timeout: 3000 });
    expect(remove).toBeTruthy();
    await user.keyboard('{Enter}');
    expect(await log().findByText('See the log')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove build.log' })).toBeNull());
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
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove build.log' })).toBeNull());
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
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove build.log' })).toBeNull());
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
    expect(await screen.findByText('2 waiting')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Cancel waiting message: build.log' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Cancel this waiting message?' });
    expect(within(dialog).getByText('It will not be sent; nothing else changes.')).toBeTruthy();
    expect(within(dialog).getByText('build.log')).toBeTruthy();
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
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Background tasks' })).toBeNull());
    // The chip counts running shells, as its name says: with none running it shows the glyph alone.
    const chip = await screen.findByRole('button', { name: 'Background tasks: 0 running' });
    expect(document.activeElement).toBe(chip);
    expect(chip.textContent).not.toMatch(/\d/);
  });
});

describe('stopping', () => {
  test('Stop says what it ends: the turn with the attached background shells, then the thread’s background work', async () => {
    // Mock t1 runs a turn and has a background shell: once the turn is stopped, the same button stops the rest.
    const { user } = await openTask('t1');
    const stop = await screen.findByRole('button', { name: 'Stop turn' });
    await user.hover(stop);
    expect((await screen.findByRole('tooltip')).textContent).toBe('Stop the turn and the agent’s attached background shells, and hold the waiting messages');
    await user.click(stop);
    const rest = await screen.findByRole('button', { name: 'Stop thread' });
    await user.unhover(rest);
    await user.hover(rest);
    await waitFor(() => expect(screen.getByRole('tooltip').textContent).toBe('Stop this thread’s background work and the threads it started'));
  });

  test('a shell the provider refused to stop is listed, not counted, and has no Stop', async () => {
    const state = mockData.seed();
    const task = state.tasks.find((t) => t.id === 't1')!;
    task.background_tasks = { known: true, tasks: task.background_tasks!.tasks.map((t) => (t.id === 'bg-watch' ? { ...t, stop_refused: true } : t)) };
    vi.spyOn(mockData, 'seed').mockReturnValue(state);
    onTestFinished(() => vi.restoreAllMocks());
    const { user } = await openTask('t1');
    await user.click(await screen.findByRole('button', { name: 'Background tasks: 0 running · 1 UAM cannot stop' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Background tasks' }));
    expect(dialog.getByText('UAM cannot stop this shell: Copilot refused the stop. It runs until it ends by itself.')).toBeTruthy();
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

  test('a model choice closes the menu and leaves focus on the same picker while it saves', async () => {
    const { user } = await openTask('t3');
    const model = await screen.findByRole('button', { name: 'Model: Fusion' });
    await user.click(model);
    await user.click(within(await screen.findByRole('menu')).getByRole('menuitemradio', { name: /GPT-5 mini/ }));
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(await screen.findByRole('button', { name: 'Model: GPT-5 mini' })).toBe(model);
    expect(document.activeElement).toBe(model);
  });

  test('on a phone the model choices are a bottom sheet, as the other toolbar readers, opened on the current choice', async () => {
    const width = window.innerWidth;
    onTestFinished(() => { window.innerWidth = width; });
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
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Model' })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(model));
    // A choice saves and closes the sheet, as it closes the menu.
    await user.click(model);
    await user.click(within(await screen.findByRole('dialog', { name: 'Model' })).getByRole('radio', { name: /GPT-5 mini/ }));
    expect(await screen.findByRole('button', { name: 'Model: GPT-5 mini' })).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Model' })).toBeNull();
  });

  test('the toolbar has no empty Tools menu and Attach has a clean name', async () => {
    await openTask('t2');
    expect(screen.queryByRole('button', { name: 'Tools' })).toBeNull();
    expect(screen.getByRole('button', { name: /^Attach files/ }).getAttribute('aria-label')).not.toMatch(/\.$/);
  });

  test('a settled task is one row with Reopen, working Tools and no disabled pickers; Reopen brings the text field back, focused', async () => {
    const { user } = renderApp('#task=t11');
    const reopen = await screen.findByRole('button', { name: 'Reopen' });
    const row = reopen.closest('[data-fold]') as HTMLElement;
    expect(row.textContent).toMatch(/^SettledReopen/);
    // The model and mode are text; Tools is the live control, and the branch sits on the same row.
    expect((await within(row).findByRole('button', { name: /^Model: Claude Haiku 4\.5\. .*This thread is read-only\.$/ })).textContent).toBe('Claude Haiku 4.5 · Default · 200K · Safe');
    for (const id of ['composer-model', 'composer-effort-context', 'composer-mode', 'composer-text']) expect(document.getElementById(id)).toBeNull();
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
      state.tasks.push(Object.assign(task, { open: true, execution: { known: true, mode: 'interactive' }, capabilities: { ...task.capabilities, execution_modes: true } }));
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
      return new Response(JSON.stringify({ ...(await res.json()), seq: 1e9 }), { headers: { 'Content-Type': 'application/json' } });
    });
    onTestFinished(() => fetch.mockRestore());
    const menu = await openMenu(user, 'Permissions and execution: Safe · Interactive');
    const autopilot = await menu.findByRole('menuitemradio', { name: /^Autopilot/ });
    await waitFor(() => expect(autopilot.hasAttribute('aria-disabled')).toBe(false));
    await user.click(autopilot);
    expect(await screen.findByRole('button', { name: 'Permissions and execution: Safe · Autopilot' })).toBeTruthy();
    await waitFor(() => expect(fetch.mock.calls.some(([input]) => /\/api\/sessions\/t-perf(\?|$)/.test(String(input)))).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(oldest()).toBe(true);
  });
});
