import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { UamApp } from '@uam/ui';
import { api, newRequestId, type SessionSummary } from '../../src/api';
import { Picker } from '../../src/components/composer/Picker';
import * as mockData from '../../src/mock/data';
import { install } from '../../src/mock/install';
import {
  choose,
  composer,
  fill,
  log,
  openMenu,
  openSubmenu,
  openTask,
  openTool,
  openWork,
  renderApp,
  withUam,
  wide,
  checked,
  withMouse,
} from './render';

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

  test('a Thread on a model you hid says so at the top of the model menu, and the line opens Settings on Models', async () => {
    const state = mockData.seed();
    state.settings.hidden_models = { copilot: ['auto'] };
    vi.spyOn(mockData, 'seed').mockReturnValue(state);
    onTestFinished(() => vi.restoreAllMocks());
    const { user } = await openTask('t3');
    const menu = await openMenu(user, 'Model: Fusion');
    await user.click(menu.getByRole('menuitem', { name: /^You hid this model/ }));
    expect(
      within(await screen.findByRole('navigation', { name: 'Settings sections' }))
        .getByRole('button', { name: 'Models', exact: true })
        .getAttribute('aria-current'),
    ).toBe('page');
  });

  test('choosing a model on an idle task saves it on the task', async () => {
    const { user } = await openTask('t3');
    await choose(user, 'Model: Fusion', /GPT-5 mini/);
    expect(await screen.findByRole('button', { name: 'Model: GPT-5 mini' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Permissions: (.+ · )?Safe$/ })).toBeTruthy();
  });

  test("a Fusion level the plan lacks shows on the effort track, off, with GitHub's reason", async () => {
    const { user } = await openTask('t3');
    const menu = await openMenu(user, /^Model: Fusion/);
    const track = within(menu.getByRole('group', { name: 'Effort' }));
    const max = track.getByRole('menuitemradio', { name: 'Max' });
    expect(max.getAttribute('aria-disabled')).toBe('true');
    // The reason belongs to the stop: a screen reader reads it there, and it shows under the track with its name.
    expect(document.getElementById(max.getAttribute('aria-describedby')!)!.textContent).toBe(
      'Upgrade your Copilot plan to use this preference.',
    );
    // In its place on the track, after the levels the plan has.
    expect(track.getAllByRole('menuitemradio').map((s) => s.getAttribute('aria-label'))).toEqual([
      'Standard',
      'High',
      'Max',
    ]);
    expect(track.getByRole('menuitemradio', { name: 'High' }).getAttribute('aria-disabled')).not.toBe('true');
  });

  test('on a running task a new model is a draft setting for the next turn', async () => {
    const { user, mock } = await openTask('t1');
    await choose(user, 'Model: Fusion', /Claude Haiku 4\.5/);
    expect(await screen.findByText(/Draft settings apply when its next turn starts\./)).toBeTruthy();
    expect(screen.getByText(/Send now keeps the current turn’s settings\./)).toBeTruthy();
    // A steer is impossible: Send and Enter queue, and Send's menu keeps Send now, dimmed, with the reason under it.
    expect(composer().placeholder).toBe('Guide this turn…');
    await fill(user, composer(), 'next');
    expect(box().getByRole('button', { name: 'After this turn' }).getAttribute('aria-keyshortcuts')).toBe('Enter');
    const menu = await openMenu(user, 'More send options');
    const now = menu.getByRole('menuitem', { name: 'Send now' });
    expect(now.getAttribute('aria-disabled')).toBe('true');
    expect(menu.getByText(/Send now keeps the current turn’s settings\./)).toBeTruthy();
    await user.click(now);
    expect(mock.received.filter((r) => r.route === 'prompt')).toEqual([]);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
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
    // Claude Haiku 4.5 on a quiet Thread: its question is answered.
    const state = mockData.seed();
    const t2 = state.tasks.find((t) => t.id === 't2')!;
    t2.interactions = [];
    t2.state = 'completed';
    vi.spyOn(mockData, 'seed').mockReturnValue(state);
    onTestFinished(() => vi.restoreAllMocks());
    const { user } = await openTask('t2');
    const menu = await openMenu(user, 'Model: Claude Haiku 4.5');
    expect(menu.queryByRole('menuitem', { name: 'Default effort' })).toBeNull();
    await user.click(menu.getByRole('menuitemradio', { name: 'High' }));
    // The button names it after the model, and the menu stays open for the next choice.
    const button = document.getElementById('composer-model')!;
    await waitFor(() => expect(button.getAttribute('aria-label')).toBe('Model: Claude Haiku 4.5 · High effort'));
    expect(within(button).getByText('High').className).toContain('text-muted');
    expect(checked(menu.getByRole('menuitemradio', { name: 'High' }))).toBe('true');
    expect(menu.getByText('Effort')).toBeTruthy();
    expect(menu.getByText('High')).toBeTruthy();
    const sizes = within(menu.getByRole('radiogroup', { name: 'Context size' }));
    const long = sizes.getByRole('radio', { name: '1M tokens, long context' });
    expect(checked(sizes.getByRole('radio', { name: '200K tokens, default context' }))).toBe('true');
    expect(menu.queryByText('Long context may cost more.')).toBeNull();
    await user.click(long);
    await waitFor(() => expect(checked(long)).toBe('true'));
    expect(menu.getByText('Long context may cost more.')).toBeTruthy();
    // Default takes the effort back; the action leaves, and the keyboard goes on from the track.
    act(() => menu.getByRole('menuitem', { name: 'Default effort' }).focus());
    await user.keyboard('{Enter}');
    await waitFor(() => expect(button.getAttribute('aria-label')).toBe('Model: Claude Haiku 4.5'));
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('Low'));
  });

  test('the arrow keys go along the effort track and choose the stop they are on', async () => {
    const { user } = await openTask('t3');
    await choose(user, 'Model: Fusion', /GPT-5 mini/);
    const menu = await openMenu(user, 'Model: GPT-5 mini');
    const stop = (name: string) => menu.getByRole('menuitemradio', { name });
    act(() => stop('Low').focus());
    await user.keyboard('{ArrowRight}{ArrowRight}');
    expect(document.activeElement).toBe(stop('High'));
    // Past the last stop there is nowhere to go.
    await user.keyboard('{ArrowRight}{ArrowLeft}');
    expect(document.activeElement).toBe(stop('Medium'));
    await waitFor(() => expect(checked(stop('Medium'))).toBe('true'));
    expect(screen.getByRole('menu')).toBeTruthy();
  });

  test('a thread can reset an effort its custom model no longer offers', async () => {
    const state = mockData.seed();
    const task = state.tasks.find((t) => t.id === 't3')!;
    task.model = 'openrouter/qwen/qwen3-coder';
    task.effort = 'high';
    vi.spyOn(mockData, 'seed').mockReturnValue(state);
    onTestFinished(() => vi.restoreAllMocks());
    const { user } = await openTask('t3');
    const menu = await openMenu(user, 'Model: Qwen3 Coder · High effort');
    expect(menu.queryByRole('group', { name: /^Effort/ })?.querySelector('input') ?? null).toBeNull();
    await user.click(menu.getByRole('menuitem', { name: /^Default effort/ }));
    // The model has no efforts: once reset, the menu has no Effort part.
    await waitFor(() => expect(screen.queryByText('Default effort')).toBeNull());
    expect(document.getElementById('composer-model')!.getAttribute('aria-label')).toBe('Model: Qwen3 Coder');
  });

  test('Yolo with Autopilot is confirmed before it applies', async () => {
    const { user } = await openTask('t1');
    const safe = await openMenu(user, /^Permissions: (.+ · )?Safe$/);
    const allowAll = await safe.findByRole('menuitemradio', { name: /^Allow all/ });
    expect(allowAll.textContent).toBe(
      'Allow all Approves by itself, within spending limits; in threads you start, the agent can also work in other projects and start threads',
    );
    await user.click(allowAll);
    expect(await screen.findByRole('button', { name: /^Permissions: (.+ · )?Allow all$/ })).toBeTruthy();
    // A choice closes the menu, as the Model menu does: it no longer covers the conversation.
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    const menu = await openMenu(user, /^Permissions: (.+ · )?Allow all$/);
    const autopilot = await menu.findByRole('menuitemcheckbox', { name: /^Autopilot/ });
    // The execution controls wait for the command list that carries /autopilot.
    await waitFor(() => expect(autopilot.hasAttribute('aria-disabled')).toBe(false));
    await user.click(autopilot);
    const confirm = await screen.findByRole('alertdialog', { name: 'Switch to Allow all with Autopilot?' });
    await user.click(within(confirm).getByRole('button', { name: 'Switch' }));
    expect(await screen.findByRole('button', { name: /^Permissions: (.+ · )?Allow all · Autopilot$/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Stop autopilot' })).toBeTruthy();
    // The risk stays on the button, in the attention colour.
    const chip = document.getElementById('composer-permissions')!;
    expect(within(chip).getByText('Allow all').className).toContain('text-attention');
    expect(within(chip).getByText('Autopilot').className).toContain('text-attention');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  test('a read-only task is one row: its state, why nothing can change, and its model and settings as values', async () => {
    const { user } = renderApp('#task=t12');
    expect(await screen.findByText('This thread is read-only.')).toBeTruthy();
    // The values replace the skeleton once /api/meta answers, which can be after the snapshot.
    const model = await screen.findByRole('button', {
      name: 'Model: Fusion. Default context. This thread is read-only.',
    });
    const row = screen.getByRole('button', { name: 'Unarchive' }).parentElement!;
    expect(row.contains(model)).toBe(true);
    expect(row.textContent).toMatch(/^ArchivedUnarchiveThis thread is read-only\.Fusion/);
    expect(within(row).queryByRole('button', { name: 'Reopen' })).toBeNull();
    expect(document.getElementById('composer-model')).toBeNull();
    expect(composer()).toBeNull();
    expect(row.querySelector('[aria-disabled="true"], :disabled')).toBeNull();
    // The permission button opens its value, with the reason.
    await user.click(screen.getByRole('button', { name: 'Permissions: Safe' }));
    const shown = await screen.findByRole('dialog', { name: 'Permissions' });
    const menu = within(shown);
    expect(screen.queryByRole('menuitemradio')).toBeNull();
    expect(menu.queryByRole('radio')).toBeNull();
    expect(menu.getByText('Permissions').nextElementSibling!.textContent).toBe('Safe');
    expect(menu.getByText('This thread is read-only.')).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // A narrow row has them all behind one button instead (css and the phone's spec), with the way to change them.
    await user.click(within(row).getByRole('button', { name: 'Model, permission and branch' }));
    const values = within(await screen.findByRole('dialog'));
    const value = (label: string) => values.getByText(label).nextElementSibling!.textContent;
    expect(['Model', 'Effort', 'Context size', 'Permissions'].map(value)).toEqual([
      'Fusion',
      'Default',
      'Default',
      'Safe',
    ]);
    expect(value('Branch')).toBeTruthy();
    expect(values.getByText('This thread is read-only. Unarchive it to change them.')).toBeTruthy();
  });

  test("an archived thread's bar unarchives it in one press, as a settled one's Reopen", async () => {
    const { user } = renderApp('#task=t12');
    expect(await screen.findByText('This thread is read-only.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Unarchive' }));
    await waitFor(() => expect(screen.queryByText('This thread is read-only.')).toBeNull());
    expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveProperty('disabled', false);
  });

  test("while the catalogs load, the pickers' slot keeps their height, with the Loading line in it", async () => {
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
    // In the 28px height of the pickers, so the row, and the composer, do not move when they land.
    expect(line.parentElement!.className).toContain('h-7');
    release();
    expect(await screen.findByRole('button', { name: /^Model: Fusion/ })).toBeTruthy();
    expect(screen.queryByText('Loading the model catalog…')).toBeNull();
  });

  test('the row holds Attach, the model, the permission, the Tools, the branch, Stop and Send, in that order and nothing else', async () => {
    await openTask('t1');
    const model = await screen.findByRole('button', { name: /^Model: Fusion/ });
    const row = model.closest('.nd-composer-own')!;
    const names = Array.from(row.querySelectorAll('button'), (b) => b.getAttribute('aria-label') ?? b.textContent);
    expect(names).toEqual([
      expect.stringMatching(/^Attach files/),
      expect.stringMatching(/^Model: Fusion/),
      'Permissions: Safe',
      // The Tools under the name of their one tab: this thread has no figures of its context yet.
      'Agent',
      expect.stringMatching(/^(?:Branch|.*feat\/)/),
      'Stop turn',
      'Send now',
    ]);
    // With text to send while a turn runs, a chevron names both ways.
    expect(screen.queryByRole('button', { name: 'More send options' })).toBeNull();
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
    // A screen reader is told who wrote it by the message's name.
    expect(bubble.querySelector('[aria-label="Your message"]')).not.toBeNull();
    // Nodaic's `FileCard` draws the kind of the file as a badge before the name, and the link says that it opens a tab.
    expect(bubble.textContent).toMatch(/^build\.log \(opens in a new tab\)17 B/);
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
    // The list stays open for the next one.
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
    await user.click(await screen.findByRole('button', { name: /^Keep pasted-text\.txt as text/ }));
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

describe("background commands (the work column's Commands section)", () => {
  const section = async () => within(await screen.findByRole('region', { name: 'Commands' }));
  const STOP = 'Stop background command: Repeat the redraw tests';

  test('a running command is stopped from its row after a question, and focus stays in the section', async () => {
    wide();
    const { user } = await openTask('t1');
    const commands = await section();
    await user.click(commands.getByRole('button', { name: STOP }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Stop “Repeat the redraw tests”?' });
    expect(within(confirm).getByText('go test ./internal/vterm/... -run Redraw -count=200')).toBeTruthy();
    await user.click(within(confirm).getByRole('button', { name: 'Stop command' }));
    await waitFor(() => expect(commands.queryByRole('button', { name: STOP })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(commands.getByRole('button', { name: /^Commands / })));
    await user.click(commands.getByRole('button', { name: '2 finished · 1 stopped' }));
    expect(
      commands.getByRole('button', {
        name: /^Repeat the redraw tests +go test \.\/internal\/vterm\/\.\.\. -run Redraw -count=200 .*background command, stopped\. Show its output\s*$/,
      }),
    ).toBeTruthy();
  });

  test('a stop that failed is no longer shown once the command has ended', async () => {
    const refusal = 'Copilot refused the stop and still lists it as running, so it keeps running until it ends.';
    vi.spyOn(api, 'cancelBackgroundTask').mockRejectedValue(new Error(refusal));
    onTestFinished(() => vi.restoreAllMocks());
    wide();
    const { user, mock } = await openTask('t1');
    const commands = await section();
    await user.click(commands.getByRole('button', { name: STOP }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Stop command' }));
    expect((await commands.findByRole('alert')).textContent).toBe(refusal);
    // The command ends by itself; the service lists it as completed.
    const tasks = mockData.seed().tasks.find((t) => t.id === 't1')!.background_tasks!.tasks;
    mock.broadcast('background_tasks', {
      session_id: 't1',
      background_tasks: { known: true, tasks: tasks.map((t) => ({ ...t, status: 'completed' })) },
    });
    await commands.findByRole('button', { name: '3 finished' });
    expect(commands.queryByRole('alert')).toBeNull();
  });

  test('a command its agent waits on is a step of the turn, so it is not listed; one without a description shows its command', async () => {
    const state = mockData.seed();
    const task = state.tasks.find((t) => t.id === 't1')!;
    task.background_tasks = {
      known: true,
      tasks: [
        { id: 'fg-step', description: 'Run the unit tests', command: 'go test ./...', status: 'running', sync: true },
        { id: 'bare', command: 'npm run watch', status: 'running' },
      ],
    };
    vi.spyOn(mockData, 'seed').mockReturnValue(state);
    onTestFinished(() => vi.restoreAllMocks());
    wide();
    const { user } = await openTask('t1');
    const commands = await section();
    expect(commands.queryByText('Run the unit tests')).toBeNull();
    expect(commands.getAllByText('npm run watch')).toHaveLength(1);
    await user.click(commands.getByRole('button', { name: 'Stop background command: npm run watch' }));
    expect(await screen.findByRole('alertdialog', { name: 'Stop this command?' })).toBeTruthy();
  });

  test("in a narrow window the question opens over the work column's sheet, which stays", async () => {
    const { user } = await openTask('t1');
    await openWork(user, 'commands');
    const commands = await section();
    await user.click(commands.getByRole('button', { name: STOP }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(screen.getByRole('region', { name: 'Commands' })).toBeTruthy();
  });
});

describe('stopping', () => {
  test('Stop says what it ends: the turn with the attached background shells, then the thread’s background work', async () => {
    // Mock t1 runs a turn and has a background shell: once the turn is stopped, the same button stops the rest.
    wide();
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

  test('a command the provider refused to stop says so and has no Stop', async () => {
    const state = mockData.seed();
    const task = state.tasks.find((t) => t.id === 't1')!;
    task.background_tasks = {
      known: true,
      tasks: task.background_tasks!.tasks.map((t) => (t.id === 'bg-watch' ? { ...t, stop_refused: true } : t)),
    };
    vi.spyOn(mockData, 'seed').mockReturnValue(state);
    onTestFinished(() => vi.restoreAllMocks());
    wide();
    await openTask('t1');
    const commands = within(await screen.findByRole('region', { name: 'Commands' }));
    expect(commands.getByText(withUam('UAM cannot stop it. It runs until it ends.'))).toBeTruthy();
    expect(commands.queryByRole('button', { name: /^Stop background command/ })).toBeNull();
  });
});

describe('composer menus and notices', () => {
  test('a menu of choices opens on the current choice, headed by the provider, so Enter keeps the setting', async () => {
    const { user } = await openTask('t3');
    const model = await screen.findByRole('button', { name: /^Model: Fusion/ });
    model.focus();
    await user.keyboard('{Enter}');
    const menu = within(await screen.findByRole('menu'));
    expect(menu.getByText('GitHub Copilot')).toBeTruthy();
    await waitFor(() => expect(checked(document.activeElement)).toBe('true'));
    expect(document.activeElement?.textContent).toMatch(/^Fusion/);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(screen.getByRole('button', { name: /^Model: Fusion/ })).toBe(model);
    expect(document.activeElement).toBe(model);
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
    // The unit once, below the title, and the two names above their values.
    expect(menu.getAllByText('AI credits per 1M tokens')).toHaveLength(1);
    expect(menu.getByText('Input')).toBeTruthy();
    expect(menu.getByText('Output')).toBeTruthy();
    const rows = menu.getAllByRole('menuitemradio');
    // The model new threads start on (Settings, New threads) is the favourite: first, starred and said so.
    expect(rows[0].textContent).toMatch(/^Claude Haiku 4\.5/);
    expect(rows[0].textContent).toContain('Default for new threads');
    expect(rows[0].textContent).toMatch(/Input 1, Output 5, AI credits per 1M tokens/);
    const mini = rows.find((r) => r.textContent?.startsWith('GPT-5 mini'))!;
    expect(mini.textContent).toMatch(/Input 2\.5, Output 20, AI credits per 1M tokens/);
    const fusion = rows.find((r) => r.textContent?.startsWith('Fusion'))!;
    expect(fusion.textContent).toContain('Input Varies, Output Varies');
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

  test('in the example data, too, a change of the model is no activity of the thread', async () => {
    const at = async () => {
      const sessions = (await (await fetch('/api/sessions')).json()) as SessionSummary[];
      return sessions.find((s) => s.id === 't3')!;
    };
    const { user } = await openTask('t3');
    const before = await at();
    await user.click(await screen.findByRole('button', { name: 'Model: Fusion' }));
    await user.click(within(await screen.findByRole('menu')).getByRole('menuitemradio', { name: /GPT-5 mini/ }));
    await waitFor(async () => expect((await at()).model).toBe('gpt-5-mini'));
    expect((await at()).updated_at).toBe(before.updated_at);
  });

  test('without a known price the model menu has no price columns, and keeps what else it knows of a model', async () => {
    vi.restoreAllMocks();
    const state = mockData.seed();
    const copilot = state.meta.providers.find((p) => p.name === 'copilot')!;
    copilot.models = copilot.models!.map((m) => ({
      ...m,
      prices: undefined,
      ...(m.id === 'auto' && { discount_percent: 10 }),
    }));
    vi.spyOn(mockData, 'seed').mockReturnValue(state);
    onTestFinished(() => vi.restoreAllMocks());
    const { user } = await openTask('t3');
    await user.click(await screen.findByRole('button', { name: 'Model: Fusion' }));
    const menu = within(await screen.findByRole('menu'));
    for (const words of ['AI credits per 1M tokens', 'Input', 'Output', 'Unknown', 'Varies'])
      expect(menu.queryByText(words)).toBeNull();
    const rows = menu.getAllByRole('menuitemradio');
    expect(rows.map((r) => r.textContent).join()).not.toContain('Price unknown');
    expect(rows.find((r) => r.textContent?.startsWith('Fusion'))!.textContent).toContain('10% off');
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

  test('on a phone the model choices are a menu as wide as the screen, opened on the current choice', async () => {
    const width = window.innerWidth;
    onTestFinished(() => {
      window.innerWidth = width;
    });
    window.innerWidth = 390;
    const { user } = await openTask('t3');
    const model = await screen.findByRole('button', { name: 'Model: Fusion' });
    expect(model.getAttribute('aria-haspopup')).toBe('menu');
    await user.click(model);
    const menu = within(await screen.findByRole('menu'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(menu.getByText('GitHub Copilot')).toBeTruthy();
    await waitFor(() => expect(checked(document.activeElement)).toBe('true'));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(model));
    // A choice saves and closes the menu.
    await user.click(model);
    await user.click(within(await screen.findByRole('menu')).getByRole('menuitemradio', { name: /GPT-5 mini/ }));
    expect(await screen.findByRole('button', { name: 'Model: GPT-5 mini' })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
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
        choices={[{ value: 'mock/m1', label: 'm1', group: 'mock', cells: ['4', '20'] }]}
        disabled={false}
        columns={{ names: ['Input', 'Output'], note: 'Credits' }}
        onChange={() => {}}
      />
    );
    const user = withMouse(userEvent.setup());
    const desktop = render(picker());
    const open = async () => {
      await user.click(screen.getByRole('button', { name: 'Model: m1' }));
      const menu = within(await screen.findByRole('menu'));
      expect(menu.getByText('mock')).toBeTruthy();
      expect(menu.getByRole('menuitemradio', { name: /^m1/ })).toBeTruthy();
      expect(menu.queryByText('GitHub Copilot')).toBeNull();
      expect(menu.getByText('Input')).toBeTruthy();
    };
    await open();
    desktop.unmount();
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());

    const width = window.innerWidth;
    onTestFinished(() => {
      window.innerWidth = width;
    });
    window.innerWidth = 390;
    render(picker());
    await open();
  });

  test('the toolbar has no empty Tools menu and Attach has a clean name', async () => {
    await openTask('t4');
    expect(screen.queryByRole('button', { name: 'Tools' })).toBeNull();
    expect(screen.getByRole('button', { name: /^Attach files/ }).getAttribute('aria-label')).not.toMatch(/\.$/);
  });

  test('a settled task has Reopen first on its row, working Tools and no disabled pickers; Reopen focuses the text field', async () => {
    const { user } = renderApp('#task=t11');
    const reopen = await screen.findByRole('button', { name: 'Reopen' });
    const row = reopen.parentElement!;
    expect(row.textContent).toMatch(/^SettledReopen/);
    // The model is text; the ring is the live control, and the branch sits on the same row.
    expect(
      (
        await within(row).findByRole('button', {
          name: /^Model: Claude Haiku 4\.5\. Default context\. This thread is read-only\.$/,
        })
      ).textContent?.trim(),
    ).toBe('Claude Haiku 4.5');
    expect(document.getElementById('composer-model')).toBeNull();
    // Only Send, which has nothing to send yet.
    expect(
      [...row.querySelectorAll('[aria-disabled="true"], :disabled')].map((b) => b.getAttribute('aria-label')),
    ).toEqual(['Send']);
    expect(row.querySelector('[data-composer-foot] [data-place]')).not.toBeNull();
    // The permission opens to values alone, so it has no arrow of a menu.
    const permissions = within(row).getByRole('button', { name: 'Permissions: Safe' });
    expect(permissions.querySelector('.lucide-chevron-down')).toBeNull();
    await openTool(user, 'Usage');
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
    const menu = await openMenu(user, /^Permissions: (.+ · )?Safe$/);
    const autopilot = await menu.findByRole('menuitemcheckbox', { name: /^Autopilot/ });
    await waitFor(() => expect(autopilot.hasAttribute('aria-disabled')).toBe(false));
    await user.click(autopilot);
    expect(await screen.findByRole('button', { name: /^Permissions: (.+ · )?Safe · Autopilot$/ })).toBeTruthy();
    await waitFor(() =>
      expect(fetch.mock.calls.some(([input]) => /\/api\/sessions\/t-perf(\?|$)/.test(String(input)))).toBe(true),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(oldest()).toBe(true);
  });
});

describe('the permissions picker and the requests it bypasses', () => {
  const grant = (id: string, hint: string, detail: string, time: string, label = 'Allow for this session') => ({
    id,
    kind: 'permission' as const,
    title: 'Run shell command',
    detail,
    state: 'answered' as const,
    resolution: label,
    time,
    decided_at: time,
    options: [
      { id: 'approve_once', label: 'Allow once', allow_once: true },
      { id: 'approve_session', label, hint },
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
        'Allow all mkdir, touch commands in this session',
      ),
      grant('g3', 'Allows every file write without asking until this Copilot session ends.', 'b.txt\n\ndiff', at),
      waiting,
    ];
    const seed = vi.spyOn(mockData, 'seed').mockReturnValue(state);
    onTestFinished(() => seed.mockRestore());
    const { user } = await openTask('t6');
    // While a request waits, the permissions are in the menu of its foot.
    await openMenu(user, 'More actions');
    const menu = await openSubmenu(user, 'Permissions');
    const allowAll = menu.getByRole('menuitemradio', { name: /^Allow all/ });
    expect(allowAll.textContent).toContain('Also allows 1 waiting request');
    expect(allowAll.textContent).toContain('chmod 0644 ~/.config/zsh/aliases.zsh && rm -f ~/.zcompdump*');
    const grants = menu.getByRole('menuitem', { name: /^Allowed for this session/ });
    const rows = within(grants).getAllByRole('listitem');
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringMatching(/^Every file write ?Since notes\.txt, /),
      expect.stringMatching(/^Every mkdir or touch command ?Since mkdir -p tmp, /),
    ]);
    // One action for all of them, and why there is no other.
    expect(grants.textContent).toContain('Copilot cannot drop one alone.');
    expect(within(grants).getAllByRole('button')).toHaveLength(1);
    await user.click(within(grants).getByRole('button', { name: 'Revoke all' }));
    await waitFor(() => expect(screen.queryByRole('menuitem', { name: /^Allowed for this session/ })).toBeNull());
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
    const menu = await openMenu(user, /^Permissions: (.+ · )?Safe · .*3 allowed$/);
    const rows = within(menu.getByRole('menuitem', { name: /^Allowed for this session/ })).getAllByRole('listitem');
    expect(rows[0].textContent).toMatch(/Since zsh\/aliases\.zsh, /);
    expect(rows[1].textContent).toMatch(/Since \/etc\/hosts, /);
    // A command keeps its absolute program path, as on its card.
    expect(rows[2].textContent).toContain(`Since ${task.workdir}/.venv/bin/python -m pytest, `);
  });
});
