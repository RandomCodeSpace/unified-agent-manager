import { render, screen, waitFor, within } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import { CountLine, liveLine, statusLine } from '../../src/components/StatusLine';
import type { SessionDetail } from '../../src/api';
import * as data from '../../src/mock/data';
import { openTask } from './render';

test('while the conversation compacts, the live line says so with the breathing dot', () => {
  const session = {
    id: 't',
    state: 'working',
    compacting: true,
    items: [],
    interactions: [],
    subagents: [],
  } as unknown as SessionDetail;
  expect(statusLine(session, true, true)).toEqual({ kind: 'working', compacting: true });
  // The breathing dot is the live step's mark (the transcript draws it).
  expect(liveLine(session, true)).toEqual({ mark: 'dot', phase: 'Compacting the conversation', since: undefined });
});

test("a Task compacting mid-turn says so on its turn's live line, not in the header", async () => {
  await openTask('t7');
  // The live step moved from the strip to the end of the running turn (the strip's copy is the frame's to remove).
  const log = await screen.findByRole('log');
  await waitFor(() => expect(within(log).getAllByText('Compacting the conversation')).toHaveLength(1));
  expect(within(log).getByText('Compacting the conversation').closest('[data-live-line]')).not.toBeNull();
  expect(log.textContent).not.toContain('Thinking…');
  // The header keeps Working, in blue.
  const header = screen.getByRole('group', { name: /^State: / });
  expect(header.getAttribute('aria-label')).toBe('State: Working');
  expect(within(header).getByText('Working').getAttribute('data-rung')).toBe('live');
  expect(header.textContent).not.toContain('Compacting');
  expect(document.querySelector('[data-count-line]')?.textContent ?? '').not.toContain('Compacting');
});

test('a compaction between two turns has its own live line at the end, and the turn before keeps its end line', async () => {
  const state = data.seed();
  state.tasks.find((t) => t.id === 't20')!.compacting = true;
  vi.spyOn(data, 'seed').mockReturnValue(state);
  onTestFinished(() => vi.restoreAllMocks());
  await openTask('t20');
  const conversation = await screen.findByRole('region', { name: 'Conversation' });
  const line = await within(conversation).findByText('Compacting the conversation');
  expect(line.closest('[data-live-line]')).not.toBeNull();
  expect(conversation.querySelectorAll('[data-live-line]')).toHaveLength(1);
  const end = within(conversation)
    .getAllByRole('button', { name: /Show this turn's details$/ })
    .at(-1)!;
  expect(end.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test('subagents that outlive the turn have a live line of their own at the end', async () => {
  const state = data.seed();
  const thread = state.tasks.find((t) => t.id === 't20')!;
  const agent = { id: 'a1', name: 'scout', status: 'running', background: true, started_at: thread.updated_at };
  thread.subagents = [agent, { ...agent, id: 'a2' }] as typeof thread.subagents;
  thread.subagents_running = 2;
  vi.spyOn(data, 'seed').mockReturnValue(state);
  onTestFinished(() => vi.restoreAllMocks());
  await openTask('t20');
  const conversation = await screen.findByRole('region', { name: 'Conversation' });
  const line = (await within(conversation).findByText('In the background: 2 subagents')).closest('[data-live-line]')!;
  expect(line.querySelector('[data-step-mark]')).not.toBeNull();
  expect(conversation.querySelectorAll('[data-live-line]')).toHaveLength(1);
  const end = within(conversation)
    .getAllByRole('button', { name: /Show this turn's details$/ })
    .at(-1)!;
  expect(end.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test('automatic compaction beside the turn is a quiet note on the count line, not a Compacting state', () => {
  const session = {
    id: 't',
    state: 'working',
    compacting_background: true,
    turn_activity: { intent: 'Reading the files', todos: { known: false } },
    items: [],
    interactions: [],
    subagents: [],
  } as unknown as SessionDetail;
  const { container } = render(
    <CountLine
      line={statusLine(session, true, false)}
      session={session}
      counts={{}}
      showCounts
      hidden={false}
      jump={false}
      onJump={() => {}}
      onOpen={() => {}}
    />,
  );
  // The intent is the transcript's live step: the line has the note alone, in words.
  expect(container.textContent).not.toContain('Reading the files');
  expect(container.textContent).not.toContain('Compacting the conversation');
  expect(screen.getByText('Compacting in background', { selector: '.sr-only' })).toBeTruthy();
  expect(container.querySelector('[data-spinner]')).toBeNull();
});
