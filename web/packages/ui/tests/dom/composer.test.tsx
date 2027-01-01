import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { api, ApiError } from '../../src/api';
import * as mockData from '../../src/mock/data';
import { PHONE } from '../../src/lib/phone';
import { isRed, weightOf } from './look';
import { contentOf, openerOf } from './details';
import { composer, fill, log, modelButton, openFromMenu, openMenu, openTask, menuWords } from './render';

const box = () => within(composer().form!);
const sendButton = (name: string | RegExp) => box().getByRole('button', { name });

describe('sending', () => {
  test('Enter sends on an idle task, which has one Send; the composer clears and the task starts working', async () => {
    const { user } = await openTask('t3');
    await fill(user, composer(), 'Cover TERM=vt100 too');
    expect(sendButton('Send').getAttribute('aria-disabled')).toBeNull();
    expect(box().queryByRole('button', { name: 'Send now' })).toBeNull();
    expect(box().queryByRole('button', { name: 'After this turn' })).toBeNull();
    await user.keyboard('{Enter}');
    expect(await log().findByText('Cover TERM=vt100 too')).toBeTruthy();
    await waitFor(() => expect(composer().value).toBe(''));
    expect(await box().findByRole('button', { name: 'Stop turn' })).toBeTruthy();
    await waitFor(() => expect(localStorage.getItem('uam.draft.t3')).toBeNull());
  });

  test('the Enter that accepts a word in an input method keeps the message in the field', async () => {
    const { user } = await openTask('t3');
    await fill(user, composer(), '次の文');
    const send = vi.spyOn(api, 'prompt');
    onTestFinished(() => send.mockRestore());
    fireEvent.keyDown(composer(), { key: 'Enter', keyCode: 229, isComposing: false });
    expect(send).not.toHaveBeenCalled();
    expect(composer().value).toBe('次の文');
    await user.keyboard('{Enter}');
    expect(send).toHaveBeenCalledTimes(1);
  });

  test('Shift+Enter adds a line instead of sending', async () => {
    const { user } = await openTask('t3');
    await user.type(composer(), 'one{Shift>}{Enter}{/Shift}two');
    expect(composer().value).toBe('one\ntwo');
  });

  test('while a turn runs, Enter steers it and Ctrl+Enter queues a follow-up', async () => {
    const { user } = await openTask('t1');
    expect(composer().placeholder).toBe('Guide this turn…');
    await fill(user, composer(), 'Also check the resize path');
    expect(sendButton('Send now')).toBeTruthy();
    await user.keyboard('{Enter}');
    expect(await log().findByText('Also check the resize path')).toBeTruthy();
    await fill(user, composer(), 'Then update the changelog');
    await user.keyboard('{Control>}{Enter}{/Control}');
    // One line: the first waiting message and the count, which opens the list.
    const pill = await screen.findByRole('button', { name: '2 waiting', expanded: false });
    expect(pill.parentElement!.textContent).toMatch(/^Then describe the new behaviour.*2 waiting/);
    expect(screen.queryByRole('list', { name: 'Queued messages' })).toBeNull();
    await user.click(pill);
    expect(pill.getAttribute('aria-expanded')).toBe('true');
    const list = within(await screen.findByRole('dialog', { name: 'Queued messages' }));
    expect(list.getByText('Then update the changelog')).toBeTruthy();
    expect(list.getByText('docs/terminal.md')).toBeTruthy();
    expect(list.getByText('attach-flow.png')).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Queued messages' })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(pill));
  });

  test('an agent that cannot take a steer keeps the draft and says so; then Enter queues and Send now is dimmed', async () => {
    vi.spyOn(api, 'prompt').mockRejectedValueOnce(new ApiError(409, 'this provider cannot steer a running turn'));
    const { user, mock } = await openTask('t1');
    await fill(user, composer(), 'Try the other port');
    await user.keyboard('{Enter}');
    expect(
      await screen.findByText(
        'This agent cannot take a message during a turn. Your message is still here; Enter sends it after this turn.',
      ),
    ).toBeTruthy();
    expect(composer().value).toBe('Try the other port');
    expect(sendButton('After this turn').getAttribute('aria-keyshortcuts')).toBe('Enter');
    const menu = await openMenu(user, 'More send options');
    expect(menu.getByRole('menuitem', { name: 'Send now' }).getAttribute('aria-disabled')).toBe('true');
    expect(menu.getByText('This agent cannot take a message during a turn')).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await user.click(composer());
    await user.keyboard('{Enter}');
    expect(await screen.findByText('2 waiting')).toBeTruthy();
    expect(mock.received.filter((r) => r.route === 'prompt').map((r) => r.body.mode)).toEqual(['queue']);
  });

  test("while a turn runs, one Send does Enter's action and its menu names both ways with their keys", async () => {
    const { user, mock } = await openTask('t1');
    // At rest: one Send, dimmed, and no menu; no second turn-time button.
    expect(sendButton('Send now').getAttribute('aria-disabled')).toBe('true');
    expect(box().queryByRole('button', { name: 'After this turn' })).toBeNull();
    expect(box().queryByRole('button', { name: 'More send options' })).toBeNull();
    await fill(user, composer(), 'Queue by menu');
    const send = sendButton('Send now');
    expect(send.getAttribute('aria-keyshortcuts')).toBe('Enter');
    // Send is the primary button: one colour whatever it does.
    expect(weightOf(send)).toBe('primary');
    expect(isRed(box().getByRole('button', { name: 'Stop turn' }))).toBe(true);
    const menu = await openMenu(user, 'More send options');
    expect(menu.getAllByRole('menuitem').map(menuWords)).toEqual(['Send now ↵', 'After this turn Ctrl+Enter']);
    await user.click(menu.getByRole('menuitem', { name: /^After this turn/ }));
    expect(await screen.findByText('2 waiting')).toBeTruthy();
    await fill(user, composer(), 'Steer by button');
    await user.click(sendButton('Send now'));
    expect(await log().findByText('Steer by button')).toBeTruthy();
    expect(mock.received.filter((r) => r.route === 'prompt').map((r) => r.body.mode)).toEqual(['queue', 'steer']);
  });

  test('with After this turn as the default, Enter queues and Ctrl+Enter steers', async () => {
    const { user, mock } = await openTask('t1');
    await api.updateWebSettings({ send_default: 'queue' });
    await waitFor(() => expect(sendButton('After this turn').getAttribute('aria-keyshortcuts')).toBe('Enter'));
    expect(composer().placeholder).toBe('Guide this turn…');
    await fill(user, composer(), 'Queue by Enter');
    await user.keyboard('{Enter}');
    expect(await screen.findByText('2 waiting')).toBeTruthy();
    await fill(user, composer(), 'Steer by Ctrl+Enter');
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(await log().findByText('Steer by Ctrl+Enter')).toBeTruthy();
    await fill(user, composer(), 'Steer from the menu');
    const menu = await openMenu(user, 'More send options');
    expect(menu.getAllByRole('menuitem').map(menuWords)).toEqual(['After this turn ↵', 'Send now Ctrl+Enter']);
    await user.click(menu.getByRole('menuitem', { name: /^Send now/ }));
    expect(await log().findByText('Steer from the menu')).toBeTruthy();
    expect(mock.received.filter((r) => r.route === 'prompt').map((r) => r.body.mode)).toEqual([
      'queue',
      'steer',
      'steer',
    ]);
  });

  test('an empty draft leaves Send dimmed but focusable, and a click sends nothing', async () => {
    const { user, mock } = await openTask('t1');
    const button = sendButton('Send now');
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.hasAttribute('disabled')).toBe(false);
    await user.click(button);
    expect(mock.received.filter((r) => r.route === 'prompt')).toEqual([]);
  });

  test('on a phone, Send is the same glyph with the same menu', async () => {
    const original = window.matchMedia.bind(window);
    const spy = vi
      .spyOn(window, 'matchMedia')
      .mockImplementation((query) =>
        query === PHONE
          ? ({ matches: true, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList)
          : original(query),
      );
    onTestFinished(() => spy.mockRestore());
    const { user, mock } = await openTask('t1');
    await fill(user, composer(), 'Queue from the menu');
    expect(sendButton('Send now').textContent).toBe('');
    const menu = await openMenu(user, 'More send options');
    await user.click(menu.getByRole('menuitem', { name: /^After this turn/ }));
    expect(await screen.findByText('2 waiting')).toBeTruthy();
    expect(mock.received.filter((r) => r.route === 'prompt').map((r) => r.body.mode)).toEqual(['queue']);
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
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const cancel = api.cancel.bind(api);
    const spy = vi.spyOn(api, 'cancel').mockImplementation(async (id) => {
      await gate;
      return cancel(id);
    });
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
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const cancel = api.cancel.bind(api);
    // The service ends the turn (its events arrive) and only then answers the POST.
    const spy = vi.spyOn(api, 'cancel').mockImplementation(async (id) => {
      const done = await cancel(id);
      await gate;
      return done;
    });
    onTestFinished(() => spy.mockRestore());
    await user.click(box().getByRole('button', { name: 'Stop turn' }));
    expect(await log().findByText('Turn stopped.')).toBeTruthy();
    await waitFor(() => expect(box().queryByRole('button', { name: 'Stop turn' })).toBeNull());
    release();
    await waitFor(() => expect(document.activeElement).toBe(composer()));
  });

  test('a send that settles gives focus back to the text box, unless the owner opened a menu meanwhile', async () => {
    const { user } = await openTask('t15');
    let release = () => {};
    /** Sends `text`; the service's answer waits for `release`. */
    const send = async (text: string) => {
      const gate = new Promise<void>((r) => {
        release = r;
      });
      vi.spyOn(api, 'prompt').mockImplementationOnce(async (...args) => {
        await gate;
        return api.prompt(...args);
      });
      await fill(user, composer(), text);
      await user.click(sendButton(/^Send( now)?$/));
      await waitFor(() => expect(composer().disabled).toBe(true));
    };
    await send('first');
    release();
    await waitFor(() => expect(document.activeElement).toBe(composer()));

    await send('second');
    // As a menu opens, its button has the focus until the menu takes it; the menu closes when the button loses it.
    const settings = await modelButton();
    settings.focus();
    release();
    await waitFor(() => expect(composer().disabled).toBe(false));
    expect(document.activeElement).toBe(settings);
  });

  test('a Stop reply older than the live frames does not bring back a subagent that ended', async () => {
    await openTask('t1');
    const cancel = api.cancel.bind(api);
    // The service reads the reply before Copilot ends a background subagent, and that end keeps updated_at.
    const spy = vi.spyOn(api, 'cancel').mockImplementation(async (id) => {
      const done = await cancel(id);
      return { ...done, state: 'completed', subagents_running: 1 };
    });
    onTestFinished(() => spy.mockRestore());
    fireEvent.click(screen.getByRole('button', { name: 'Stop turn' }));
    expect(await screen.findByRole('group', { name: 'State: Stopped' })).toBeTruthy();
    await spy.mock.results[0].value;
    await waitFor(() => expect(screen.queryByRole('group', { name: 'State: Working' })).toBeNull());
    expect(screen.getByRole('group', { name: 'State: Stopped' })).toBeTruthy();
  });

  test('a waiting message uam could not check says so before it is sent again, on the line and in the list', async () => {
    const state = mockData.seed();
    const task = state.tasks.find((t) => t.id === 't1')!;
    task.queue = [{ ...task.queue![0], unchecked: true }];
    task.queue_paused = true;
    const spy = vi.spyOn(mockData, 'seed').mockReturnValue(state);
    onTestFinished(() => spy.mockRestore());
    const { user } = await openTask('t1');
    const mark = 'UAM could not check if this message arrived.';
    expect((await screen.findAllByText(mark)).length).toBe(1);
    expect(screen.getByRole('button', { name: 'Resume' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /^\d+ waiting$/ }));
    const list = within(await screen.findByRole('dialog', { name: 'Queued messages' }));
    expect(list.getAllByText(mark).length).toBe(1);
  });

  test('the line tells of a later message uam could not check, as Resume sends that one too', async () => {
    const state = mockData.seed();
    const task = state.tasks.find((t) => t.id === 't1')!;
    const first = task.queue![0];
    task.queue = [first, { ...first, request_id: 'q-later', text: 'Later', unchecked: true }];
    task.queue_paused = true;
    const spy = vi.spyOn(mockData, 'seed').mockReturnValue(state);
    onTestFinished(() => spy.mockRestore());
    await openTask('t1');
    expect(await screen.findByText('UAM could not check if a later message arrived.')).toBeTruthy();
  });

  test('Send now gives a waiting message to the running turn; one with other settings is off and says why', async () => {
    const state = mockData.seed();
    const task = state.tasks.find((t) => t.id === 't1')!;
    const own = { queued_at: task.queue![0].queued_at };
    const settings = { model: task.model, effort: task.effort ?? '', context_size: 'default' };
    task.queue = [
      {
        ...own,
        request_id: 'q-other',
        text: 'With another model',
        settings: { ...settings, model: 'gpt-x', effort: 'low' },
      },
      { ...own, request_id: 'q-same', text: 'With the same settings', settings },
      { ...own, request_id: 'uam-ci-1', text: '[uam] The pipeline failed.' },
    ];
    task.queue_paused = true;
    const spy = vi.spyOn(mockData, 'seed').mockReturnValue(state);
    onTestFinished(() => spy.mockRestore());
    const steer = vi.spyOn(api, 'steerQueued');
    const { user } = await openTask('t1');
    await user.click(await screen.findByRole('button', { name: '3 waiting', expanded: false }));
    const list = within(await screen.findByRole('dialog', { name: 'Queued messages' }));
    expect(list.getAllByRole('button', { name: /^Send now/ })).toHaveLength(2);

    const why = 'It has another model and effort than the running turn, so it goes after it.';
    const off = list.getByRole('button', { name: `Send now: With another model. ${why}` });
    expect(off.getAttribute('aria-disabled')).toBe('true');
    await user.click(off);
    expect(await screen.findByText(why)).toBeTruthy();
    expect(steer).not.toHaveBeenCalled();

    await user.click(list.getByRole('button', { name: 'Send now: With the same settings' }));
    expect(steer).toHaveBeenCalledWith('t1', 'q-same');
    expect(await log().findByText('With the same settings')).toBeTruthy();
    expect(await screen.findByRole('button', { name: '2 waiting' })).toBeTruthy();
    // The rest stays paused.
    expect(screen.getByRole('button', { name: 'Resume' })).toBeTruthy();
  });

  // A turn that only starts cannot take a message yet.
  test.each(['failed', 'starting'] as const)('Send now is not offered while no turn runs (%s)', async (now) => {
    const state = mockData.seed();
    const task = state.tasks.find((t) => t.id === 't1')!;
    task.state = now;
    task.queue_paused = true;
    const spy = vi.spyOn(mockData, 'seed').mockReturnValue(state);
    onTestFinished(() => spy.mockRestore());
    const { user } = await openTask('t1');
    await user.click(await screen.findByRole('button', { name: '1 waiting' }));
    const list = within(await screen.findByRole('dialog', { name: 'Queued messages' }));
    expect(list.getByRole('button', { name: /^Edit waiting message/ })).toBeTruthy();
    expect(list.queryByRole('button', { name: /^Send now/ })).toBeNull();
  });

  test("a turn uam queued itself has no Edit: only the owner's waiting messages are reworded", async () => {
    const state = mockData.seed();
    const task = state.tasks.find((t) => t.id === 't1')!;
    task.queue = [
      ...(task.queue ?? []),
      { ...task.queue![0], request_id: 'uam-wake-1', text: '[uam] A thread you started ended a turn.' },
    ];
    const spy = vi.spyOn(mockData, 'seed').mockReturnValue(state);
    onTestFinished(() => spy.mockRestore());
    const { user } = await openTask('t1');
    await user.click(await screen.findByRole('button', { name: '2 waiting', expanded: false }));
    const edit = await screen.findByRole('button', { name: /^Edit waiting message: Then describe/ });
    expect(screen.getByRole('button', { name: /^Cancel waiting message: \[uam\]/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Edit waiting message: \[uam\]/ })).toBeNull();
    // Reworded and not saved, it is unsent text: an update does not load the page anew over it.
    await user.click(edit);
    const box = screen.getByRole('textbox', { name: 'Edit waiting message' });
    expect(document.querySelector('[data-draft]')).toBeNull();
    await user.type(box, ' Briefly.');
    expect(document.querySelector('[data-draft]')).toBe(box);
  });

  test("cancelling another thread's waiting message names it as its row does, without uam's lead paragraph", async () => {
    const state = mockData.seed();
    const task = state.tasks.find((t) => t.id === 't1')!;
    task.queue = [
      ...(task.queue ?? []),
      {
        request_id: 'uam-peer-late',
        text: '[uam] Message from thread "Ship notes" (t20). It comes from another agent, not from the owner.\n\n> Reply with the word late.',
        queued_at: task.queue![0].queued_at,
        from: { message: 'm-late', from: 't20', from_name: 'Ship notes' },
      },
    ];
    const spy = vi.spyOn(mockData, 'seed').mockReturnValue(state);
    onTestFinished(() => spy.mockRestore());
    const { user } = await openTask('t1');
    await user.click(await screen.findByRole('button', { name: '2 waiting', expanded: false }));
    const label = 'Message from Replay focus events on re-attach: Reply with the word late.';
    await user.click(await screen.findByRole('button', { name: `Cancel waiting message: ${label}` }));
    const ask = within(await screen.findByRole('alertdialog', { name: 'Cancel this waiting message?' }));
    expect(ask.getByText(label)).toBeTruthy();
    expect(ask.queryByText(/\[uam\]/)).toBeNull();
  });

  test.each([
    [undefined, 'Message from Replay focus events on re-attach: Reply with the word late.'],
    [true, 'Reply from Replay focus events on re-attach: Reply with the word late.'],
  ])("the closed line of another thread's waiting message names the thread (reply %s)", async (reply, line) => {
    const state = mockData.seed();
    const task = state.tasks.find((t) => t.id === 't1')!;
    task.queue = [
      {
        request_id: 'uam-peer-late',
        text: '[uam] Message from thread "Ship notes" (t20).\n\n> Reply with the word late.',
        queued_at: task.queue![0].queued_at,
        from: { message: 'm-late', from: 't20', from_name: 'Ship notes', reply },
      },
    ];
    const spy = vi.spyOn(mockData, 'seed').mockReturnValue(state);
    onTestFinished(() => spy.mockRestore());
    await openTask('t1');
    expect(await screen.findByText(line)).toBeTruthy();
    await act(() => api.rename('t20', 'Current sender'));
    expect(await screen.findByText(line.replace('Replay focus events on re-attach', 'Current sender'))).toBeTruthy();
    expect(screen.getByRole('button', { name: '1 waiting', expanded: false })).toBeTruthy();
  });

  test('one waiting message stays in edit until Save or Cancel edit', async () => {
    const { user } = await openTask('t1');
    await act(() => api.prompt('t1', 'Second', 'queued-second', 'queue'));
    await user.click(await screen.findByRole('button', { name: '2 waiting' }));
    await user.click(await screen.findByRole('button', { name: /^Edit waiting message: Then describe/ }));
    const edited = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Edit waiting message' });
    await user.type(edited, ' Briefly.');
    const other = screen.getByRole('button', { name: 'Edit waiting message: Second' });
    await user.click(other);
    expect(screen.getByRole('textbox', { name: 'Edit waiting message' })).toBe(edited);
    expect(edited.value).toMatch(/Briefly\.$/);
    await user.click(screen.getByRole('button', { name: 'Cancel edit' }));
    await user.click(other);
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Edit waiting message' }).value).toBe('Second');
  });

  test('Clear asks again when a waiting message arrives from another window', async () => {
    const { user } = await openTask('t1');
    await user.click(screen.getByRole('button', { name: '1 waiting' }));
    await user.click(await screen.findByRole('button', { name: 'Clear' }));
    const all = await screen.findByRole('alertdialog', { name: 'Clear the waiting message?' });
    await act(() => api.prompt('t1', 'Keep this one', 'queued-later', 'queue'));
    await waitFor(() => expect(document.body.textContent).toContain('2 waiting'));
    await user.click(within(all).getByRole('button', { name: 'Clear all' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(screen.getByRole('button', { name: '2 waiting' })).toBeTruthy();
    const said = 'The queue changed, so nothing was cleared. Look again.';
    expect(screen.getByText(said).getAttribute('role')).toBe('alert');
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(await screen.findByRole('alertdialog', { name: 'Clear 2 waiting messages?' })).toBeTruthy();
    expect(screen.queryByText(said)).toBeNull();
  });

  test('clearing the queue and cancelling one prompt are confirmed first', async () => {
    const { user } = await openTask('t1');
    await user.click(screen.getByRole('button', { name: '1 waiting' }));
    await user.click(await screen.findByRole('button', { name: /^Cancel waiting message: Then describe/ }));
    const one = await screen.findByRole('alertdialog', { name: 'Cancel this waiting message?' });
    await user.click(within(one).getByRole('button', { name: 'Keep' }));
    await waitFor(() => expect(document.querySelector('[role="alertdialog"]')).toBeNull());
    expect(screen.getByText('1 waiting')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    const all = await screen.findByRole('alertdialog', { name: 'Clear the waiting message?' });
    await user.click(within(all).getByRole('button', { name: 'Clear all' }));
    await waitFor(() => expect(screen.queryByText('1 waiting')).toBeNull());
  });

  test('after a failed turn the last prompt can be put back to edit', async () => {
    const { user } = await openTask('t4');
    // The provider's words are in the failed turn's details.
    const last = [...document.querySelectorAll('.nd-talk-turn')].at(-1)!;
    await user.click(openerOf(last));
    expect(contentOf(last)!.textContent).toContain('Error: provider process exited (code 1).');
    await user.click(screen.getByRole('button', { name: 'Resend last prompt' }));
    expect(composer().value).toBe(
      'Bump every action in .github/workflows to the current release and keep the SHA pins.',
    );
    expect(screen.queryByRole('button', { name: 'Resend last prompt' })).toBeNull();
  });

  test('a submission whose outcome is unknown shows the reason the service recorded', async () => {
    const state = mockData.seed();
    state.tasks.find((t) => t.id === 't3')!.last_submission = {
      request_id: '0d6c9a2e-5b1f-4c3a-9e8d-7f6a5b4c3d2e',
      status: 'uncertain',
      error: 'prompt submission outcome is unknown: command outcome unknown: upstream failure 500',
      time: new Date().toISOString(),
    };
    const spy = vi.spyOn(mockData, 'seed').mockReturnValue(state);
    onTestFinished(() => spy.mockRestore());
    await openTask('t3');
    const notice = await box().findByText(/may have changed the provider state/);
    expect(notice.textContent).toContain('command outcome unknown: upstream failure 500');
    expect(notice.textContent).toContain('it will not be resent automatically.');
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
    await fill(user, composer(), 'half a thought');
    await waitFor(() => expect(localStorage.getItem('uam.draft.t3')).toContain('half a thought'));
    history.pushState(null, '', '/#task=t4');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await waitFor(() => expect(document.querySelector('main h1')?.textContent).toBe('Bump GitHub Actions pins'));
    expect(composer().value).toBe('');
    history.pushState(null, '', '/#task=t3');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await waitFor(() => expect(composer().value).toBe('half a thought'));
    await user.click(sendButton('Send'));
  });

  test('a message refused after a switch away and back comes back before what was typed since', async () => {
    const { user } = await openTask('t3');
    let refuse = () => {};
    const prompt = vi
      .spyOn(api, 'prompt')
      .mockReturnValue(
        new Promise((_, reject) => (refuse = () => reject(new ApiError(503, 'the service is restarting')))),
      );
    onTestFinished(() => prompt.mockRestore());
    const go = async (id: string, title: string | RegExp) => {
      history.pushState(null, '', `/#task=${id}`);
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      await waitFor(() => expect(document.querySelector('main h1')?.textContent).toMatch(title));
      await waitFor(() => expect(document.querySelector('main [data-stale]')).toBeNull());
    };
    const title = document.querySelector('main h1')!.textContent!;
    await fill(user, composer(), 'sent on a slow line');
    await user.keyboard('{Enter}');
    await go('t4', 'Bump GitHub Actions pins');
    expect(composer().value).toBe('');
    // The message is on its way: the box starts without it.
    await go('t3', title);
    expect(composer().value).toBe('');
    await fill(user, composer(), 'and one more thing');
    await act(async () => refuse());
    expect(await box().findByText('Your last message was not sent: the service is restarting')).toBeTruthy();
    expect(composer().value).toBe('sent on a slow line\n\nand one more thing');
  });

  test('a draft attachment the service no longer holds is marked expired, Send names it, and without it the message sends', async () => {
    const gone = { id: 'expired-upload', name: 'notes.log', kind: 'text', size: 42 };
    localStorage.setItem('uam.draft.t3', JSON.stringify({ text: 'with the old log', files: [], attachments: [gone] }));
    const { user, mock } = await openTask('t3');
    await waitFor(() => expect(composer().value).toBe('with the old log'));
    expect(box().getByRole('button', { name: 'Remove notes.log' })).toBeTruthy();
    await user.click(sendButton('Send'));
    const notice = await screen.findByText('"notes.log" is no longer stored. Remove it and attach the file again.');
    expect(notice.closest('[role="alert"]')).toBeTruthy();
    // The chip itself says it failed, as a refused upload does.
    expect(box().getByText('Expired: attach the file again').closest('[role="alert"]')).toBeTruthy();
    expect(screen.queryByText(/expired-upload/)).toBeNull();
    expect(sendButton(/Remove the attachment that was refused/).getAttribute('aria-disabled')).toBe('true');
    await user.click(box().getByRole('button', { name: 'Remove notes.log' }));
    await user.click(sendButton('Send'));
    expect(await log().findByText('with the old log')).toBeTruthy();
    const sent = mock.received.filter((r) => r.route === 'prompt');
    expect(sent.at(-1)?.body.attachments).toBeUndefined();
  });
});

describe('pickers', () => {
  test('/ lists the commands; picking one runs it', async () => {
    const { user } = await openTask('t3');
    await user.type(composer(), '/');
    const list = within(await screen.findByRole('listbox', { name: 'Commands' }));
    expect(await list.findByRole('option', { name: /^\/review/ })).toBeTruthy();
    expect(list.getByRole('option', { name: /^\/autopilot, \/goal\. / })).toBeTruthy();
    await user.type(composer(), 'rev');
    await waitFor(() => expect(list.getAllByRole('option')).toHaveLength(1));
    await user.keyboard('{Enter}');
    expect(composer().value).toBe('/review ');
    expect(sendButton('Run /review')).toBeTruthy();
    await user.keyboard('{Enter}');
    expect(await log().findByText('/review')).toBeTruthy();
  });

  test('Ctrl+Enter in a list picks its row too, and sends nothing', async () => {
    const { user, mock } = await openTask('t3');
    await user.type(composer(), '/rev');
    const list = within(await screen.findByRole('listbox', { name: 'Commands' }));
    await waitFor(() => expect(list.getAllByRole('option')).toHaveLength(1));
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(composer().value).toBe('/review ');
    expect(mock.received).toEqual([]);
  });

  test('a command that cannot run is dimmed and says why', async () => {
    const { user } = await openTask('t3');
    await user.type(composer(), '/share');
    const row = await within(await screen.findByRole('listbox', { name: 'Commands' })).findByRole('option', {
      name: /^\/share/,
    });
    expect(row.getAttribute('aria-disabled')).toBe('true');
    expect(
      await screen.findAllByText('Publishing and remote sessions are not supported by the web client'),
    ).not.toHaveLength(0);
  });

  test('a longer command output opens in the tab Terminal, in mono with its lines, not in the composer', async () => {
    const { user } = await openTask('t3');
    await user.type(composer(), '/context');
    await within(await screen.findByRole('listbox', { name: 'Commands' })).findByRole('option', { name: /^\/context/ });
    await user.keyboard('{Enter}');
    expect(composer().value).toBe('/context ');
    await user.keyboard('{Enter}');
    const region = await screen.findByRole('group', { name: 'Output of /context' });
    const out = within(region)
      .getByText(/^Context Usage/)
      .closest('pre')!;
    expect(out.textContent?.split('\n')).toHaveLength(4);
    expect(out.textContent).toContain('  · · · · · · · · · ·   ○ System Prompt     9.5k   (7%)');
    expect(screen.queryByText('Command result')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Close terminal' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Output of /context' })).toBeNull());
  });

  test('beside the conversation, the output leaves the focus and Esc to the composer, and gives way to Changes', async () => {
    const happy = (window as unknown as { happyDOM: { setViewport: (v: { width: number; height: number }) => void } })
      .happyDOM;
    happy.setViewport({ width: 1440, height: 900 });
    try {
      const { user } = await openTask('t3');
      await user.click(composer());
      await user.type(composer(), '/context');
      await within(await screen.findByRole('listbox', { name: 'Commands' })).findByRole('option', {
        name: /^\/context/,
      });
      await user.keyboard('{Enter}{Enter}');
      const region = await screen.findByRole('group', { name: 'Output of /context' });
      expect(region.closest('aside')?.getAttribute('aria-label')).toBe('Terminal');
      expect(document.activeElement).toBe(composer());
      expect(screen.getByText('Output of /context is in Terminal.')).toBeTruthy();
      await user.keyboard('{Escape}');
      expect(screen.getByRole('group', { name: 'Output of /context' })).toBe(region);
      expect(document.activeElement).toBe(composer());
      await openFromMenu(user, /^Changes/);
      await waitFor(() => expect(screen.queryByRole('group', { name: 'Output of /context' })).toBeNull());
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
    const list = within(await screen.findByRole('listbox', { name: 'Threads and files' }));
    const option = await list.findByRole('option', { name: 'File internal/vterm/redraw_test.go' });
    await user.click(option);
    expect(composer().value).toBe('Look at @internal/vterm/redraw_test.go ');
    expect(screen.getByRole('button', { name: 'Remove internal/vterm/redraw_test.go' })).toBeTruthy();
    await user.keyboard('{Enter}');
    expect(await log().findByText(/Look at/)).toBeTruthy();
  });

  test('@ in a project without Git explains why there is nothing to list', async () => {
    const { user } = await openTask('t6');
    await user.type(composer(), '@');
    expect(await screen.findByText('This directory is not in a Git working tree')).toBeTruthy();
  });
});
