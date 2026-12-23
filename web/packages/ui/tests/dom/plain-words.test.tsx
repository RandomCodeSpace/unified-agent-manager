// What an empty place and a disabled entry say: what is true now, in few words.
import { render, screen, within } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import type { SessionSummary } from '../../src/api';
import { ChangesSheet } from '../../src/components/Changes';
import { taskMenuItems, type TaskActions } from '../../src/components/taskActions';
import { PanelWidth } from '../../src/components/ui/side-panel';
import * as data from '../../src/mock/data';
import { composer, renderApp } from './render';

const finished = () => data.seed().tasks.find((t) => t.id === 't10')! as SessionSummary;
const actions = { busy: {} } as TaskActions;
const entry = (s: SessionSummary, key: string) => taskMenuItems(s, actions, 'header').find((i) => i.key === key);

test.each<[string, Partial<SessionSummary>, string | undefined, string | undefined]>([
  ['a turn', { state: 'working' }, 'stop the turn or let it end.', 'when it is done'],
  ['a question', { state: 'awaiting_answer' }, 'answer what waits for you.', 'answer first'],
  ['a queued message', { queued: 1 }, 'send or clear the waiting message.', 'messages wait'],
  ['queued messages', { queued: 2 }, 'send or clear the 2 waiting messages.', 'messages wait'],
  ['a subagent', { subagents_running: 1 }, 'let the subagent finish or stop it.', 'subagents work'],
  ['commands', { background_tasks_running: 3 }, 'let the 3 background commands finish or stop them.', 'a command runs'],
  ['a compaction', { compacting: true }, 'wait until the compaction ends.', 'after compaction'],
  [
    'two of them',
    { state: 'working', queued: 1 },
    'stop the turn or let it end, and send or clear the waiting message.',
    'when it is done',
  ],
  // A turn waits for the owner too: both stop it, and each is said once.
  [
    'a turn with a request',
    { state: 'working', pending: 1 },
    'answer what waits for you, and stop the turn or let it end.',
    'answer first',
  ],
  [
    'a question of a waiting turn',
    { state: 'awaiting_answer', pending: 1 },
    'answer what waits for you.',
    'answer first',
  ],
  ['nothing', {}, undefined, undefined],
])('%s: Settle and Archive name only what stops them now', (_what, over, want, first) => {
  const s = { ...finished(), ...over };
  for (const key of ['settle', 'archive']) {
    const item = entry(s, key)!;
    expect(!!item.disabled).toBe(!!want);
    expect(item.title).toBe(want && `To settle or archive this thread, ${want}`);
    // The menu draws no sentence, only what comes first at the end of Settle.
    expect(item.reason ?? item.detail).toBeUndefined();
    expect(item.hint).toBe(key === 'settle' ? first : undefined);
  }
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
      memory={{ top: 0 }}
      onChanges={nothing}
      onClose={nothing}
      onClosed={nothing}
      onOpenFile={nothing}
    />,
    { wrapper: PanelWidth },
  );
  expect(await screen.findByText('This thread changed no files.')).toBeTruthy();
});
