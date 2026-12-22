import { render, screen, waitFor, within } from '@testing-library/react';
import { expect, test } from 'vitest';
import { CountLine, liveLine, statusLine } from '../../src/components/StatusLine';
import type { SessionDetail } from '../../src/api';

test('while the conversation compacts, the live line says so with the breathing dot', () => {
  const session = {
    id: 't',
    state: 'working',
    compacting: true,
    items: [],
    interactions: [],
    subagents: [],
  } as unknown as SessionDetail;
  expect(statusLine(session, true, true)).toMatchObject({ kind: 'working', lead: 'Compacting the conversation' });
  // The breathing dot is the live step's mark (the transcript draws it).
  expect(liveLine(session, true)).toEqual({ mark: 'dot', phase: 'Compacting the conversation', since: undefined });
});

test("a Task compacting mid-turn says so on its turn's live line, not in the header", async () => {
  const { openTask } = await import('./render');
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
