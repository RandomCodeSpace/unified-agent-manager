// What an empty place and a disabled entry say: what is true now, in few words.
import { render, screen, within } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import type { SessionSummary } from '../../src/api';
import { ChangesSheet } from '../../src/components/Changes';
import { taskMenuItems, type TaskActions } from '../../src/components/taskActions';
import * as data from '../../src/mock/data';
import { composer, renderApp } from './render';

const finished = () => data.seed().tasks.find((t) => t.id === 't10')! as SessionSummary;
const actions = { busy: {} } as TaskActions;
const entry = (s: SessionSummary, key: string) => taskMenuItems(s, actions, 'header').find((i) => i.key === key);

test.each<[string, Partial<SessionSummary>, string | undefined]>([
  ['a turn', { state: 'working' }, 'stop the turn or let it end.'],
  ['a question', { state: 'awaiting_answer' }, 'answer what waits for you.'],
  ['a queued message', { queued: 1 }, 'send or clear the waiting message.'],
  ['queued messages', { queued: 2 }, 'send or clear the 2 waiting messages.'],
  ['a subagent', { subagents_running: 1 }, 'let the subagent finish or stop it.'],
  ['commands', { background_tasks_running: 3 }, 'let the 3 background commands finish or stop them.'],
  ['a compaction', { compacting: true }, 'wait until the compaction ends.'],
  [
    'two of them',
    { state: 'working', queued: 1 },
    'stop the turn or let it end, and send or clear the waiting message.',
  ],
  // A turn waits for the owner too: both stop it, and each is said once.
  [
    'a turn with a held message',
    { state: 'working', messages_held: 1 },
    'answer what waits for you, and stop the turn or let it end.',
  ],
  ['a question of a waiting turn', { state: 'awaiting_answer', pending: 1 }, 'answer what waits for you.'],
  ['nothing', {}, undefined],
])('%s: Settle and Archive name only what stops them now', (_what, over, want) => {
  const s = { ...finished(), ...over };
  for (const key of ['settle', 'archive']) {
    const item = entry(s, key)!;
    expect(!!item.disabled).toBe(!!want);
    expect(item.reason).toBe(want && `To settle or archive this thread, ${want}`);
  }
});

test('Close conversation says what it does, as Settle and Archive do', () => {
  expect(entry({ ...finished(), open: true }, 'close')!.detail).toBe(
    'Disconnects Copilot and keeps everything. Your next message opens it again.',
  );
});

test('before the first message the empty message box says that @ adds a file; later it does not repeat it', async () => {
  const { user } = renderApp('#new=p1');
  await screen.findByRole('textbox', { name: 'Message' });
  expect(composer().placeholder).toBe('Message… Type @ to add a file.');
  await user.click(within(await screen.findByRole('navigation', { name: 'Threads' })).getByText('Bump dependencies'));
  await screen.findByRole('region', { name: 'Conversation' });
  expect(composer().placeholder).toBe('Message…');
});

test('No Project has no files, so its message box does not name @', async () => {
  const state = data.seed();
  state.projects = state.projects.map((p) => (p.id === 'p3' ? { ...p, scratch: true } : p));
  const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
  onTestFinished(() => seed.mockRestore());
  renderApp('#new=p3');
  await screen.findByRole('textbox', { name: 'Message' });
  expect(composer().placeholder).toBe('Message…');
});

test('Changes with no file says it in one short sentence', async () => {
  const nothing = () => {};
  const at = '2026-12-01T00:00:00Z';
  render(
    <ChangesSheet
      turn={null}
      session={{ id: 's1', project_id: 'p1', created_at: at, updated_at: at, state: 'completed' } as never}
      changes={{ scope: 'task', label: 'This thread', supported: true, files: [] } as never}
      changesError={null}
      isDefaultPending={() => false}
      inline
      open
      active={false}
      onChanges={nothing}
      onClose={nothing}
      onClosed={nothing}
      onOpenFile={nothing}
    />,
  );
  expect(await screen.findByText('This thread changed no files.')).toBeTruthy();
});
