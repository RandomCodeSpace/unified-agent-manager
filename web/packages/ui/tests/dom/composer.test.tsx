import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { api, ApiError } from '../../src/api';
import * as mockData from '../../src/mock/data';
import { PHONE } from '../../src/components/ui/dialog';
import { composer, fill, log, openMenu, openTask } from './render';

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

  test('Shift+Enter adds a line instead of sending', async () => {
    const { user } = await openTask('t3');
    await user.type(composer(), 'one{Shift>}{Enter}{/Shift}two');
    expect(composer().value).toBe('one\ntwo');
  });

  test('while a turn runs, Enter steers it and Ctrl+Enter queues a follow-up', async () => {
    const { user } = await openTask('t1');
    expect(composer().placeholder).toBe('Send now to guide this turn, or after it…');
    await fill(user, composer(), 'Also check the resize path');
    expect(sendButton('Send now')).toBeTruthy();
    await user.keyboard('{Enter}');
    expect(await log().findByText('Also check the resize path')).toBeTruthy();
    await fill(user, composer(), 'Then update the changelog');
    await user.keyboard('{Control>}{Enter}{/Control}');
    const pill = await screen.findByRole('button', { name: '2 waiting', expanded: false });
    expect(screen.queryByRole('list', { name: 'Queued messages' })).toBeNull();
    await user.click(pill);
    expect(pill.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTitle('Then update the changelog')).toBeTruthy();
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
    const now = sendButton(/^Send now\. This agent cannot take a message during a turn/);
    expect(now.getAttribute('aria-disabled')).toBe('true');
    expect(sendButton('Queue').getAttribute('aria-keyshortcuts')).toBe('Enter');
    await user.click(composer());
    await user.keyboard('{Enter}');
    expect(await screen.findByText('2 waiting')).toBeTruthy();
    expect(mock.received.filter((r) => r.route === 'prompt').map((r) => r.body.mode)).toEqual(['queue']);
  });

  test('while a turn runs, Queue and Send now sit side by side in words, each with its key', async () => {
    const { user, mock } = await openTask('t1');
    expect(box().queryByRole('button', { name: 'Send' })).toBeNull();
    expect(box().queryByRole('button', { name: 'More send options' })).toBeNull();
    await fill(user, composer(), 'Steer by button');
    // Owner pick 5A: both actions one click away; Enter on the setting's default, the modifier shown on the other.
    const now = sendButton('Send now');
    const queue = sendButton('Queue');
    expect(now.textContent).toBe('Send now↵');
    expect(queue.textContent).toBe('QueueCtrl ↵');
    expect(now.getAttribute('aria-keyshortcuts')).toBe('Enter');
    expect(queue.getAttribute('aria-keyshortcuts')).toBe('Control+Enter');
    // Green sends now, amber waits, red stops.
    expect(now.className).toContain('bg-positive');
    expect(queue.className).toContain('bg-warning-wash');
    expect(box().getByRole('button', { name: 'Stop turn' }).className).toContain('text-error');
    await user.click(now);
    expect(await log().findByText('Steer by button')).toBeTruthy();
    await fill(user, composer(), 'Queue by button');
    await user.click(sendButton('Queue'));
    expect(await screen.findByText('2 waiting')).toBeTruthy();
    // The waiting strip carries the queue's amber; removing a waiting message is red.
    expect(screen.getByText('2 waiting').closest('.text-warning')).not.toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(composer()));
    await user.click(sendButton('2 waiting'));
    expect(screen.getByRole('button', { name: /^Cancel waiting message: Queue by button/ }).className).toContain(
      'text-error',
    );
    expect(mock.received.filter((r) => r.route === 'prompt').map((r) => r.body.mode)).toEqual(['steer', 'queue']);
  });

  test('with Queue as the default, Enter queues and Ctrl+Enter steers; the buttons keep their places', async () => {
    const { user, mock } = await openTask('t1');
    await api.updateWebSettings({ send_default: 'queue' });
    await waitFor(() => expect(sendButton('Queue').getAttribute('aria-keyshortcuts')).toBe('Enter'));
    expect(sendButton('Send now').getAttribute('aria-keyshortcuts')).toBe('Control+Enter');
    const names = box()
      .getAllByRole('button')
      .map((b) => b.getAttribute('aria-label'))
      .filter((n) => n === 'Queue' || n === 'Send now');
    expect(names).toEqual(['Queue', 'Send now']);
    expect(composer().placeholder).toBe('Send after this turn, or now to guide it…');
    await fill(user, composer(), 'Queue by Enter');
    await user.keyboard('{Enter}');
    expect(await screen.findByText('2 waiting')).toBeTruthy();
    await fill(user, composer(), 'Steer by Ctrl+Enter');
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(await log().findByText('Steer by Ctrl+Enter')).toBeTruthy();
    await fill(user, composer(), 'Steer by button');
    await user.click(sendButton('Send now'));
    expect(await log().findByText('Steer by button')).toBeTruthy();
    expect(mock.received.filter((r) => r.route === 'prompt').map((r) => r.body.mode)).toEqual([
      'queue',
      'steer',
      'steer',
    ]);
  });

  test('an empty draft leaves both turn-time buttons dimmed but focusable, and a click sends nothing', async () => {
    const { user, mock } = await openTask('t1');
    for (const name of ['Queue', 'Send now']) {
      const button = sendButton(name);
      expect(button.getAttribute('aria-disabled')).toBe('true');
      expect(button.hasAttribute('disabled')).toBe(false);
      await user.click(button);
    }
    expect(mock.received.filter((r) => r.route === 'prompt')).toEqual([]);
  });

  test('on a phone, one Send drawn for Enter and a menu holding the other, as before', async () => {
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
    // A glyph only, in the colour of what Enter does.
    expect(sendButton('Send now').textContent).toBe('');
    expect(sendButton('Send now').className).toContain('bg-positive');
    expect(box().queryByRole('button', { name: 'Queue' })).toBeNull();
    const menu = await openMenu(user, 'More send options');
    await user.click(menu.getByRole('menuitem', { name: 'After this turn Ctrl+Enter' }));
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
    expect(await screen.findByRole('button', { name: /^Edit waiting message: Then describe/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Cancel waiting message: \[uam\]/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Edit waiting message: \[uam\]/ })).toBeNull();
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
        from: { pair: 'mp-late', message: 'm-late', from: 't20', from_name: 'Ship notes' },
      },
    ];
    const spy = vi.spyOn(mockData, 'seed').mockReturnValue(state);
    onTestFinished(() => spy.mockRestore());
    const { user } = await openTask('t1');
    await user.click(await screen.findByRole('button', { name: '2 waiting', expanded: false }));
    await user.click(await screen.findByRole('button', { name: 'Cancel waiting message: Reply with the word late.' }));
    const ask = within(await screen.findByRole('alertdialog', { name: 'Cancel this waiting message?' }));
    expect(ask.getByText('Reply with the word late.')).toBeTruthy();
    expect(ask.queryByText(/\[uam\]/)).toBeNull();
  });

  test('clearing the queue and cancelling one prompt are confirmed first', async () => {
    const { user } = await openTask('t1');
    await user.click(screen.getByRole('button', { name: /^Cancel waiting message: Then describe/ }));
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
    await user.click(screen.getByRole('button', { name: /^Failed: .*Show this turn's details$/ }));
    expect(screen.getByText('Error: provider process exited (code 1).')).toBeTruthy();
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
    const row = await within(await screen.findByRole('listbox', { name: 'Commands' })).findByRole('option', {
      name: /^\/share/,
    });
    expect(row.getAttribute('aria-disabled')).toBe('true');
    expect(
      await screen.findAllByText('Publishing and remote sessions are not supported by the web client'),
    ).not.toHaveLength(0);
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
    const happy = (window as unknown as { happyDOM: { setViewport: (v: { width: number; height: number }) => void } })
      .happyDOM;
    happy.setViewport({ width: 1440, height: 900 });
    try {
      const { user } = await openTask('t3');
      const run = async () => {
        await user.click(composer());
        await user.type(composer(), '/context');
        await within(await screen.findByRole('listbox', { name: 'Commands' })).findByRole('option', {
          name: /^\/context/,
        });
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
