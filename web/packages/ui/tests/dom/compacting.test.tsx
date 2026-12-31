import { render, screen, waitFor, within } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import { CountLine, liveLine, statusLine } from '../../src/components/StatusLine';
import type { SessionDetail } from '../../src/api';
import * as data from '../../src/mock/data';
import { liveLines, openTask } from './render';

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
  // The live line over the message field says it, once.
  const log = await screen.findByRole('log');
  await waitFor(() =>
    expect(liveLines().map((l) => l.textContent)).toEqual([expect.stringMatching(/^Compacting the conversation/)]),
  );
  expect(log.textContent).not.toContain('Compacting the conversation');
  expect(log.textContent).not.toContain('Thinking…');
  // The header only has the state in its name: the live line shows it.
  const header = screen.getByRole('group', { name: /^State: / });
  expect(header.getAttribute('aria-label')).toBe('State: Working');
  expect(within(header).queryByText('Working')).toBeNull();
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
  await waitFor(() => expect(liveLines()).toHaveLength(1));
  const [line] = liveLines();
  expect(line.textContent).toMatch(/^Compacting the conversation/);
  const end = within(conversation)
    .getAllByRole('button', { name: /this turn's details$/ })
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
  await waitFor(() => expect(liveLines()).toHaveLength(1));
  const [line] = liveLines();
  expect(line.textContent).toMatch(/^In the background: 2 subagents/);
  expect(line.querySelector('.nd-spinner')).not.toBeNull();
  const end = within(conversation)
    .getAllByRole('button', { name: /this turn's details$/ })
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
  expect(container.querySelector('.nd-spinner')).toBeNull();
});
