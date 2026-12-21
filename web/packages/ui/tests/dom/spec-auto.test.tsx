// Steps that start by themselves (mock D): the step row's forecast with Hold and Resume, the Decision model's wait,
// a blocker, Safe unchanged, the line under a step UAM sent, the Feature panel's line and the Settings switch, driven
// through the mock's `?specauto` Threads (src/mock/data.ts specAutoTasks).
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { api, type SpecFeature, type SpecThread } from '../../src/api';
import { autoRunMode, autoRunWords, blockerWords, stepAfterRunning } from '../../src/lib/spec';
import { withUam, log, renderApp } from './render';

afterEach(() => vi.restoreAllMocks());

async function open(task: string) {
  history.replaceState(null, '', `/?specauto#task=${task}`);
  onTestFinished(() => history.replaceState(null, '', '/'));
  const rendered = renderApp();
  const steps = within(await screen.findByRole('group', { name: 'Spec steps' }));
  return { ...rendered, steps };
}

describe('the step row', () => {
  test('Allow all says the next step starts by itself; Hold keeps it, Resume lets it go', async () => {
    const action = vi.spyOn(api, 'specAction');
    const { user, steps } = await open('t-spec-yolo');
    expect(await steps.findByText('starts by itself', { exact: false })).toBeTruthy();
    expect(steps.getByText('Tasks')).toBeTruthy();
    await user.click(steps.getByRole('button', { name: 'Hold' }));
    expect(action).toHaveBeenCalledWith('t-spec-yolo', { action: 'hold' });
    expect(await steps.findByText('held for you', { exact: false })).toBeTruthy();
    await user.click(steps.getByRole('button', { name: 'Resume' }));
    expect(action).toHaveBeenCalledWith('t-spec-yolo', { action: 'resume' });
    expect(await steps.findByRole('button', { name: 'Hold' })).toBeTruthy();
    // The step UAM sent says so under its message.
    expect(log().getByText(withUam('Sent by UAM when Clarify ended · Allow all'))).toBeTruthy();
  });

  test('Assisted leaves it to the Decision model, whose reason is under the step it sent', async () => {
    const { steps } = await open('t-spec-assisted');
    expect(await steps.findByText('Decision model decides', { exact: false })).toBeTruthy();
    expect(steps.getByRole('button', { name: 'Hold' })).toBeTruthy();
    expect(
      log().getByText(
        withUam('Sent by UAM · Decision model: Clarify answered both points and spec.md has no open markers.'),
      ),
    ).toBeTruthy();
  });

  test('a wait of the Decision model names the question and goes to it', async () => {
    const { steps } = await open('t-spec-question');
    expect(await steps.findByText('1 question for you')).toBeTruthy();
    expect(steps.getByRole('button', { name: 'Go to question' })).toBeTruthy();
    expect(steps.getByRole('button', { name: 'Run Plan' })).toBeTruthy();
    const note = document.querySelector('[data-spec-auto="question"]')!;
    expect(note.textContent).toBe(
      "Decision model waited. Clarify's reply asks you whether archived reports are included. Answer it; when that turn ends, Plan starts by itself.",
    );
  });

  test('Safe is unchanged: the step waits for its button', async () => {
    const { steps } = await open('t-spec-safe');
    expect(await steps.findByRole('button', { name: 'Run Plan' })).toBeTruthy();
    expect(steps.queryByText('1 question for you')).toBeNull();
    expect(steps.queryByRole('button', { name: 'Hold' })).toBeNull();
    expect(document.querySelector('[data-spec-auto]')).toBeNull();
  });

  test('a blocker holds the chain, here and in the Feature panel', async () => {
    const { user, steps } = await open('t-spec-blocker');
    expect(await steps.findByText('2 critical issues')).toBeTruthy();
    expect(document.querySelector('[data-spec-auto="held"]')!.textContent).toBe(
      'Held. Analyze found 2 critical issues. Implement waits for you; the steps after it start by themselves again.',
    );
    await user.click(steps.getByRole('button', { name: /Show the steps/ }));
    await waitFor(() => expect(document.querySelector('[data-spec-auto-line="held"]')).toBeTruthy());
  });
});

describe('the words', () => {
  const feature = (over: Partial<SpecFeature> = {}): SpecFeature => ({
    id: 'f',
    dir: 'specs/f',
    current: 'plan',
    running: true,
    complete: false,
    steps: [
      { id: 'clarify', label: 'Clarify', state: 'done' },
      { id: 'plan', label: 'Plan', state: 'running' },
      { id: 'tasks', label: 'Tasks', state: 'pending' },
    ],
    next: { step: 'plan', command: '/speckit-plan', label: 'Run Plan' },
    ...over,
  });
  const thread: SpecThread = { mode: 'accepted', tool: 'speckit' };

  test('the mode: only with the switch on, an accepted workflow and Allow all or Assisted', () => {
    expect(autoRunMode({ send_default: 'steer', terminal: false, spec_tools: true }, 'yolo', thread)).toBeNull();
    const on = { send_default: 'steer' as const, terminal: false, spec_tools: true, spec_auto_run: true };
    expect(autoRunMode(on, 'yolo', thread)).toBe('yolo');
    expect(autoRunMode(on, 'assisted', thread)).toBe('assisted');
    expect(autoRunMode(on, 'safe', thread)).toBeNull();
    expect(autoRunMode(on, 'yolo', { mode: 'offered' })).toBeNull();
  });

  test('Converge and a looped Implement keep their forecast and Hold', () => {
    const loop = (running: string): SpecFeature =>
      feature({
        current: 'converge',
        steps: [
          { id: 'implement', label: 'Implement', state: running === 'implement' ? 'running' : 'done' },
          { id: 'converge', label: 'Converge', state: running === 'converge' ? 'running' : 'current' },
        ],
      });
    const sent = { ...thread, auto_sent: ['implement', 'converge'] };
    expect(stepAfterRunning(loop('converge'), sent)?.id).toBe('implement');
    expect(stepAfterRunning(loop('implement'), sent)?.id).toBe('converge');
    expect(blockerWords({ kind: 'critical_unclear', count: 1 })).toBe('Critical issues unclear');
  });

  test('the forecast skips a step already sent; the panel line says hold and errors', () => {
    expect(stepAfterRunning(feature(), thread)?.id).toBe('tasks');
    expect(stepAfterRunning(feature(), { ...thread, auto_sent: ['tasks'] })).toBeUndefined();
    expect(stepAfterRunning(feature({ running: false, steps: [] }), thread)).toBeUndefined();
    expect(autoRunWords('yolo', feature(), thread)?.text).toBe('starts by itself.');
    expect(autoRunWords('assisted', feature(), thread)?.text).toBe('the Decision model decides whether it starts.');
    expect(autoRunWords('yolo', feature(), { ...thread, hold: true })?.lead).toBe('Held for you.');
    const idle = feature({ running: false });
    expect(autoRunWords('yolo', idle, { ...thread, hold: true })?.text).toBe(
      'No step starts by itself until you resume.',
    );
    expect(
      autoRunWords('assisted', idle, {
        ...thread,
        wait: { kind: 'error', next: 'plan', reason: 'No Decision model is available' },
      })?.text,
    ).toBe('No Decision model is available. Plan waits for you.');
    expect(autoRunWords('yolo', idle, { ...thread, wait: { kind: 'held', next: 'tasks' } })).toBeNull();
    expect(autoRunWords(null, idle, thread)).toBeNull();
  });

  test('a due step UAM held after a restart or a refusal waits for Resume', () => {
    const idle = feature({ running: false });
    const held = (pending: SpecThread['pending']) => autoRunWords('yolo', idle, { ...thread, pending });
    expect(held({ after: 'clarify', held: 'restart' })).toMatchObject({
      lead: 'Held after UAM restarted.',
      text: 'Plan was due.',
    });
    expect(held({ after: 'clarify', held: 'sent', next: 'tasks' })).toMatchObject({
      lead: 'UAM may have sent Tasks before it restarted.',
      text: 'Check the conversation, then Resume.',
    });
    expect(held({ after: 'clarify', held: 'guard', reason: 'the last message is not confirmed.' })?.text).toBe(
      'the last message is not confirmed. Plan waits until you resume.',
    );
    expect(held({ after: 'clarify' })).toBeNull();
  });
});

describe('Settings → SDD', () => {
  test('the switch turns off and on (on under ?specauto, off by default on the service)', async () => {
    const save = vi.spyOn(api, 'updateWebSettings');
    history.replaceState(null, '', '/?specauto#settings');
    onTestFinished(() => history.replaceState(null, '', '/'));
    const { user } = renderApp();
    await screen.findByRole('heading', { level: 1, name: 'Settings' });
    await user.click(await screen.findByRole('button', { name: 'SDD', exact: true }));
    const sw = await screen.findByRole('switch', { name: 'Start the next step by itself' });
    await user.click(sw);
    expect(save).toHaveBeenCalledWith({ spec_auto_run: false });
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('false'));
    await user.click(sw);
    expect(save).toHaveBeenCalledWith({ spec_auto_run: true });
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('true'));
  });
});
