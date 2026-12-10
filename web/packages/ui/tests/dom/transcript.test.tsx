import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { ApiContext } from '../../src/ApiContext';
import {
  ApiError,
  api,
  type ChildEvent,
  type ChildThread,
  type Item,
  type SessionDetail,
  type SessionSummary,
  type SnapshotData,
  type TurnTiming,
  type TurnTodos,
} from '../../src/api';
import { Markdown } from '../../src/components/common';
import { EChart } from '../../src/components/EChart';
import { chartOption } from '../../src/lib/chart';
import { ToolDetails, ToolRow, Transcript, replyEnds } from '../../src/components/Transcript';
import { TaskActionsContext, TaskList, type TaskActions } from '../../src/components/taskActions';
import { VisualBoundary } from '../../src/components/VisualBoundary';
import { composer, fill, log, openMenu, openSubagentIndex, openTask, renderApp } from './render';

/** Opens a <details> as a click on its summary does (jsdom fires no toggle of its own). */
/** A uam note's line: it opens with the mark and reads UAM, so its text spans elements. */
const noteLine = (text: RegExp) => (_: string, node: Element | null) =>
  node?.tagName === 'P' && text.test(node.textContent ?? '');

function openFold(fold: HTMLDetailsElement) {
  fold.open = true;
  fireEvent(fold, new Event('toggle'));
}

const conversation = () =>
  document.querySelector<HTMLElement>('section[aria-label="Conversation"]') ??
  screen.getByRole('region', { name: 'Conversation' });
/** The sign-off of the turn `el` is in: after its last reply's last words, else at the turn's foot. */
const headOf = (el: Element) =>
  el.closest('[data-reply]')!.querySelector('[data-history-anchor^="turn-head-"]') as HTMLElement;
/** What holds the sign-off of the turn `el` is in: the reply's slot, else its own line. */
const cardOf = (el: Element) => headOf(el).parentElement as HTMLElement;
/** The ended turn's outcome in its card (copy, the turn's menu, its chips), if the card has one. */
const outcomeOf = (el: Element) =>
  within(cardOf(el)).queryByRole('button', { name: 'Copy message' }) ? cardOf(el) : null;
/** A foot of the reply block `el` is in, if it has one: replies have none, the turn card copies them. */
const footOf = (el: Element) => el.closest('.group\\/copy')?.querySelector(':scope > [data-foot]') ?? null;

describe('messages', () => {
  const notes =
    'uam thread: Thread "Fix \\"login\\"" (child-1), which you started, ended its turn: completed. Files changed: 2. Its last reply:\nRaw child reply\n\nwith a second paragraph\n\nuam thread: Thread "Docs" (child-2), which you started, was settled.\nuam trail: Thread "Docs" (child-2) edited a.go 3 min ago and is still running. Re-read it first.\nuam budget: this Thread is close to the spending limit its owner set.';
  const drawing =
    'The user edited docs/b.drawio since your version (v1 → v2):\n~ node "API" renamed "Gateway"\nNow 3 nodes, 2 edges. Build on the user\'s version; uam_diagram_read for the full diagram.\n\nThe user selected in docs/b.drawio: "Gateway", edge "Gateway" → "DB" (id e1). Their message refers to these.';
  // The journal hands notices back with line breaks as spaces.
  test.each([
    ['as sent', (s: string) => s],
    ['from the journal', (s: string) => s.replaceAll('\n', ' ')],
  ])('uam notes link the thread and leave replies and drawing changes to the agent (%s)', (_, form) => {
    const select = vi.fn();
    const items: Item[] = [
      { id: 'u', kind: 'user', time: '2026-10-09T00:00:00Z', text: 'Split the work' },
      { id: 'n', kind: 'notice', time: '2026-10-09T00:00:01Z', text: form(notes) },
      { id: 'd', kind: 'notice', time: '2026-10-09T00:00:02Z', text: form(drawing) },
    ];
    const view = render(
      <TaskActionsContext.Provider value={{ select } as unknown as TaskActions}>
        <Transcript
          sessionId="s"
          items={items}
          interactions={[]}
          subagents={[]}
          live={false}
          working={false}
          provider="copilot"
          workdir="/w"
        />
      </TaskActionsContext.Provider>,
    );
    expect(view.queryByText(/Raw child reply|second paragraph|Re-read it first|renamed|uam_diagram_read/)).toBeNull();
    expect(view.getByText('ended its turn: completed. Files changed: 2.', { exact: false })).toBeTruthy();
    expect(view.getByText('was settled.', { exact: false })).toBeTruthy();
    expect(view.getByText('3 min ago and is still running.', { exact: false }).textContent).toBe(
      'Thread Docs edited a.go 3 min ago and is still running.',
    );
    expect(view.getByText(noteLine(/^UAM budget: this Thread is close/)).querySelector('svg')).toBeTruthy();
    expect(view.getByText('You edited', { exact: false }).textContent).toBe('You edited docs/b.drawio (v1 → v2).');
    expect(view.getByText('You selected', { exact: false }).textContent).toBe(
      'You selected "Gateway", edge "Gateway" → "DB" (id e1) in docs/b.drawio.',
    );
    fireEvent.click(view.getByRole('button', { name: 'Fix "login"' }));
    for (const docs of view.getAllByRole('button', { name: 'Docs' })) fireEvent.click(docs);
    expect(select.mock.calls).toEqual([['child-1'], ['child-2'], ['child-2']]);
  });

  test.each([
    ['as sent', (s: string) => s],
    ['from the journal', (s: string) => s.replaceAll('\n', ' ')],
  ])('a uam memory note is one line that opens to what uam pinned (%s)', (_, form) => {
    const memory =
      'uam memory: your conversation was compacted, and uam pinned what its summary may have dropped. Earlier turns stay searchable word for word.\n\nNotes quoted from the conversation:\n- constraint: "Never touch the vendored folder"';
    const items: Item[] = [
      { id: 'u', kind: 'user', time: '2026-10-09T00:00:00Z', text: 'Go on' },
      {
        id: 'n',
        kind: 'notice',
        time: '2026-10-09T00:00:01Z',
        text: form(`${memory}\nuam budget: this Thread is close to the spending limit its owner set.`),
      },
    ];
    const view = render(
      <Transcript
        sessionId="s"
        items={items}
        interactions={[]}
        subagents={[]}
        live={false}
        working={false}
        provider="copilot"
        workdir="/w"
      />,
    );
    const summary = view.getByText(
      'Your conversation was compacted, and uam pinned what its summary may have dropped.',
    );
    expect(summary.tagName).toBe('SUMMARY');
    expect(summary.closest('details')!.textContent).toContain('constraint: "Never touch the vendored folder"');
    expect(view.getByText(noteLine(/^UAM budget: this Thread is close/))).toBeTruthy();
  });

  test("the CLI's resume warning folds to one line that opens to its whole text", () => {
    const warning =
      'Warning: 1 tool call(s) had no recorded result at resume. Files or other state may be partially changed. Completed tool results were retained; unresolved operations were not automatically retried. Verify the current state before continuing.';
    const items: Item[] = [
      { id: 'u', kind: 'user', time: '2026-10-09T00:00:00Z', text: 'Go on' },
      { id: 'n', kind: 'notice', time: '2026-10-09T00:00:01Z', text: warning },
      { id: 'n2', kind: 'notice', time: '2026-10-09T00:00:02Z', text: warning.replace('1 tool', '3 tool') },
    ];
    const view = render(
      <Transcript
        sessionId="s"
        items={items}
        interactions={[]}
        subagents={[]}
        live={false}
        working={false}
        provider="copilot"
        workdir="/w"
      />,
    );
    const summary = view.getByText('1 tool call had no result at resume');
    expect(summary.tagName).toBe('SUMMARY');
    const details = summary.closest('details')!;
    expect(details.open).toBe(false);
    expect(details.textContent).toContain('Verify the current state before continuing.');
    expect(view.getByText('3 tool calls had no result at resume').tagName).toBe('SUMMARY');
  });

  test('skill invocation notices stay visible and ordered in turns', () => {
    const items: Item[] = [
      { id: 'u', kind: 'user', time: '2026-10-09T00:00:00Z', text: 'Review the change' },
      { id: 's1', kind: 'notice', time: '2026-10-09T00:00:01Z', text: 'Skill: ` uam `' },
      { id: 's2', kind: 'notice', time: '2026-10-09T00:00:02Z', text: 'Skill: ` uam `' },
      {
        id: 's3',
        kind: 'notice',
        time: '2026-10-09T00:00:03Z',
        text: 'Skill: `` my_skill*[docs](https://example.test)<b>` ``',
      },
      { id: 'a', kind: 'assistant', time: '2026-10-09T00:00:04Z', text: 'Reviewed.' },
    ];
    const view = render(
      <Transcript
        sessionId="s"
        items={items}
        interactions={[]}
        subagents={[]}
        live
        working={false}
        provider="copilot"
        workdir="/w"
        liveCard
      />,
    );
    const label = (text: string) => (_: string, el: Element | null) => el?.tagName === 'P' && el.textContent === text;
    const repeated = view.getAllByText(label('Skill: uam'));
    expect(repeated).toHaveLength(2);
    expect(repeated[0].compareDocumentPosition(repeated[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const named = view.getByText(label('Skill: my_skill*[docs](https://example.test)<b>`'));
    expect(named.closest('.text-caption')).toBeTruthy();
    expect(repeated[1].compareDocumentPosition(named) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(named.compareDocumentPosition(view.getByText('Reviewed.')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(view.queryByRole('link')).toBeNull();
    expect(view.queryByRole('button', { name: 'Show full message' })).toBeNull();
  });

  test('native completion decisions remain visible in history', () => {
    const items: Item[] = [
      { id: 'u', kind: 'user', text: 'Fix the parser', time: '2026-10-09T10:00:00Z' },
      { id: 'a', kind: 'assistant', text: 'Fixed the parser.', time: '2026-10-09T10:00:01Z' },
      ...(['accepted', 'rejected', 'blocked', 'unknown'] as const).map((decision, index): Item => ({
        id: `receipt-${index}`,
        kind: 'notice',
        time: `2026-10-09T10:00:0${index + 2}Z`,
        text: `${decision === 'unknown' ? 'Completion decision unknown' : `Completion ${decision}`} · Summary: \` Native summary ${index} \` · Reason: \` Exact native reason ${index} \` · Blocker kind: \` permission \` · Blocker reason: \` user_denied \` · Resumable: ${index % 2 ? 'yes' : 'no'}`,
        completion: {
          decision,
          user_item_id: 'u',
          summary: `Native summary ${index}`,
          reason: `Exact native reason ${index}`,
          blocker: { kind: 'permission', reason: 'user_denied', resumable: index % 2 === 1 },
        },
        compact: { has_text: false, has_reasoning: false },
      })),
    ];
    const view = render(
      <Transcript
        sessionId="completion-task"
        items={items}
        interactions={[]}
        subagents={[]}
        live={false}
        working={false}
        provider="copilot"
        workdir="/w"
      />,
    );
    expect(view.getByText('Fixed the parser.')).toBeTruthy();
    const rows = items.slice(2).map((item, index) => {
      // A receipt of older uam also wrote the summary into its line: it shows once, under the line.
      const row = view.getByText(`Exact native reason ${index}`).closest('p')!;
      expect(row.textContent).not.toContain('Summary');
      // Shut, the fold holds no parsed summary; opened, it is there once.
      const fold = view.getAllByText('Summary')[index].closest('details')!;
      expect(fold.open).toBe(false);
      expect(within(fold).getByText('Summary').closest('summary')).toBeTruthy();
      expect(view.queryByText(`Native summary ${index}`)).toBeNull();
      openFold(fold);
      expect(view.getByText(`Native summary ${index}`).tagName).toBe('P');
      expect(within(row).getByText(`Exact native reason ${index}`).tagName).toBe('CODE');
      expect(within(row).getByText('permission').tagName).toBe('CODE');
      expect(within(row).getByText('user_denied').tagName).toBe('CODE');
      expect(row.textContent).toContain(`Resumable: ${item.completion!.blocker!.resumable ? 'yes' : 'no'}`);
      return row;
    });
    expect(rows).toHaveLength(4);
    for (let index = 1; index < rows.length; index++) {
      expect(rows[index - 1].compareDocumentPosition(rows[index]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(view.queryByText('Loading the full message…')).toBeNull();
  });

  test('an accepted completion shows its whole summary as Markdown, folded under the line', () => {
    const summary = `## What changed\n\n> [!WARNING]\n> The example is a design draft.\n\n${Array.from({ length: 40 }, (_, i) => `- step ${i + 1} of the work`).join('\n')}\n\nThe last words of the summary.`;
    const items: Item[] = [
      { id: 'u', kind: 'user', text: 'Fix the parser', time: '2026-10-09T10:00:00Z' },
      { id: 'a', kind: 'assistant', text: 'Fixed the parser.', time: '2026-10-09T10:00:01Z' },
      {
        id: 'receipt',
        kind: 'notice',
        time: '2026-10-09T10:00:02Z',
        text: 'Completion accepted',
        completion: { decision: 'accepted', user_item_id: 'u', summary },
      },
    ];
    const view = render(
      <Transcript
        sessionId="completion-task"
        items={items}
        interactions={[]}
        subagents={[]}
        live={false}
        working={false}
        provider="copilot"
        workdir="/w"
      />,
    );
    expect(view.getByText('Completion accepted')).toBeTruthy();
    const fold = view.getByText('Summary').closest('details')!;
    expect(fold.open).toBe(false);
    // Nothing of the summary is parsed or mounted until the fold opens.
    expect(within(fold).queryAllByRole('listitem')).toHaveLength(0);
    expect(fold.children).toHaveLength(1);
    openFold(fold);
    expect(within(fold).getByRole('heading', { name: 'What changed' })).toBeTruthy();
    expect(within(fold).getAllByRole('listitem')).toHaveLength(40);
    expect(within(fold).getByText('The last words of the summary.').tagName).toBe('P');
    expect(fold.querySelector('code')).toBeNull();
  });

  test('a receipt whose summary an older uam also sent as the reply shows it once', () => {
    const items: Item[] = [
      { id: 'u', kind: 'user', text: 'Fix the parser', time: '2026-10-09T10:00:00Z' },
      { id: 'completion-reply:receipt', kind: 'assistant', text: 'Fixed the parser.', time: '2026-10-09T10:00:02Z' },
      {
        id: 'receipt',
        kind: 'notice',
        time: '2026-10-09T10:00:02Z',
        text: 'Completion accepted · Summary: ` Fixed the parser. `',
        completion: { decision: 'accepted', user_item_id: 'u', summary: 'Fixed the parser.' },
      },
    ];
    const view = render(
      <Transcript
        sessionId="completion-task"
        items={items}
        interactions={[]}
        subagents={[]}
        live={false}
        working={false}
        provider="copilot"
        workdir="/w"
      />,
    );
    expect(view.getByText('Completion accepted')).toBeTruthy();
    expect(view.getAllByText('Fixed the parser.')).toHaveLength(1);
    expect(view.queryByText('Summary')).toBeNull();
  });

  test('an empty autopilot continuation is a note, not an empty message of the owner', () => {
    const items: Item[] = [
      { id: 'u', kind: 'user', text: 'Two steps please', time: '2026-10-09T10:00:00Z' },
      { id: 'a', kind: 'assistant', text: 'Step one done.', time: '2026-10-09T10:00:01Z' },
      { id: 'auto', kind: 'user', delivery: 'autopilot', text: '', time: '2026-10-09T10:00:02Z' },
      { id: 'b', kind: 'assistant', text: 'Step two done.', time: '2026-10-09T10:00:03Z' },
      { id: 'auto-text', kind: 'user', delivery: 'autopilot', text: 'Keep going', time: '2026-10-09T10:00:04Z' },
    ];
    const view = render(
      <Transcript
        sessionId="autopilot-task"
        items={items}
        interactions={[]}
        subagents={[]}
        live={false}
        working={false}
        provider="copilot"
        workdir="/w"
      />,
    );
    expect(view.queryByText('No text')).toBeNull();
    const note = view.getByText('Autopilot continued.');
    expect(note.closest('.text-muted')).toBeTruthy();
    expect(note.closest('.bg-bubble')).toBeNull();
    // A continuation that carries text keeps its bubble and caption.
    expect(view.getByText('Keep going').closest('.bg-bubble')).toBeTruthy();
    expect(
      within(view.getByText('Keep going').closest('.bg-bubble') as HTMLElement).getByText('Autopilot'),
    ).toBeTruthy();
  });

  test("a turn's last reply shows receipts only for claims its record proves wrong", () => {
    const timing: TurnTiming = {
      id: 't',
      user_item_id: 'u',
      started_at: '2026-10-09T00:00:00Z',
      ended_at: '2026-10-09T00:00:09Z',
      state: 'completed',
    };
    const base: Item[] = [
      { id: 'u', kind: 'user', time: '2026-10-09T00:00:00Z', text: 'Fix it and test it' },
      {
        id: 'e',
        kind: 'tool',
        time: '2026-10-09T00:00:01Z',
        tool: { name: 'edit', status: 'completed', input: JSON.stringify({ path: 'internal/web/charts.go' }) },
      },
    ];
    const green: Item = {
      id: 'b',
      kind: 'tool',
      time: '2026-10-09T00:00:02Z',
      tool: {
        name: 'bash',
        status: 'completed',
        input: JSON.stringify({ command: 'go test ./internal/web' }),
        exit_code: 0,
        output: 'ok',
      },
    };
    const reply = (text: string): Item => ({ id: 'a', kind: 'assistant', time: '2026-10-09T00:00:08Z', text });
    const view = render(
      <Transcript
        sessionId="s"
        items={[...base, green, reply('Changed `charts.go` and ran `go test ./internal/web`; all tests pass.')]}
        interactions={[]}
        subagents={[]}
        live={false}
        working={false}
        provider="copilot"
        workdir="/w"
        turnTimings={[timing]}
      />,
    );
    // Every claim holds: nothing.
    expect(view.queryByText(/match the record/)).toBeNull();
    expect(view.queryByRole('list', { name: 'Receipts' })).toBeNull();
    // No test ran this turn: an earlier turn's result restated is not a contradiction, so still nothing.
    view.rerender(
      <Transcript
        sessionId="s"
        items={[...base, reply('Changed `charts.go`; all tests pass.')]}
        interactions={[]}
        subagents={[]}
        live={false}
        working={false}
        provider="copilot"
        workdir="/w"
        turnTimings={[timing]}
      />,
    );
    expect(view.queryByRole('list', { name: 'Receipts' })).toBeNull();
    // The test run failed: that claim alone is stamped.
    const red: Item = { ...green, tool: { ...green.tool!, status: 'failed', exit_code: 1, output: 'FAIL' } };
    view.rerender(
      <Transcript
        sessionId="s"
        items={[...base, red, reply('Changed `charts.go`; all tests pass.')]}
        interactions={[]}
        subagents={[]}
        live={false}
        working={false}
        provider="copilot"
        workdir="/w"
        turnTimings={[timing]}
      />,
    );
    const stamps = within(view.getByRole('list', { name: 'Receipts' }))
      .getAllByRole('listitem')
      .map((li) => li.textContent);
    expect(stamps).toEqual(['all tests passlast test run exit 1']);
    // A reply that makes no claim gets nothing.
    view.rerender(
      <Transcript
        sessionId="s"
        items={[...base, reply('Done.')]}
        interactions={[]}
        subagents={[]}
        live={false}
        working={false}
        provider="copilot"
        workdir="/w"
        turnTimings={[timing]}
      />,
    );
    expect(view.queryByRole('list', { name: 'Receipts' })).toBeNull();
    expect(view.queryByText(/claims? match/)).toBeNull();
  });

  test("a test tally is drawn over the agent's counts, never over a user message", () => {
    const items: Item[] = [
      { id: 'u', kind: 'user', time: '2026-10-09T00:00:00Z', text: 'Last time: 3 passed, 1 failed' },
      { id: 'a', kind: 'assistant', time: '2026-10-09T00:00:01Z', text: 'Ran the suite: 5 passed, 2 skipped.' },
    ];
    const view = render(
      <Transcript
        sessionId="s"
        items={items}
        interactions={[]}
        subagents={[]}
        live={false}
        working={false}
        provider="copilot"
        workdir="/w"
      />,
    );
    expect([...view.container.querySelectorAll('.md-counts')].map((p) => p.textContent)).toEqual([
      '2 skipped · 5 passed',
    ]);
    expect(view.getByText('Last time: 3 passed, 1 failed')).toBeTruthy();
  });

  test('user and assistant messages render as Markdown with code, links and attachments', async () => {
    await openTask('t3');
    const view = log();
    expect(view.getByText('Add a line to', { exact: false })).toBeTruthy();
    // Inline code and a fenced block from the assistant's answer.
    expect(view.getAllByText('uam doctor').some((el) => el.tagName === 'CODE')).toBe(true);
    expect(conversation().textContent).toContain('terminal  Windows Terminal · wide glyphs');
    // A user message's uploads: an image thumbnail, a text file and one no longer stored.
    expect(view.getByRole('button', { name: 'Open dumb-terminal.png' })).toBeTruthy();
    expect(view.getByText('doctor-output.txt')).toBeTruthy();
    expect(view.getByText('earlier-run.png')).toBeTruthy();
  });

  test('a message ends in its foot: the copy glyph and its clock time, the full date in the tooltip', async () => {
    await openTask('t3');
    const bubble = log().getByText('Add a line to', { exact: false }).closest('[data-history-anchor]') as HTMLElement;
    const time = within(bubble).getByRole('time') as HTMLTimeElement;
    const at = new Date(time.dateTime);
    expect(time.textContent).toBe(at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }));
    expect(time.title).toBe(at.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }));
    // The foot holds the copy button beside it, under the bubble.
    const foot = time.parentElement!;
    expect(within(foot).getByRole('button', { name: 'Copy message' })).toBeTruthy();
    expect(
      within(bubble).getByText('Add a line to', { exact: false }).compareDocumentPosition(foot) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // Hover only, out of the flow, in the muted stamp (css.test.mjs): the row sits on the gap under the block.
  });

  test("the turn's sign-off follows its reply and says how long it took; when it ended and its time split are the tip, its tokens are in the waybill", async () => {
    await openTask('t3');
    const reply = log().getByText('Done.', { exact: false });
    const head = headOf(reply);
    expect(reply.compareDocumentPosition(head) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const took = within(head).getByRole('button', { name: /^Took .+\. Show this turn's waybill$/ });
    // The model's own time first in the split (mock t3: 41.2 s of generation).
    expect(took.title).toMatch(/^Ended .+ · model 41s/);
    expect(head.textContent).not.toContain('tokens');
    expect(within(head).queryByRole('time')).toBeNull();
    // The user's bubble carries the time alone.
    const bubble = log().getByText('Add a line to', { exact: false }).closest('[data-history-anchor]') as HTMLElement;
    expect(within(bubble).getByRole('time').parentElement!.textContent).not.toContain('tokens');
  });

  test("an ended turn's sign-off holds its outcome and copy, no reply has a foot; it says how long the turn took, or that it works with its tokens so far", () => {
    const at = (s: number) => `2026-10-05T10:00:${String(s).padStart(2, '0')}Z`;
    const items: Item[] = [
      { id: 'u1', kind: 'user', time: at(0), text: 'Hello' },
      { id: 'a1', kind: 'assistant', time: at(2), text: 'Looking.' },
      { id: 'a2', kind: 'assistant', time: at(5), text: 'Found it.' },
      { id: 'u2', kind: 'user', time: at(10), text: 'Fix it' },
      { id: 'a3', kind: 'assistant', time: at(12), text: 'On it.' },
      { id: 'a4', kind: 'assistant', time: at(15), text: 'Patching.' },
    ];
    const turnTimings = [
      {
        id: 't1',
        user_item_id: 'u1',
        started_at: at(0),
        ended_at: at(6),
        state: 'completed' as const,
        input_tokens: 1000,
        output_tokens: 940,
        generation_ms: 4000,
      },
      {
        id: 't2',
        user_item_id: 'u2',
        started_at: at(10),
        state: 'working' as const,
        input_tokens: 2000,
        output_tokens: 610,
        generation_ms: 3000,
      },
    ];
    const view = render(
      <Transcript
        sessionId="s"
        items={items}
        turnTimings={turnTimings}
        interactions={[]}
        subagents={[]}
        live
        working
        provider="copilot"
        workdir="/w"
        liveCard
      />,
    );
    const took = (text: string) => within(headOf(view.getByText(text))).getByRole('button', { name: /^Took / });
    // The ended turn: its sign-off says how long it took, ended when in the tip, and copies its last reply; no reply has a foot.
    expect(footOf(view.getByText('Looking.'))).toBeNull();
    expect(footOf(view.getByText('Found it.'))).toBeNull();
    expect(outcomeOf(view.getByText('Found it.'))).toBeTruthy();
    expect(took('Found it.').textContent).toBe('Took 6s');
    expect(took('Found it.').title).toMatch(/^Ended .+ · model 4s$/);
    // The working turn: no outcome yet; its sign-off, a line of its own after the reply, works on with the tokens counted so far, live.
    const working = headOf(view.getByText('Patching.'));
    expect(outcomeOf(view.getByText('Patching.'))).toBeNull();
    expect(working.closest('.md-sign')).toBeNull();
    expect(
      view.getByText('Patching.').compareDocumentPosition(working) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(working.textContent).toMatch(/^Working/);
    expect(working.textContent).toContain('610 tokens·203 tok/s');
    expect(within(working).queryByRole('button', { name: /tokens|Took/ })).toBeNull();
    // Once it ends, its sign-off follows its last reply with the outcome.
    view.rerender(
      <Transcript
        sessionId="s"
        items={items}
        turnTimings={[
          turnTimings[0],
          {
            ...turnTimings[1],
            ended_at: at(16),
            state: 'completed' as const,
            output_tokens: 1210,
            generation_ms: 5000,
          },
        ]}
        interactions={[]}
        subagents={[]}
        live
        working={false}
        provider="copilot"
        workdir="/w"
        liveCard
      />,
    );
    expect(footOf(view.getByText('Patching.'))).toBeNull();
    expect(outcomeOf(view.getByText('Patching.'))).toBeTruthy();
    expect(took('Patching.').textContent).toBe('Took 6s');
  });

  test("an ended turn's foot keeps its identity while the next reply streams, so that reply's row is not drawn again", () => {
    const at = (s: number) => `2026-10-05T10:00:${String(s).padStart(2, '0')}Z`;
    const items: Item[] = [
      { id: 'u1', kind: 'user', time: at(0), text: 'Hello' },
      { id: 'a1', kind: 'assistant', time: at(2), text: 'Found it.' },
      { id: 'u2', kind: 'user', time: at(10), text: 'Fix it' },
      { id: 'a2', kind: 'assistant', time: at(12), text: 'Patching' },
    ];
    const timings = [
      {
        id: 't1',
        user_item_id: 'u1',
        started_at: at(0),
        ended_at: at(6),
        state: 'completed' as const,
        output_tokens: 940,
      },
      { id: 't2', user_item_id: 'u2', started_at: at(10), state: 'working' as const },
    ];
    const before = replyEnds(items, timings, true);
    const streamed = replyEnds([...items.slice(0, -1), { ...items[3], text: 'Patching the test' }], timings, true);
    expect(streamed?.get('a1')).toBe(before?.get('a1'));
    expect(streamed?.has('a2')).toBe(false);
    // A new timing for the turn is a new foot.
    expect(replyEnds(items, [{ ...timings[0], output_tokens: 1000 }, timings[1]], true)?.get('a1')).not.toBe(
      before?.get('a1'),
    );
  });

  test('a turn that changed the todo list shows it as blocks in its card and opens the list as the turn left it', async () => {
    const user = userEvent.setup();
    const at = (s: number) => `2026-10-05T10:00:${String(s).padStart(2, '0')}Z`;
    const items: Item[] = [
      { id: 'u1', kind: 'user', time: at(0), text: 'Plan the site' },
      { id: 'a1', kind: 'assistant', time: at(5), text: 'Planned.' },
    ];
    const timing: TurnTiming = {
      id: 't1',
      user_item_id: 'u1',
      started_at: at(0),
      ended_at: at(6),
      state: 'completed',
      output_tokens: 940,
      todo: { done: 1, total: 4, blocked: 1, in_progress: 1, pending: 1, open: 2 },
    };
    const snap: TurnTodos = {
      timing_id: 't1',
      ended_at: at(6),
      counts: timing.todo!,
      todos: [
        { id: 'z', title: 'Sign in to the registry', status: 'blocked', note: 'No token on this machine' },
        {
          id: 'y',
          title: 'Build the index page',
          status: 'in_progress',
          agent_id: 'sub-1',
          agent: 'Index page writer',
        },
        { id: 'p', title: 'Write the README', status: 'pending' },
        { id: 'w', title: 'Plan the pages', status: 'done' },
      ],
    };
    const turnTodos = vi.fn(async () => snap);
    const draw = (timings: TurnTiming[], sessionId = 'todo-task') => (
      <ApiContext.Provider value={{ ...api, turnTodos }}>
        <Transcript
          sessionId={sessionId}
          items={items}
          turnTimings={timings}
          interactions={[]}
          subagents={[]}
          live={false}
          working={false}
          provider="copilot"
          workdir="/w"
          liveCard
        />
      </ApiContext.Provider>
    );
    const view = render(draw([timing]));
    const button = screen.getByRole('button', {
      name: 'Todo at the end of this turn: 1 of 4 done, 1 in progress, 1 blocked, 1 to do',
    });
    expect(button.getAttribute('aria-haspopup')).toBe('dialog');
    // "Todo", then a block per stage: its glyph and count in its tone, its words for a screen reader.
    expect(button.parentElement!.firstElementChild!.textContent).toBe('Todo');
    const block = (title: string) => within(button).getByTitle(title);
    for (const [title, tone] of [
      ['1 done', 'success'],
      ['1 blocked', 'warning'],
      ['1 to do', 'none'],
    ]) {
      expect(block(title).dataset.tone).toBe(tone);
      // A fact: its fill is neutral (css.test.mjs), the tone is on its glyph.
      expect(block(title).querySelector('svg')).toBeTruthy();
    }
    // The turn has ended, so nothing is in progress any more: that block keeps its glyph without the accent.
    expect(block('1 in progress').dataset.tone).not.toBe('accent');
    expect(block('1 in progress').querySelector('svg')).toBeTruthy();
    // In the turn card's outcome row, in the flow and always in view (css.test.mjs).
    expect(button.closest('[data-outcome]')).not.toBeNull();

    await user.click(button);
    const reader = await screen.findByRole('dialog', { name: 'Todo at the end of this turn' });
    expect(button.getAttribute('aria-controls')).toBe(reader.id);
    await waitFor(() => expect(document.activeElement).toBe(within(reader).getByRole('heading', { name: 'Todo' })));
    const clock = new Date(at(6)).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    expect(await within(reader).findByText(`As this turn left it, ${clock} · 2 left open`)).toBeTruthy();
    expect(turnTodos).toHaveBeenCalledWith('todo-task', 't1', expect.any(AbortSignal));
    expect(within(reader).getByRole('region', { name: 'Blocked' }).textContent).toBe(
      'Blocked1Sign in to the registryNo token on this machine, Blocked',
    );
    // The live reader's stages, in its order.
    expect(
      within(reader)
        .getAllByRole('region')
        .map((r) => r.getAttribute('aria-label')),
    ).toEqual(['In progress', 'Blocked', 'To do', 'Done']);
    expect(within(reader).getByRole('region', { name: 'In progress' }).textContent).toBe(
      'In progress1Build the index page, by Index page writer, In progress',
    );
    expect(within(reader).getByRole('region', { name: 'To do' }).textContent).toBe('To do1Write the README, To do');
    expect(within(reader).getByRole('region', { name: 'Done' }).textContent).toBe('Done1Plan the pages, Done');
    expect(within(reader).getByText('Kept by uam when the turn ended')).toBeTruthy();
    expect(within(reader).getByText('Esc')).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(button);

    // Opened again, even from a new foot, it reads the copy kept in memory.
    view.rerender(draw([{ ...timing }]));
    await user.click(screen.getByRole('button', { name: /^Todo at the end of this turn/ }));
    expect(await screen.findByText('Kept by uam when the turn ended')).toBeTruthy();
    expect(turnTodos).toHaveBeenCalledTimes(1);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // A list no longer kept says so; a turn that did not change the list has nothing in its foot.
    turnTodos.mockRejectedValueOnce(new ApiError(404, 'no todo list was kept for that turn'));
    view.rerender(draw([timing], 'other-task'));
    await user.click(screen.getByRole('button', { name: /^Todo at the end of this turn/ }));
    expect(await screen.findByText('This turn’s list is no longer kept')).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // Counts kept before uam split in progress from to do: the open rows stay one count.
    view.rerender(draw([{ ...timing, todo: { done: 1, total: 4, blocked: 1, open: 2 } }]));
    expect(
      within(
        screen.getByRole('button', { name: 'Todo at the end of this turn: 1 of 4 done, 1 blocked, 2 left open' }),
      ).getByTitle('2 open').textContent,
    ).toBe('2 open2 open');
    view.rerender(draw([{ ...timing, todo: undefined }]));
    expect(screen.queryByRole('button', { name: /^Todo at the end of this turn/ })).toBeNull();
    expect(screen.getByText('Planned.').closest('[data-history-anchor]')!.parentElement!.textContent).not.toContain(
      'Todo',
    );
  });

  test("a phone opens a turn's list as a sheet with a close button", async () => {
    const happy = (window as unknown as { happyDOM: { setViewport: (v: { width: number; height: number }) => void } })
      .happyDOM;
    happy.setViewport({ width: 390, height: 844 });
    try {
      const user = userEvent.setup();
      const at = (s: number) => `2026-10-05T10:00:${String(s).padStart(2, '0')}Z`;
      const timing: TurnTiming = {
        id: 't1',
        user_item_id: 'u1',
        started_at: at(0),
        ended_at: at(6),
        state: 'completed',
        todo: { done: 2, total: 2 },
      };
      const turnTodos = vi.fn(async (): Promise<TurnTodos> => ({
        timing_id: 't1',
        ended_at: at(6),
        counts: { done: 2, total: 2 },
        todos: [
          { id: 'a', title: 'One', status: 'done' },
          { id: 'b', title: 'Two', status: 'done' },
        ],
      }));
      render(
        <ApiContext.Provider value={{ ...api, turnTodos }}>
          <Transcript
            sessionId="phone-task"
            items={[
              { id: 'u1', kind: 'user', time: at(0), text: 'Go' },
              { id: 'a1', kind: 'assistant', time: at(5), text: 'Went.' },
            ]}
            turnTimings={[timing]}
            interactions={[]}
            subagents={[]}
            live={false}
            working={false}
            provider="copilot"
            workdir="/w"
            liveCard
          />
        </ApiContext.Provider>,
      );
      await user.click(screen.getByRole('button', { name: 'Todo at the end of this turn: 2 of 2 done' }));
      const sheet = await screen.findByRole('dialog', { name: 'Todo at the end of this turn' });
      expect(await within(sheet).findByText(/^As this turn left it, .* · all done$/)).toBeTruthy();
      expect(within(sheet).queryByText('Esc')).toBeNull();
      await user.click(within(sheet).getByRole('button', { name: 'Close' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    } finally {
      happy.setViewport({ width: 1024, height: 768 });
    }
  });

  test('a line break typed with Shift+Enter stays a line break in the sent message', async () => {
    const { user } = await openTask('t3');
    await user.type(composer(), 'first line{Shift>}{Enter}{/Shift}second line');
    await user.keyboard('{Enter}');
    const first = await log().findByText(/^first line/);
    expect(first.tagName).toBe('P');
    expect(first.querySelectorAll('br')).toHaveLength(1);
    expect(first.textContent).toBe('first line\nsecond line');
  });

  test('an agent reply keeps CommonMark: a single newline is not a line break', () => {
    const view = render(<Markdown text={'first line\nsecond line'} />);
    const p = view.container.querySelector('p');
    expect(p?.querySelector('br')).toBeNull();
    expect(p?.textContent).toBe('first line\nsecond line');
  });

  test('HTML comments are never shown; other raw HTML stays as text', () => {
    const view = render(
      <Markdown text={'<!-- a note to the writer -->\n\nText <!-- inline --> after.\n\n<b>raw</b>'} />,
    );
    expect(view.container.textContent).not.toContain('<!--');
    expect(view.container.textContent).not.toContain('a note to the writer');
    expect(view.container.textContent).toContain('Text  after.');
    expect(view.container.textContent).toContain('<b>raw</b>');
  });

  test('an https image from another site loads on request with no referrer and links to itself; an http one stays a link card', () => {
    const view = render(<Markdown text={'![chart](https://example.com/a.png)\n\n![old](http://example.com/b.png)'} />);
    fireEvent.click(view.getByRole('button', { name: 'Load image from example.com' }));
    const img = view.getByRole('img', { name: 'chart' });
    expect(img.getAttribute('src')).toBe('https://example.com/a.png');
    expect(img.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(img.closest('a')?.getAttribute('href')).toBe('https://example.com/a.png');
    expect(view.queryByRole('img', { name: 'old' })).toBeNull();
    expect(view.getByRole('link', { name: /old/ }).getAttribute('href')).toBe('http://example.com/b.png');
  });

  test('links open outside, and images in the project open in the viewer', async () => {
    const { user } = await openTask('t1');
    const link = log().getByRole('link', { name: 'original report' });
    expect(link.getAttribute('href')).toBe('https://example.com/issue/56.png');
    expect(link.getAttribute('target')).toBe('_blank');
    await user.click(log().getByRole('button', { name: 'Open attach-flow.png' }));
    const viewer = await screen.findByRole('dialog', { name: /attach-flow\.png/ });
    await user.click(within(viewer).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  test('a tool image without a name takes the image file its call named', () => {
    const item: Item = {
      id: 'v1',
      kind: 'tool',
      time: '2026-10-05T10:00:00Z',
      tool: { name: 'view', status: 'completed', input: '{"path":"/tmp/repo/e2e-red.png"}' },
      images: [{ id: 'img1', mime: 'image/png', size: 178 }],
    };
    const row = render(<ToolRow item={item} live={false} sessionId="s" />);
    expect(row.getByRole('img', { name: 'e2e-red.png' })).toBeTruthy();
    expect(row.getByRole('button', { name: 'Open e2e-red.png' })).toBeTruthy();
  });

  test('copying a message confirms it', async () => {
    const { user } = await openTask('t10');
    const copy = log().getAllByRole('button', { name: 'Copy message' })[0];
    await user.click(copy);
    expect(await log().findByRole('button', { name: 'Copied' })).toBeTruthy();
  });

  test('a message held shortened reads its whole text on request', async () => {
    const { user } = await openTask('t15');
    const show = await log().findAllByRole('button', { name: 'Show full message' });
    expect(log().getAllByText(/Shortened here to save memory\./)).toHaveLength(2);
    await user.click(show[0]);
    expect(await log().findByText('Loading the full message…')).toBeTruthy();
    await waitFor(() => expect(conversation().textContent?.includes('build: pkg150 compiled in')).toBe(true));
    expect(log().getAllByText(/Shortened here to save memory\./)).toHaveLength(1);
  });

  test("a failed turn shows the provider's notice once, without a second failure line", async () => {
    await openTask('t4');
    expect(log().getByText('Error: provider process exited (code 1).')).toBeTruthy();
    expect(screen.queryByText(/^Turn failed/)).toBeNull();
  });

  test("a thread another thread started names it as the header trail's first crumb, which opens it; the conversation does not repeat it", async () => {
    const { user } = await openTask('t4');
    const header = screen.getByRole('group', { name: /^State: / });
    const crumb = within(header).getByRole('button', { name: 'Doctor: add terminal line' });
    expect(within(header).getByRole('heading', { level: 1 }).textContent).toBe('Bump GitHub Actions pins');
    expect(within(header).getByText('Error').getAttribute('data-rung')).toBe('bad');
    expect(log().queryByText(/Started by another thread/)).toBeNull();
    await user.click(crumb);
    expect(await screen.findByRole('heading', { level: 1, name: 'Doctor: add terminal line' })).toBeTruthy();
  });
});

describe('started threads', () => {
  const at = (clock: string) => `2026-12-01T${clock}Z`;
  const head = (name: string, id: string) => `uam thread: Thread "${name}" (${id}), which you started, `;
  const spawn = (id: string, time: string): Item => ({
    id,
    kind: 'tool',
    time,
    tool: { name: 'uam_create_task', status: 'completed', input: '{"prompt":"go"}' },
  });
  const asks: ChildEvent[] = Array.from({ length: 15 }, (_, i) => ({
    at: at(`16:${String(3 + i).padStart(2, '0')}:00`),
    kind: 'ask',
    ix: `q${i}`,
    ask: `Question ${i + 1}?`,
    answer: `Answer ${i + 1}`,
  }));
  const language: ChildThread = {
    id: 'child-1',
    name: 'Language',
    call_id: 'call-1',
    answered: 15,
    events: [
      { at: at('16:02:11'), kind: 'started' },
      ...asks,
      { at: at('16:19:38'), kind: 'end', end: 'owner', files: 3 },
      { at: at('16:32:50'), kind: 'message' },
      { at: at('16:33:15'), kind: 'ask', ix: 'q15', ask: 'What should v1 do?' },
    ],
  };
  const tokens: ChildThread = {
    id: 'child-2',
    name: 'Tokens',
    call_id: 'call-2',
    answered: 2,
    events: [
      { at: at('16:02:12'), kind: 'started' },
      { at: at('16:03:05'), kind: 'ask', ix: 'a', ask: 'Which test set?', answer: 'The 40 handoffs' },
      { at: at('16:36:02'), kind: 'end', end: 'completed', files: 4 },
    ],
  };
  const items: Item[] = [
    { id: 'u', kind: 'user', time: at('16:02:00'), text: 'Start two threads' },
    spawn('call-1', at('16:02:10')),
    spawn('call-2', at('16:02:11')),
    { id: 'a', kind: 'assistant', time: at('16:02:13'), text: 'Started both.' },
    {
      id: 'n',
      kind: 'notice',
      time: at('16:03:01'),
      text: `${head('Language', 'child-1')}got the owner's answer to "Question 1?": Answer 1.`,
    },
    {
      id: 'w',
      kind: 'user',
      time: at('16:36:03'),
      text: "[uam] A thread you started with wake ended a turn or was settled, so uam started this turn to deliver its 'uam thread:' note.",
    },
    {
      id: 'n2',
      kind: 'notice',
      time: at('16:36:04'),
      text: `uam place: this folder is now on branch main.\n${head('Tokens', 'child-2')}ended its turn: completed. Files changed: 4. Its last reply:\nRaw child reply\nuam trail: Thread "Other" (other) edited a.go 3 min ago and is still running. Re-read it first.`,
    },
    { id: 'a2', kind: 'assistant', time: at('16:36:10'), text: 'The token thread finished.' },
  ];
  const timings: TurnTiming[] = [
    { id: 't1', user_item_id: 'u', started_at: at('16:02:00'), ended_at: at('16:02:14'), state: 'completed' },
    {
      id: 't2',
      user_item_id: 'w',
      started_at: at('16:36:03'),
      ended_at: at('16:36:11'),
      state: 'completed',
      woke: [{ thread: 'child-2', name: 'Tokens', end: 'finished' }],
    },
  ];
  const show = (props: Partial<Parameters<typeof Transcript>[0]> = {}) => {
    const select = vi.fn();
    const view = render(
      <TaskActionsContext.Provider value={{ select } as unknown as TaskActions}>
        <Transcript
          sessionId="s"
          items={items}
          turnTimings={timings}
          childThreads={[language, tokens]}
          interactions={[]}
          subagents={[]}
          live={false}
          working={false}
          provider="copilot"
          workdir="/w"
          onEdit={() => {}}
          {...props}
        />
      </TaskActionsContext.Provider>,
    );
    return { view, select };
  };

  test('a thread that waits has one card with its question, its facts and its last events', async () => {
    const { view, select } = show();
    const card = within(view.getByRole('region', { name: 'Started thread Language' }));
    expect(view.getAllByRole('region', { name: /^Started thread / })).toHaveLength(2);
    // After the turn that started it, before the wake turn.
    expect(
      view
        .getByText('Started both.')
        .compareDocumentPosition(view.getByRole('region', { name: 'Started thread Language' })) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(card.getByText('Waiting for you')).toBeTruthy();
    expect(card.getAllByText('What should v1 do?')).toHaveLength(2);
    const answer = card.getByRole('button', { name: 'Answer in Language' });
    // A phone gets it full width, 44px tall.
    expect(answer.className).toContain('max-sm:w-full');
    expect(answer.className).toContain('max-sm:h-11');
    fireEvent.click(answer);
    fireEvent.click(card.getByRole('button', { name: 'Language' }));
    expect(select.mock.calls).toEqual([['child-1'], ['child-1']]);
    expect(card.getByText('questions answered', { exact: false }).textContent).toBe('15 questions answered');
    expect(card.getByText('Last turn stopped by you')).toBeTruthy();
    expect(card.getByText('3 files changed')).toBeTruthy();
    const fold = card.getByRole('button', { name: '19 events' });
    expect(fold.getAttribute('aria-expanded')).toBe('true');
    const list = within(card.getByRole('list', { name: 'Events of Language' }));
    expect(list.getByText('Started by this Thread')).toBeTruthy();
    expect(list.getByRole('button', { name: '12 earlier events · Show all 19' })).toBeTruthy();
    expect(list.queryByText('Question 12?', { exact: false })).toBeNull();
    expect(list.getByText('Question 13?', { exact: false }).textContent).toBe('Question 13? · you answered Answer 13');
    expect(list.getByText('Turn ended', { exact: false }).textContent).toBe(
      'Turn ended · stopped by you · 3 files changed',
    );
    expect(list.getByText('· 13m idle')).toBeTruthy();
    expect(list.getByText('You sent it a message')).toBeTruthy();
    expect(list.getByText('What should v1 do?', { exact: false }).textContent).toBe(
      'What should v1 do? · waiting for you',
    );
    // The first event, the cap's row, the last six and the idle gap among them.
    expect(list.getAllByRole('listitem')).toHaveLength(9);
    fireEvent.click(list.getByRole('button', { name: /Show all 19/ }));
    expect(list.getAllByRole('listitem')).toHaveLength(20);
    fireEvent.click(fold);
    expect(card.queryByRole('list')).toBeNull();
  });

  test('a thread that ended has its end, no Answer, and its events folded', () => {
    const { view } = show();
    const card = within(view.getByRole('region', { name: 'Started thread Tokens' }));
    expect(card.getByText('Completed')).toBeTruthy();
    expect(card.queryByRole('button', { name: /^Answer/ })).toBeNull();
    expect(card.queryByText(/Last turn/)).toBeNull();
    expect(card.getByText('4 files changed')).toBeTruthy();
    const fold = card.getByRole('button', { name: '3 events' });
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    expect(card.queryByRole('list')).toBeNull();
    fireEvent.click(fold);
    expect(within(card.getByRole('list')).getByText('Turn ended', { exact: false }).textContent).toBe(
      'Turn ended · completed · 4 files changed',
    );
  });

  test('the events open when the thread starts to wait and fold when it ends', () => {
    const { view } = show({ childThreads: [tokens] });
    const waiting = {
      ...tokens,
      events: [...tokens.events, { at: at('16:40:00'), kind: 'ask', ix: 'b', ask: 'Ship it?' } as ChildEvent],
    };
    const again = (childThreads: ChildThread[]) =>
      view.rerender(
        <TaskActionsContext.Provider value={{ select: () => {} } as unknown as TaskActions}>
          <Transcript
            sessionId="s"
            items={items}
            turnTimings={timings}
            childThreads={childThreads}
            interactions={[]}
            subagents={[]}
            live={false}
            working={false}
            provider="copilot"
            workdir="/w"
          />
        </TaskActionsContext.Provider>,
      );
    again([waiting]);
    expect(view.getByRole('button', { name: '4 events' }).getAttribute('aria-expanded')).toBe('true');
    expect(view.getByText('Last turn completed')).toBeTruthy();
    again([
      {
        ...waiting,
        answered: 3,
        events: [...waiting.events.slice(0, -1), { ...waiting.events.at(-1)!, answer: 'Yes' }],
      },
    ]);
    expect(view.getByText('Working')).toBeTruthy();
    expect(view.getByRole('button', { name: '4 events' }).getAttribute('aria-expanded')).toBe('false');
  });

  test("a carded thread's notes are no lines; other notes of the notice stay", () => {
    const { view } = show();
    expect(view.queryByText(/got the owner's answer|ended its turn|Raw child reply/)).toBeNull();
    expect(view.getByText(noteLine(/^UAM place: this folder is now on branch main\.$/))).toBeTruthy();
    expect(view.getByText('3 min ago and is still running.', { exact: false }).textContent).toBe(
      'Thread Other edited a.go 3 min ago and is still running.',
    );
  });

  test('without cards (an older instance) the notes stay lines and the wake prompt a message', () => {
    const { view } = show({ childThreads: undefined, turnTimings: timings.map((t) => ({ ...t, woke: undefined })) });
    expect(view.queryByRole('region', { name: /^Started thread / })).toBeNull();
    expect(view.getByText('got the owner\'s answer to "Question 1?": Answer 1.', { exact: false })).toBeTruthy();
    expect(view.getByText('ended its turn: completed. Files changed: 4.', { exact: false })).toBeTruthy();
    expect(view.getByText(/^\[uam\] A thread you started with wake/)).toBeTruthy();
    expect(view.queryByRole('note')).toBeNull();
    expect(view.getAllByRole('button', { name: 'Edit message' })).toHaveLength(2);
  });

  test('a thread whose card cannot be drawn keeps its notes as lines', () => {
    // No call recorded (started before uam kept cards), and a call outside the loaded items.
    const { view } = show({
      childThreads: [
        { ...language, call_id: undefined },
        { ...tokens, call_id: 'call-not-loaded' },
      ],
    });
    expect(view.queryByRole('region', { name: /^Started thread / })).toBeNull();
    expect(view.getByText('got the owner\'s answer to "Question 1?": Answer 1.', { exact: false })).toBeTruthy();
    expect(view.getByText('ended its turn: completed. Files changed: 4.', { exact: false })).toBeTruthy();
  });

  test("the state is the thread's own when this instance has it: working again after an end, waiting while any question is open", () => {
    const summary = (id: string, more: Partial<SessionSummary>) =>
      ({ id, name: '', title: '', state: 'completed', subagents_running: 0, ...more }) as SessionSummary;
    const withList = (sessions: SessionSummary[], childThreads: ChildThread[]) => (
      <TaskList.Provider value={{ sessions, projects: [], openTask: () => {} }}>
        <Transcript
          sessionId="s"
          items={items}
          turnTimings={timings}
          childThreads={childThreads}
          interactions={[]}
          subagents={[]}
          live={false}
          working={false}
          provider="copilot"
          workdir="/w"
        />
      </TaskList.Provider>
    );
    // Its last event is an end, and a message from its creator started it again.
    const view = render(withList([summary('child-2', { state: 'working' })], [tokens]));
    const card = within(view.getByRole('region', { name: 'Started thread Tokens' }));
    expect(card.getByText('Working')).toBeTruthy();
    expect(card.queryByText('Completed')).toBeNull();
    expect(card.getByText('Last turn completed')).toBeTruthy();
    // Two questions, the newer one answered first: it still waits on the older one.
    const two: ChildThread = {
      ...tokens,
      events: [
        ...tokens.events,
        { at: at('16:40:00'), kind: 'ask', ix: 'b', ask: 'Ship it?' },
        { at: at('16:40:01'), kind: 'ask', ix: 'c', ask: 'Tag it?', answer: 'Yes' },
      ],
    };
    view.rerender(withList([summary('child-2', { state: 'awaiting_answer' })], [two]));
    expect(card.getByText('Waiting for you')).toBeTruthy();
    expect(card.getAllByText('Ship it?', { exact: false })).toHaveLength(2);
    expect(card.getByRole('button', { name: 'Answer in Tokens' })).toBeTruthy();
    // The same from the events alone, for a thread this instance does not list.
    view.rerender(withList([], [two]));
    expect(card.getByText('Waiting for you')).toBeTruthy();
    // A question that expired waits on nobody.
    const expired: ChildThread = {
      ...two,
      events: two.events.map((e) => (e.ix === 'b' ? { ...e, expired: true } : e)),
    };
    view.rerender(withList([], [expired]));
    expect(card.queryByText('Waiting for you')).toBeNull();
    expect(card.queryByRole('button', { name: /^Answer/ })).toBeNull();
    expect(card.getByText('Working')).toBeTruthy();
    fireEvent.click(card.getByRole('button', { name: '5 events' }));
    expect(card.getByText('Ship it?', { exact: false }).textContent).toBe('Ship it? · expired');
    // A message started a turn after the last recorded end, and a restart left it interrupted: its own state tells.
    const restarted: ChildThread = { ...tokens, events: [...tokens.events, { at: at('16:41:00'), kind: 'message' }] };
    view.rerender(withList([summary('child-2', { state: 'interrupted' })], [restarted]));
    expect(card.getByText('Interrupted')).toBeTruthy();
    expect(card.queryByText('Completed')).toBeNull();
  });

  test('where the browser does not anchor the scroll, a card above the view changes only once it is in view', () => {
    let seen: (entries: { isIntersecting: boolean }[]) => void = () => {};
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(cb: typeof seen) {
          seen = cb;
        }
        observe() {}
        disconnect() {}
      },
    );
    vi.stubGlobal('CSS', { supports: () => false });
    onTestFinished(() => vi.unstubAllGlobals());
    const page = (childThreads: ChildThread[], sessions: SessionSummary[] = []) => (
      <TaskList.Provider value={{ sessions, projects: [], openTask: () => {} }}>
        <div aria-label="Conversation">
          <Transcript
            sessionId="s"
            items={items}
            turnTimings={timings}
            childThreads={childThreads}
            interactions={[]}
            subagents={[]}
            live={false}
            working={false}
            provider="copilot"
            workdir="/w"
          />
        </div>
      </TaskList.Provider>
    );
    // The Thread was renamed meanwhile: the name the card shows is held with the rest.
    const renamed = [
      { id: 'child-2', name: 'Renamed', title: '', state: 'awaiting_answer', subagents_running: 0 } as SessionSummary,
    ];
    const view = render(page([tokens]));
    const region = view.getByRole('region', { name: 'Started thread Tokens' });
    const card = within(region);
    // The card is above the conversation's view.
    region.getBoundingClientRect = () => ({ bottom: -10 }) as DOMRect;
    const waiting = {
      ...tokens,
      events: [...tokens.events, { at: at('16:40:00'), kind: 'ask', ix: 'b', ask: 'Ship it?' } as ChildEvent],
    };
    view.rerender(page([waiting], renamed));
    expect(card.getByText('Completed')).toBeTruthy();
    expect(card.queryByText('Waiting for you')).toBeNull();
    expect(card.getByRole('button', { name: '3 events' }).getAttribute('aria-expanded')).toBe('false');
    expect(region.getAttribute('aria-label')).toBe('Started thread Tokens');
    expect(card.getByRole('button', { name: 'Tokens' })).toBeTruthy();
    // It scrolls into view: the wait, its row, its open events and its new name arrive together.
    act(() => seen([{ isIntersecting: true }]));
    expect(card.getByText('Waiting for you')).toBeTruthy();
    expect(region.getAttribute('aria-label')).toBe('Started thread Renamed');
    expect(card.getByRole('button', { name: 'Renamed' })).toBeTruthy();
    expect(card.getByRole('button', { name: 'Answer in Renamed' })).toBeTruthy();
    expect(card.getByRole('button', { name: '4 events' }).getAttribute('aria-expanded')).toBe('true');
    // With scroll anchoring nothing is held.
    vi.stubGlobal('CSS', { supports: () => true });
    view.rerender(page([tokens]));
    expect(card.getByText('Completed')).toBeTruthy();
    expect(card.getByRole('button', { name: '3 events' }).getAttribute('aria-expanded')).toBe('false');
  });

  test('the stage of a thread this instance lists is its state: archived after settled, and its own state once it is active again', () => {
    const settled: ChildThread = {
      ...tokens,
      events: [...tokens.events, { at: at('16:50:00'), kind: 'end', end: 'settled' }],
    };
    const listed = (more: Partial<SessionSummary>) => (
      <TaskList.Provider
        value={{
          sessions: [
            { id: 'child-2', name: '', title: '', state: 'completed', subagents_running: 0, ...more } as SessionSummary,
          ],
          projects: [],
          openTask: () => {},
        }}
      >
        <Transcript
          sessionId="s"
          items={items}
          turnTimings={timings}
          childThreads={[settled]}
          interactions={[]}
          subagents={[]}
          live={false}
          working={false}
          provider="copilot"
          workdir="/w"
        />
      </TaskList.Provider>
    );
    const view = render(listed({ stage: 'archived' }));
    const card = within(view.getByRole('region', { name: 'Started thread Tokens' }));
    expect(card.getByText('Archived')).toBeTruthy();
    expect(card.queryByText('Settled')).toBeNull();
    view.rerender(listed({ stage: 'settled' }));
    expect(card.getByText('Settled')).toBeTruthy();
    // Made active again: no longer settled, whatever its last event says.
    view.rerender(listed({ stage: 'active' }));
    expect(card.getByText('Completed')).toBeTruthy();
    expect(card.queryByText('Settled')).toBeNull();
  });

  test('events the owner unfolded while the thread worked fold again when it ends', () => {
    const running: ChildThread = { ...tokens, events: tokens.events.slice(0, 2) };
    const { view } = show({ childThreads: [running] });
    expect(view.getByText('Working')).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: '2 events' }));
    expect(view.getByRole('button', { name: '2 events' }).getAttribute('aria-expanded')).toBe('true');
    view.rerender(
      <TaskActionsContext.Provider value={{ select: () => {} } as unknown as TaskActions}>
        <Transcript
          sessionId="s"
          items={items}
          turnTimings={timings}
          childThreads={[tokens]}
          interactions={[]}
          subagents={[]}
          live={false}
          working={false}
          provider="copilot"
          workdir="/w"
        />
      </TaskActionsContext.Provider>,
    );
    expect(view.getByText('Completed')).toBeTruthy();
    expect(view.getByRole('button', { name: '3 events' }).getAttribute('aria-expanded')).toBe('false');
  });

  test('"Show all" moves the focus to the first event it revealed', () => {
    const { view } = show();
    const list = within(view.getByRole('list', { name: 'Events of Language' }));
    const more = list.getByRole('button', { name: /Show all 19/ });
    more.focus();
    fireEvent.click(more);
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.getAttribute('role')).toBe('listitem');
    expect(document.activeElement?.textContent).toContain('Question 1? · you answered Answer 1');
  });

  test('a wake turn a branch inherited is a caption too: the branch has its prompt and no timing of it', () => {
    const { view } = show({
      turnTimings: [],
      childThreads: [],
      forkWakes: [
        {
          user_item_id: 'w',
          started_at: at('16:36:03'),
          woke: [{ thread: 'child-2', name: 'Tokens', end: 'finished' }],
        },
      ],
    });
    expect(view.getByRole('note').textContent).toMatch(/^UAM woke this Thread: Tokens finished · \d{1,2}:36/);
    expect(view.queryByText(/^\[uam\] A thread you started/)).toBeNull();
    expect(view.getAllByRole('button', { name: 'Edit message' })).toHaveLength(1);
  });

  test('a thread that was not created wakes with plain words, no link', () => {
    const { view } = show({ turnTimings: [timings[0], { ...timings[1], woke: [{ thread: '', end: 'not created' }] }] });
    const caption = view.getByRole('note');
    expect(caption.textContent).toMatch(/^UAM woke this Thread: a thread it started was not created · /);
    expect(within(caption).queryByRole('button')).toBeNull();
  });

  test("a failed pipeline uam sent back is a process note, not the owner's message, and Show log reveals what was sent", () => {
    const ci = {
      pipeline: '#4182',
      url: 'https://ci.example/p/4182',
      branch: 'uam/fix-drain',
      jobs: ['test-race'],
      round: 1,
      of: 2,
    };
    const { view } = show({ turnTimings: [timings[0], { ...timings[1], woke: undefined, ci }] });
    const note = view.getByRole('note');
    expect(note.textContent).toBe(
      'Pipeline #4182 failed on uam/fix-drain · test-race · UAM sent the failing log back (1 of 2) Show log',
    );
    expect(within(note).getByRole('link', { name: '#4182' }).getAttribute('href')).toBe('https://ci.example/p/4182');
    expect(view.getAllByRole('button', { name: 'Edit message' })).toHaveLength(1);
    fireEvent.click(within(note).getByRole('button', { name: 'Show log' }));
    expect(note.querySelector('pre')?.textContent).toMatch(/^\[uam\] A thread you started/);
  });

  test('review comments uam sent back are a process note with the request and the count; Show comments reveals them', () => {
    const ci = { ref: 'pull request #12', url: 'https://github.com/o/r/pull/12', branch: 'main', comments: 2 };
    const { view } = show({ turnTimings: [timings[0], { ...timings[1], woke: undefined, ci }] });
    const note = view.getByRole('note');
    expect(note.textContent).toBe('pull request #12 · 2 new review comments · UAM sent them back Show comments');
    expect(within(note).getByRole('link', { name: 'pull request #12' }).getAttribute('href')).toBe(
      'https://github.com/o/r/pull/12',
    );
    fireEvent.click(within(note).getByRole('button', { name: 'Show comments' }));
    expect(note.querySelector('pre')).toBeTruthy();
  });

  test("the wake turn is a uam caption, not the owner's message", () => {
    const { view, select } = show();
    const caption = view.getByRole('note');
    expect(caption.textContent).toMatch(/^UAM woke this Thread: Tokens finished · \d{1,2}:36/);
    expect(view.queryByText(/^\[uam\] A thread you started/)).toBeNull();
    expect(view.getAllByRole('button', { name: 'Edit message' })).toHaveLength(1);
    expect(view.getAllByText('You:', { exact: false })).toHaveLength(1);
    fireEvent.click(within(caption).getByRole('button', { name: 'Tokens' }));
    expect(select).toHaveBeenCalledWith('child-2');
    // The reply still belongs to the wake turn.
    expect(
      caption.compareDocumentPosition(view.getByText('The token thread finished.')) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});

describe('activity', () => {
  test('tool progress shows its latest plain status before its body loads, as plain text: the status line is the one announcer', () => {
    const call: Item = {
      id: 'call',
      kind: 'tool',
      time: '2026-10-09T00:00:01Z',
      compact: { has_reasoning: false, has_text: false },
      tool: {
        name: 'mcp_fetch',
        status: 'running',
        has_input: true,
        has_output: false,
        progress: '**Reading** https://example.test',
      },
    };
    const prompt: Item = { id: 'u', kind: 'user', time: '2026-10-09T00:00:00Z', text: 'Fetch the file' };
    const draw = (item: Item, live = true) => (
      <Transcript
        sessionId="s"
        items={[prompt, item]}
        interactions={[]}
        subagents={[]}
        live={live}
        working={live}
        provider="copilot"
        workdir="/w"
        liveCard
      />
    );
    const view = render(draw(call));
    const progress = () => view.getByText(/Reading\*\* https:\/\/example\.test|Waiting for file/);
    expect(progress().textContent).toContain('**Reading** https://example.test');
    expect(progress().closest('[role="status"], [aria-live]:not([aria-live="off"])')).toBeNull();
    expect(view.queryByRole('link')).toBeNull();
    expect(view.queryByText('No details yet.')).toBeNull();
    view.rerender(draw({ ...call, tool: { ...call.tool!, progress: 'Waiting for file' } }));
    expect(progress().textContent).toContain('Waiting for file');
    expect(view.queryByText('**Reading** https://example.test')).toBeNull();
    view.rerender(draw({ ...call, tool: { ...call.tool!, status: 'completed', progress: 'Stale' } }));
    expect(view.queryByText(/Stale/)).toBeNull();
    view.rerender(draw(call, false));
    expect(view.queryByText(/Reading\*\*/)).toBeNull();
  });

  test('a saved Detailed preference still uses the turn timeline and its tool details', async () => {
    localStorage.setItem('uam.activity', 'detailed');
    const { user } = await openTask('t3');
    expect(conversation().querySelector('[data-activity]')).toBeNull();
    const head = log().getAllByRole('button', { name: /activity of this turn/ })[0];
    expect(head.getAttribute('aria-expanded')).toBe('false');
    expect(head.textContent).toMatch(/1 thought/);
    await user.click(head);
    await waitFor(() => expect(head.getAttribute('aria-expanded')).toBe('true'));
    const edit = await log().findByRole('button', { name: /^Edited doctor\.go/ });
    await user.click(edit);
    await waitFor(() => expect(edit.getAttribute('aria-expanded')).toBe('true'));
    expect(conversation().textContent).toContain('printRow("terminal", term.Describe())');
    const thought = log().getByRole('button', { name: /^Thought/ });
    await user.click(thought);
    await waitFor(() => expect(thought.getAttribute('aria-expanded')).toBe('true'));
    expect(conversation().textContent).toContain('the terminal probe already exposes');
    await user.click(log().getByRole('button', { name: 'Collapse' }));
    await waitFor(() => expect(head.getAttribute('aria-expanded')).toBe('false'));
  });

  test('a live compact turn shows its current step unfolded, then folds it into the turn line', async () => {
    const { user } = await openTask('t3');
    const heads = () => log().queryAllByRole('button', { name: /activity of this turn/ });
    const earlier = heads().length;
    await fill(user, composer(), 'Run the tests please');
    await user.keyboard('{Enter}');
    const head = () => heads().at(-1)!;
    // The running call is its tool row alone at the foot (its output is the strip's peek); the finished thought is counted.
    const running = await log().findByRole(
      'button',
      { name: /^bash.*go test \.\/\.\.\. -count=1.*running$/ },
      { timeout: 8000 },
    );
    // The streaming thought never stood at the foot; finished, it is the first count: the line appears, closed.
    expect(conversation().textContent).not.toContain('a small, safe change');
    expect(heads()).toHaveLength(earlier + 1);
    expect(head().getAttribute('aria-expanded')).toBe('false');
    expect(head().textContent).toMatch(/^1 thought/);
    await new Promise((r) => setTimeout(r, 80));
    expect(running.closest('.animate-rise')?.textContent).not.toContain('internal/agentapi');
    expect(log().queryByRole('group', { name: 'Live output, last lines' })).toBeNull();
    // Once it completes it leaves the foot and the turn line counts it; nothing of it stays outside.
    await waitFor(() => expect(head().textContent).toMatch(/1 thought·1 command/), { timeout: 6000 });
    expect(log().queryByRole('button', { name: /^bash.*go test \.\/\.\.\. -count=1/ })).toBeNull();
    expect(conversation().textContent).not.toContain('a small, safe change');
  }, 20000);

  test('a tool row menu expands it and copies its command, not the JSON around it', async () => {
    const { user } = await openTask('t14');
    // After `openTask`: its user-event setup puts its own clipboard in place.
    const copy = vi.spyOn(navigator.clipboard, 'writeText');
    const head = log().getAllByRole('button', { name: /activity of this turn/ })[0];
    await user.click(head);
    // Over 20 steps the earlier ones wait behind one press.
    await user.click(await log().findByRole('button', { name: /^\d+ earlier steps · Show all \d+ calls$/ }));
    const step = await log().findByRole('button', { name: /^Ran ls ~\/projects\/sky-dodge/ });
    const menu = await openMenu(user, 'Actions for bash ls ~/projects/sky-dodge');
    await user.click(menu.getByRole('menuitem', { name: 'Copy command' }));
    await waitFor(() => expect(copy).toHaveBeenCalledWith('ls ~/projects/sky-dodge'));
    copy.mockRestore();
    await waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
    fireEvent.contextMenu(step);
    await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Expand' }));
    // The raw view reads the input as the command, never the JSON around it.
    await waitFor(() => expect(step.getAttribute('aria-expanded')).toBe('true'));
    expect(conversation().textContent).toContain('$ ls ~/projects/sky-dodge');
    expect(conversation().textContent).not.toContain('{"command":"ls ~/projects/sky-dodge"}');
  });

  test('a call a stopped turn left running is not the running step while the next turn starts', () => {
    const at = (s: number) => `2026-10-05T10:00:${String(s).padStart(2, '0')}Z`;
    const bash = (id: string, s: number): Item => ({
      id,
      kind: 'tool',
      time: at(s),
      tool: { name: 'bash', status: 'running', input: JSON.stringify({ command: 'seq 1 60' }) },
    });
    const items: Item[] = [{ id: 'u1', kind: 'user', time: at(0), text: 'Count to 60' }, bash('c1', 2)];
    const stopped: TurnTiming = {
      id: 't1',
      user_item_id: 'u1',
      started_at: at(0),
      ended_at: at(5),
      state: 'cancelled',
    };
    const draw = (turnTimings: TurnTiming[], working: boolean, list = items) => (
      <Transcript
        sessionId="s"
        items={list}
        turnTimings={turnTimings}
        interactions={[]}
        subagents={[]}
        live={working}
        working={working}
        provider="copilot"
        workdir="/w"
        liveCard
      />
    );
    const ring = () => view.container.querySelector('[data-step-mark]');
    const view = render(draw([stopped], false));
    expect(ring()).toBeNull();
    // The Task works before the next turn's timing comes, then before its message lands.
    view.rerender(draw([stopped], true));
    expect(ring()).toBeNull();
    expect(view.container.textContent).not.toContain('Running');
    view.rerender(draw([stopped, { id: 't2', started_at: at(10), state: 'working' }], true));
    expect(ring()).toBeNull();
    // The next turn's own call is its running step.
    view.rerender(
      draw([stopped, { id: 't2', user_item_id: 'u2', started_at: at(10), state: 'working' }], true, [
        ...items,
        { id: 'u2', kind: 'user', time: at(10), text: 'Again' },
        bash('c2', 12),
      ]),
    );
    expect(ring()).toBeTruthy();
  });

  test('a call waiting to start is still in its row and turns only as the step in progress', () => {
    const item: Item = {
      id: 'c1',
      kind: 'tool',
      time: '2026-10-05T10:00:02Z',
      tool: { name: 'bash', status: 'pending', input: JSON.stringify({ command: 'ls' }) },
    };
    const row = render(<ToolRow item={item} live sessionId="s" />);
    expect(row.container.querySelector('[data-step-mark]')).toBeNull();
    expect(row.container.querySelector('.lucide-circle-dashed')).not.toBeNull();
    row.unmount();
    const items: Item[] = [{ id: 'u1', kind: 'user', time: '2026-10-05T10:00:00Z', text: 'List' }, item];
    const view = render(
      <Transcript
        sessionId="s"
        items={items}
        turnTimings={[{ id: 't1', user_item_id: 'u1', started_at: '2026-10-05T10:00:00Z', state: 'working' }]}
        interactions={[]}
        subagents={[]}
        live
        working
        provider="copilot"
        workdir="/w"
        liveCard
      />,
    );
    expect(view.container.querySelectorAll('[data-step-mark]')).toHaveLength(1);
  });

  test('a stopped turn keeps its end and its outcome while the next turn starts', () => {
    const at = (s: number) => `2026-10-05T10:00:${String(s).padStart(2, '0')}Z`;
    const bash = (id: string, s: number): Item => ({
      id,
      kind: 'tool',
      time: at(s),
      tool: { name: 'bash', status: 'running', input: JSON.stringify({ command: 'seq 1 60' }) },
    });
    const items: Item[] = [
      { id: 'u1', kind: 'user', time: at(0), text: 'Count to 60' },
      { id: 'a1', kind: 'assistant', time: at(2), text: 'Counting.' },
      bash('c1', 3),
    ];
    const stopped: TurnTiming = {
      id: 't1',
      user_item_id: 'u1',
      started_at: at(0),
      ended_at: at(5),
      state: 'cancelled',
      output_tokens: 940,
      generation_ms: 4000,
    };
    const draw = (turnTimings: TurnTiming[], working: boolean, list = items) => (
      <Transcript
        sessionId="s"
        items={list}
        turnTimings={turnTimings}
        interactions={[]}
        subagents={[]}
        live={working}
        working={working}
        provider="copilot"
        workdir="/w"
        liveCard
      />
    );
    const view = render(draw([stopped], false));
    const ends = () => [
      view.container.textContent?.includes('Took 5s'),
      !!outcomeOf(view.getByText('Counting.')) &&
        !!within(headOf(view.getByText('Counting.'))).queryByRole('button', {
          name: "Took 5s. Show this turn's waybill",
        }),
    ];
    expect(ends()).toEqual([true, true]);
    // The Task works before the next turn's timing comes, then before its message lands: the stopped turn stays as it ended.
    view.rerender(draw([stopped], true));
    expect(ends()).toEqual([true, true]);
    view.rerender(draw([stopped, { id: 't2', started_at: at(10), state: 'working' }], true));
    expect(ends()).toEqual([true, true]);
    // A row begun after the end is a turn's that came without a message: it runs.
    view.rerender(
      draw([stopped, { id: 't2', started_at: at(10), state: 'working' }], true, [...items, bash('c2', 12)]),
    );
    expect(view.container.textContent).not.toContain('Took 5s');
  });

  test('a call a turn the service cut off left running is not the running step while the next turn starts; a dropped stream keeps it', () => {
    const at = (s: number) => `2026-10-05T10:00:${String(s).padStart(2, '0')}Z`;
    const bash = (id: string, s: number): Item => ({
      id,
      kind: 'tool',
      time: at(s),
      tool: { name: 'bash', status: 'running', input: JSON.stringify({ command: 'seq 1 60' }) },
    });
    const items: Item[] = [{ id: 'u1', kind: 'user', time: at(0), text: 'Count to 60' }, bash('c1', 2)];
    // A restart or close cut the turn off: the service marks it unknown, without an end.
    const cut: TurnTiming = { id: 't1', user_item_id: 'u1', started_at: at(0), state: 'unknown' };
    const draw = (turnTimings: TurnTiming[], working: boolean, list = items, connected = true) => (
      <Transcript
        sessionId="s"
        items={list}
        turnTimings={turnTimings}
        interactions={[]}
        subagents={[]}
        live={working}
        working={working}
        connected={connected}
        provider="copilot"
        workdir="/w"
        liveCard
      />
    );
    const ring = () => view.container.querySelector('[data-step-mark]');
    const view = render(draw([cut], false));
    expect(ring()).toBeNull();
    // You reopen the Task with a message: it works before the next turn's timing comes, then before its message lands.
    view.rerender(draw([cut], true));
    expect(ring()).toBeNull();
    expect(view.container.textContent).not.toContain('Running');
    view.rerender(draw([cut, { id: 't2', started_at: at(10), state: 'working' }], true));
    expect(ring()).toBeNull();
    // A row begun since the next turn started is a turn's that came without a message: it runs.
    view.rerender(draw([cut, { id: 't2', started_at: at(10), state: 'working' }], true, [...items, bash('c2', 12)]));
    expect(ring()).toBeTruthy();
    // The page lost its stream and marked the running turn unknown itself: its call may still run.
    view.rerender(draw([cut], true, items, false));
    expect(ring()).toBeTruthy();
  });

  test('a turn that ended with nothing in it says there was no reply', () => {
    const at = (s: number) => `2026-10-05T10:00:${String(s).padStart(2, '0')}Z`;
    const items: Item[] = [
      { id: 'u1', kind: 'user', time: at(0), text: 'Hello' },
      { id: 'a1', kind: 'assistant', time: at(3), text: 'Hi.' },
      { id: 'u2', kind: 'user', time: at(10), text: '/skil' },
    ];
    const turnTimings = [
      { id: 't1', user_item_id: 'u1', started_at: at(0), ended_at: at(4), state: 'completed' as const },
      { id: 't2', user_item_id: 'u2', started_at: at(10), ended_at: at(13), state: 'completed' as const },
    ];
    const view = render(
      <Transcript
        sessionId="s"
        items={items}
        turnTimings={turnTimings}
        interactions={[]}
        subagents={[]}
        live={false}
        working={false}
        provider="copilot"
        workdir="/w"
        liveCard
      />,
    );
    expect(view.container.textContent).toContain('Took 4s');
    expect(view.getByText('Took 3s · No reply')).toBeTruthy();
  });

  test('a tool row that runs no command offers its input to copy, decoded', async () => {
    const copy = vi.spyOn(navigator.clipboard, 'writeText');
    const item: Item = {
      id: 'p1',
      kind: 'tool',
      time: new Date().toISOString(),
      tool: {
        name: 'apply_patch',
        status: 'completed',
        input: JSON.stringify('*** Begin Patch\n*** Add File: web/a.html\n+<!doctype html>\n*** End Patch\n'),
      },
    };
    const { getByRole } = render(<ToolRow item={item} live={false} />);
    expect(getByRole('button', { name: /^apply_patch.*web\/a\.html.*done$/ })).toBeTruthy();
    fireEvent.click(getByRole('button', { name: 'Actions for apply_patch web/a.html' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Copy input' }));
    await waitFor(() =>
      expect(copy).toHaveBeenCalledWith('*** Begin Patch\n*** Add File: web/a.html\n+<!doctype html>\n*** End Patch\n'),
    );
    copy.mockRestore();
  });

  test('a tool output that holds a git diff is highlighted as one, in its step and its tool row; other output stays plain', async () => {
    const run = (output: string): Item => ({
      id: 'd1',
      kind: 'tool',
      time: '2026-11-08T10:00:01Z',
      ended_at: '2026-11-08T10:00:02Z',
      tool: { name: 'bash', status: 'completed', exit_code: 0, input: JSON.stringify({ command: 'git diff' }), output },
    });
    const diff = run('diff --git a/x.go b/x.go\n--- a/x.go\n+++ b/x.go\n@@ -1 +1 @@\n-old\n+new');
    const marks = (root: ParentNode) =>
      [...root.querySelectorAll('.hljs-addition, .hljs-deletion')].map((s) => s.textContent);
    const row = render(<ToolDetails item={diff} />);
    await waitFor(() => expect(marks(row.container)).toEqual(['-old', '+new']));
    row.unmount();
    const turn: TurnTiming = {
      id: 't1',
      user_item_id: 'u1',
      started_at: '2026-11-08T10:00:00Z',
      ended_at: '2026-11-08T10:00:03Z',
      state: 'completed',
    };
    const items: Item[] = [{ id: 'u1', kind: 'user', time: '2026-11-08T10:00:00Z', text: 'Show the diff' }, diff];
    const view = render(
      <Transcript
        sessionId="s"
        items={items}
        turnTimings={[turn]}
        interactions={[]}
        subagents={[]}
        live={false}
        working={false}
        provider="copilot"
        workdir="/w"
      />,
    );
    await userEvent.click(view.getAllByRole('button', { name: /activity of this turn/ })[0]);
    await userEvent.click(await view.findByRole('button', { name: /^Ran git diff/ }));
    await waitFor(() => expect(marks(view.container)).toEqual(['-old', '+new']));
    view.unmount();
    const plain = render(<ToolDetails item={run('--- a\n+++ b\n-x\n+y')} />);
    expect(plain.container.querySelector('[class^="hljs-"]')).toBeNull();
    expect(plain.getByText(/^--- a/).textContent).toBe('--- a\n+++ b\n-x\n+y');
  });

  test('a step ends in its result: its test counts, exit code or failure as a block, its edits as line counts', () => {
    const run = (
      id: string,
      tests?: { passed: number; failed: number },
      exit = tests?.failed ? 1 : 0,
      status: 'completed' | 'failed' = 'completed',
    ): Item => ({
      id,
      kind: 'tool',
      time: new Date().toISOString(),
      tool: {
        name: 'bash',
        status,
        exit_code: exit,
        input: JSON.stringify({ command: 'go test ./...' }),
        ...(tests && { tests }),
      },
    });
    const failing = render(<ToolRow item={run('b1', { passed: 12, failed: 2 })} live={false} />);
    const counts = failing.getByTitle('12 passed · 2 failed');
    expect(counts.dataset.tone).toBe('error');
    // A phone keeps the failures alone (css.test.mjs).
    expect(counts.textContent).toContain('12 passed · 2 failed');
    expect(failing.queryByText(/\d+\/\d+/)).toBeNull();
    failing.unmount();
    const passing = render(<ToolRow item={run('b2', { passed: 15, failed: 0 })} live={false} />);
    expect(passing.getByTitle('15 passed').dataset.tone).toBe('success');
    passing.unmount();
    const none = render(<ToolRow item={run('b4', { passed: 0, failed: 3 })} live={false} />);
    expect(none.getByTitle('3 failed')).toBeTruthy();
    none.unmount();
    const plain = render(<ToolRow item={run('b3')} live={false} />);
    expect(plain.queryByText(/passed/)).toBeNull();
    expect(plain.getByTitle('exit 0').dataset.tone).toBe('success');
    plain.unmount();
    // A pipe exits with its last command: no green pass for the run before it.
    const piped = render(
      <ToolRow
        item={{
          ...run('b6'),
          tool: { ...run('b6').tool!, input: JSON.stringify({ command: 'go test ./... | tail -20' }) },
        }}
        live={false}
      />,
    );
    expect(piped.queryByTitle('exit 0')).toBeNull();
    expect(piped.getByText('exit 0 · piped').closest<HTMLElement>('[title]')!.dataset.tone).not.toBe('success');
    piped.unmount();
    const broke = render(<ToolRow item={run('b5', undefined, 2, 'failed')} live={false} />);
    expect(broke.getByTitle('exit 2').dataset.tone).toBe('error');
    broke.unmount();
    const fetch: Item = {
      id: 'f1',
      kind: 'tool',
      time: new Date().toISOString(),
      tool: { name: 'web_fetch', status: 'failed', input: JSON.stringify({ url: 'https://example.test' }) },
    };
    const lost = render(<ToolRow item={fetch} live={false} />);
    expect(lost.getByTitle('failed').dataset.tone).toBe('error');
    lost.unmount();
    const edit: Item = {
      id: 'e1',
      kind: 'tool',
      time: new Date().toISOString(),
      tool: {
        name: 'edit',
        status: 'completed',
        edit_event_id: 'ev',
        input: JSON.stringify({ path: 'a.go' }),
        file_edits: [{ path: 'a.go', kind: 'modified', additions: 12, deletions: 3, diff_status: 'available' }],
      },
    };
    // Its file rows carry the counts, so the step row shows none: one count per file.
    const edited = render(<ToolRow item={edit} live={false} />);
    expect(within(edited.getByRole('button', { name: /^edit/ })).queryByText('+12')).toBeNull();
    expect(edited.getAllByText('+12')).toHaveLength(1);
    edited.unmount();
    // Counts without file rows stand on the step row.
    const bare = render(<ToolRow item={{ ...edit, tool: { ...edit.tool!, edit_event_id: undefined } }} live={false} />);
    expect(within(bare.getByRole('button', { name: /^edit/ })).getByText('+12').parentElement!.textContent).toBe(
      '+12 −3',
    );
    bare.unmount();
  });

  test('a visual that throws while drawing leaves its fallback, not a broken transcript', () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const Boom = () => {
      throw new Error('bad strip');
    };
    const view = render(
      <VisualBoundary fallback={<span>plain row</span>}>
        <Boom />
      </VisualBoundary>,
    );
    expect(view.getByText('plain row')).toBeTruthy();
    quiet.mockRestore();
  });

  test('subagents in use sit at the foot in plain one-line rows under their chip; a row opens it in the Conversation pane', async () => {
    const { user } = await openTask('t8');
    // The running ones first (each followed by what it spawned), then the failed one, then the done one.
    const live = within(await log().findByRole('region', { name: 'Subagents at work' }));
    const rows = live.getAllByRole('button', { name: /, (failed|running|completed)/ });
    expect(rows.map((row) => row.getAttribute('aria-label')?.split(',')[0])).toEqual([
      'Survey templates for missing alt text and labels',
      'Check contrast of the theme tokens',
      'Verify store callers',
      'Run the accessibility linter',
      'Check the heading order',
    ]);
    // A failed row's caption is why; the chip above counts them with their tokens.
    expect(live.getByText('axe-core is not installed in this project.')).toBeTruthy();
    expect(
      live.getByRole('button', { name: /^5 subagents · [\d.]+M tokens · 1 done · 1 failed · 3 running/ }),
    ).toBeTruthy();
    // Nothing of them stands at their calls, and the turn line does not count them.
    expect(log().queryByRole('button', { name: 'Open' })).toBeNull();
    expect(log().queryByRole('button', { name: /activity of this turn/ })).toBeNull();
    await user.click(rows[0]);
    // It opens in the Conversation pane: what it was asked first, as a Thread's prompt, by whom.
    const transcript = within(
      await screen.findByRole('region', { name: 'Transcript of Survey templates for missing alt text and labels' }),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await transcript.findByText(/^Asked by Accessibility pass on the post template/)).toBeTruthy();
    expect(transcript.getByText(/form inputs without labels/)).toBeTruthy();
    // Back (the browser's) returns to the Thread, whose rows open the next one.
    window.history.back();
    await waitFor(() => expect(screen.queryByRole('region', { name: /^Transcript of / })).toBeNull());
    await user.click(rows[1]);
    expect(
      await screen.findByRole('region', { name: 'Transcript of Check contrast of the theme tokens' }),
    ).toBeTruthy();
    expect(
      screen.queryByRole('region', { name: 'Transcript of Survey templates for missing alt text and labels' }),
    ).toBeNull();
  });
});

describe('turn card', () => {
  const at = (s: number) => `2026-10-05T10:00:${String(s).padStart(2, '0')}Z`;
  const edit = (id: string, s: number, path: string): Item => ({
    id,
    kind: 'tool',
    time: at(s),
    ended_at: at(s + 1),
    tool: { name: 'edit', status: 'completed', path, input: JSON.stringify({ path }) },
  });
  const items: Item[] = [
    { id: 'u1', kind: 'user', time: at(0), text: 'Fix both files' },
    edit('e1', 1, '/w/internal/secret-a.go'),
    edit('e2', 3, '/w/internal/secret-b.go'),
    { id: 'a1', kind: 'assistant', time: at(8), text: 'Fixed both.' },
  ];
  const ended: TurnTiming = {
    id: 't1',
    user_item_id: 'u1',
    started_at: at(0),
    ended_at: at(9),
    state: 'completed',
    output_tokens: 940,
    generation_ms: 4000,
    paused_ms: 1000,
  };

  test("the turn's card holds one Changed total chip, never a file's name, with copy and the turn's actions; its counts leave the files to the chip", () => {
    const view = render(
      <Transcript
        sessionId="s"
        items={items}
        turnTimings={[
          { ...ended, changes: { status: 'available', event_id: 'ev', files: 2, additions: 52, deletions: 3 } },
        ]}
        interactions={[]}
        subagents={[]}
        live={false}
        working={false}
        provider="copilot"
        workdir="/w"
        onOpenChanges={vi.fn()}
        onOpenAllChanges={vi.fn()}
      />,
    );
    const bar = outcomeOf(view.getByText('Fixed both.')) as HTMLElement;
    // On the head once the turn has ended, after its counts: in the flow, always in view, and the head wraps, so never over the next message or past the edge.
    const row = bar.querySelector('[data-outcome]') as HTMLElement;
    const head = headOf(view.getByText('Fixed both.'));
    expect(row.parentElement).toBe(head);
    expect(
      within(head)
        .getByRole('button', { name: /activity of this turn/ })
        .compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(within(row).getByRole('button', { name: /^Changed/ })).toBeTruthy();
    expect(
      within(bar)
        .getAllByRole('button', { name: /^Changed/ })
        .map((b) => b.getAttribute('aria-label')),
    ).toEqual(['Changed 2 files +52 −3']);
    // The counts were only "2 files changed": they stay, the one way to the steps.
    expect(
      within(headOf(view.getByText('Fixed both.'))).getByRole('button', { name: /activity of this turn/ }).textContent,
    ).toContain('2 files changed');
    expect(within(bar).getByRole('button', { name: 'Copy message' })).toBeTruthy();
    expect(within(bar).getByRole('button', { name: 'Turn actions' })).toBeTruthy();
    // No file's name anywhere in the card's head, not even in a tooltip; no separate changed-files line or GitLab label.
    expect(bar.textContent).not.toContain('secret');
    expect([...bar.querySelectorAll('[title]')].map((el) => el.getAttribute('title')).join(' ')).not.toContain(
      'secret',
    );
    expect(view.queryByRole('button', { name: 'View changes' })).toBeNull();
    expect(view.container.textContent).not.toMatch(/Changed 2 files|GitLab|Changes unavailable/);
  });

  test('a turn whose changes were not captured, or changed nothing, shows no chip and no stripe under its reply', () => {
    const view = render(
      <Transcript
        sessionId="s"
        items={[items[0], items[3]]}
        turnTimings={[{ ...ended, changes: { status: 'unavailable', event_id: 'ev' } }]}
        interactions={[]}
        subagents={[]}
        live={false}
        working={false}
        provider="copilot"
        workdir="/w"
        onOpenAllChanges={vi.fn()}
      />,
    );
    expect(view.container.textContent).not.toMatch(/Changes unavailable|Changed/);
    expect(cardOf(view.getByText('Fixed both.')).querySelector('[data-outcome]')!.childElementCount).toBe(0);
    expect(footOf(view.getByText('Fixed both.'))).toBeNull();
  });

  test("without captured counts the chip counts the files the turn's calls named and opens Changes on them", async () => {
    const user = userEvent.setup();
    const open = vi.fn();
    const view = render(
      <Transcript
        sessionId="s"
        items={items}
        turnTimings={[ended]}
        interactions={[]}
        subagents={[]}
        live={false}
        working={false}
        provider="copilot"
        workdir="/w"
        onOpenChanges={open}
        liveCard
      />,
    );
    const chip = within(outcomeOf(view.getByText('Fixed both.')) as HTMLElement).getByRole('button', {
      name: 'Changed 2 files',
    });
    expect(chip.textContent).toBe('2 files');
    await user.click(chip);
    expect(open).toHaveBeenCalledWith({ files: ['/w/internal/secret-a.go', '/w/internal/secret-b.go'], latest: true });
  });

  test("without a capture the chip takes its line counts from the edit calls' own patches, when every one recorded them", () => {
    const patched = (item: Item, additions: number, deletions: number): Item => ({
      ...item,
      tool: {
        ...item.tool!,
        edit_event_id: `ev-${item.id}`,
        file_edits: [
          { path: item.tool!.path!.slice(3), kind: 'modified', additions, deletions, diff_status: 'available' },
        ],
      },
    });
    const draw = (list: Item[]) => (
      <Transcript
        sessionId="s"
        items={list}
        turnTimings={[ended]}
        interactions={[]}
        subagents={[]}
        live={false}
        working={false}
        provider="copilot"
        workdir="/w"
        onOpenChanges={vi.fn()}
      />
    );
    const view = render(draw([items[0], patched(items[1], 12, 3), patched(items[2], 40, 0), items[3]]));
    const chip = within(outcomeOf(view.getByText('Fixed both.')) as HTMLElement).getByRole('button', {
      name: 'Changed 2 files +52 −3',
    });
    expect(within(chip).getByText('+52')).toBeTruthy();
    expect(within(chip).getByText('−3')).toBeTruthy();
    // One call without recorded counts: the files alone, no guessed lines.
    view.rerender(draw([items[0], patched(items[1], 12, 3), items[2], items[3]]));
    expect(
      within(outcomeOf(view.getByText('Fixed both.')) as HTMLElement).getByRole('button', { name: 'Changed 2 files' }),
    ).toBeTruthy();
  });

  test('a todo block with nothing in it is left out', () => {
    const view = render(
      <Transcript
        sessionId="s"
        items={[items[0], items[3]]}
        turnTimings={[{ ...ended, todo: { done: 0, total: 2, pending: 2, open: 2 } }]}
        interactions={[]}
        subagents={[]}
        live={false}
        working={false}
        provider="copilot"
        workdir="/w"
      />,
    );
    const todo = view.getByRole('button', { name: /^Todo at the end of this turn/ });
    expect(within(todo).queryByTitle('0 done')).toBeNull();
    expect(within(todo).getByTitle('2 to do')).toBeTruthy();
  });

  test("a turn with no reply ending it yet has its edits' chip in its card; an ended turn without an outcome has copy alone", () => {
    const view = render(
      <Transcript
        sessionId="s"
        items={items.slice(0, 3)}
        turnTimings={[{ id: 't1', user_item_id: 'u1', started_at: at(0), state: 'working' }]}
        interactions={[]}
        subagents={[]}
        live
        working
        provider="copilot"
        workdir="/w"
        onOpenChanges={vi.fn()}
        liveCard
      />,
    );
    // While it runs the sign-off is a line of its own at the turn's foot: its counts and the edits' chip, no copy, no slot for a "no record" line.
    const running = view.container.querySelector('[data-history-anchor^="turn-head-"]') as HTMLElement;
    expect(running.closest('.md-sign')).toBeNull();
    expect(within(running).getByRole('button', { name: /activity of this turn/ })).toBeTruthy();
    expect(within(running).getByRole('button', { name: 'Changed 2 files' }).closest('[data-outcome]')).not.toBeNull();
    expect(within(running).queryByRole('button', { name: 'Copy message' })).toBeNull();
    expect(running.querySelector('[data-no-record]')).toBeNull();
    view.rerender(
      <Transcript
        sessionId="s"
        items={[items[0], items[3]]}
        turnTimings={[ended]}
        interactions={[]}
        subagents={[]}
        live={false}
        working={false}
        provider="copilot"
        workdir="/w"
        liveCard
      />,
    );
    const bar = outcomeOf(view.getByText('Fixed both.')) as HTMLElement;
    expect(
      within(headOf(view.getByText('Fixed both.')))
        .getAllByRole('button')
        .map((b) => b.getAttribute('aria-label'))
        .filter(Boolean),
    ).toEqual(["Took 8s. Show this turn's waybill", 'Copy message']);
    expect(bar.querySelector('[data-outcome]')!.childElementCount).toBe(0);
  });

  test('an ended turn\'s todo count and its reply\'s "no record" line stand on its head; a contradicted claim stays beside the reply', async () => {
    const user = userEvent.setup();
    const failed: Item = {
      id: 'b1',
      kind: 'tool',
      time: at(5),
      ended_at: at(6),
      tool: {
        name: 'bash',
        status: 'failed',
        input: JSON.stringify({ command: 'make build' }),
        exit_code: 2,
        output: 'FAIL',
      },
    };
    const reply: Item = {
      id: 'a1',
      kind: 'assistant',
      time: at(8),
      text: 'I ran `make build` and `npm test`. Fixed both.',
    };
    const draw = (timing: TurnTiming, working: boolean) => (
      <Transcript
        sessionId="s"
        items={[items[0], failed, reply]}
        turnTimings={[timing]}
        interactions={[]}
        subagents={[]}
        live={working}
        working={working}
        provider="copilot"
        workdir="/w"
      />
    );
    const view = render(draw({ ...ended, todo: { done: 1, total: 2, pending: 1, open: 1 } }, false));
    const head = headOf(view.getByText(/Fixed both/));
    expect(within(head).getByRole('button', { name: /^Todo at the end of this turn/ })).toBeTruthy();
    // `npm test` did not run this turn: the neutral line, a disclosure on the head whose claims take a line of their own in it.
    const line = await within(head).findByRole('button', { name: '1 claim has no record in this turn' });
    expect(line.getAttribute('aria-expanded')).toBe('false');
    await user.click(line);
    const claims = within(head).getByRole('list', { name: 'Claims with no record in this turn' });
    expect(claims.textContent).toContain('npm test');
    // `make build` exited 2: its red stamp is under the reply, not on the head.
    const stamps = view.getByRole('list', { name: 'Receipts' });
    expect(stamps.textContent).toContain('make build');
    expect(head.contains(stamps)).toBe(false);
    expect(
      view
        .getByText(/Fixed both/)
        .closest('[data-history-anchor="a1"]')!
        .contains(stamps),
    ).toBe(true);
    // Still running: no claim is judged, and nothing of an outcome is on the sign-off.
    view.rerender(draw({ id: 't1', user_item_id: 'u1', started_at: at(0), state: 'working' }, true));
    expect(view.queryByRole('button', { name: /no record in this turn/ })).toBeNull();
    const running = headOf(view.getByText(/Fixed both/));
    expect(running.querySelector('[data-no-record]')).toBeNull();
    expect(running.querySelector('[data-outcome]')!.childElementCount).toBe(0);
  });

  describe('process notes', () => {
    const say = (id: string, s: number, text: string): Item => ({ id, kind: 'assistant', time: at(s), text });
    const talk: Item[] = [
      items[0],
      say('n1', 1, 'I will start with `secret-a.go` and [the guide](https://example.com/guide).'),
      edit('e1', 2, '/w/internal/secret-a.go'),
      say('n2', 4, 'Confirmed the bug.\n\nFixing it now:'),
      say('n3', 5, 'Two things are left:\n\n- the test\n- the docs'),
      say('n4', 6, 'Checked the other file too.'),
      say('n5', 8, 'Fixed both.'),
    ];
    const draw = (timing: TurnTiming, working: boolean) => (
      <Transcript
        sessionId="s"
        items={talk}
        turnTimings={[timing]}
        interactions={[]}
        subagents={[]}
        live={working}
        working={working}
        provider="copilot"
        workdir="/w"
      />
    );
    const noteOf = (view: ReturnType<typeof render>, text: string | RegExp) =>
      view.getByText(text).closest('[data-note]');

    test("an ended turn's earlier replies of prose alone read as notes on a rail; one with a list and the last reply stay whole", () => {
      const view = render(draw(ended, false));
      // Each run of notes shares one rail: the reply with a list between them stands whole and splits the runs.
      const runs = [...view.container.querySelectorAll('[data-notes]')];
      expect(
        runs.map((run) =>
          [...run.querySelectorAll('[data-note]')].map((note) => note.getAttribute('data-history-anchor')),
        ),
      ).toEqual([['n1', 'n2'], ['n4']]);
      // 13px and `muted`, never `faint`, under the words (css.test.mjs).
      const note = noteOf(view, /Confirmed the bug/)!;
      // Nothing of a note is folded away: both paragraphs, its code span and its link are there to read and use.
      expect(within(note as HTMLElement).getByText('Fixing it now:')).toBeTruthy();
      expect(within(noteOf(view, /I will start with/) as HTMLElement).getByText('secret-a.go').tagName).toBe('CODE');
      expect(
        within(noteOf(view, /I will start with/) as HTMLElement)
          .getByRole('link', { name: 'the guide' })
          .getAttribute('href'),
      ).toBe('https://example.com/guide');
      const list = view.getByText('Two things are left:').closest('[data-history-anchor="n3"]')!;
      expect(list.hasAttribute('data-note')).toBe(false);
      expect(list.closest('[data-notes]')).toBeNull();
      const last = view.getByText('Fixed both.').closest('[data-history-anchor="n5"]')!;
      expect(last.hasAttribute('data-note')).toBe(false);
    });

    test('while the turn runs every reply keeps its size; the notes come only once it has ended', () => {
      const view = render(draw({ id: 't1', user_item_id: 'u1', started_at: at(0), state: 'working' }, true));
      expect(view.container.querySelector('[data-note], [data-notes]')).toBeNull();
      expect(
        view.getByText('Checked the other file too.').closest('[data-history-anchor="n4"]')!.hasAttribute('data-note'),
      ).toBe(false);
      view.rerender(draw(ended, false));
      expect(view.container.querySelectorAll('[data-note]')).toHaveLength(3);
    });

    test.each([
      ['a table', '| a | b |\n| - | - |\n| 1 | 2 |'],
      ['a code block', 'Run this:\n\n```sh\nmake test\n```'],
      ['a heading', '## Plan\n\nFix the test.'],
      ['a chart', '```chart\n{"type":"bar"}\n```'],
      ['a diagram', '```mermaid\ngraph TD; A-->B;\n```'],
      ['a quote', '> Note that it fails.'],
      ['an image', 'See ![the page](shot.png) here.'],
      ['facts', '**Status:** fixed\n**Tests:** 4 passed'],
    ])('an earlier reply with %s keeps its full treatment', (_, text) => {
      const view = render(
        <Transcript
          sessionId="s"
          items={[items[0], say('n1', 1, text), say('n2', 2, 'Looking further.'), say('n5', 8, 'Fixed both.')]}
          turnTimings={[ended]}
          interactions={[]}
          subagents={[]}
          live={false}
          working={false}
          provider="copilot"
          workdir="/w"
        />,
      );
      expect(
        [...view.container.querySelectorAll('[data-note]')].map((note) => note.getAttribute('data-history-anchor')),
      ).toEqual(['n2']);
      expect(view.container.querySelector('[data-history-anchor="n1"]')!.hasAttribute('data-note')).toBe(false);
    });
  });

  test("an ended turn's Took splits its time in its tip: the model's own, its tool calls' and the time it waited on the user", () => {
    const view = render(
      <Transcript
        sessionId="s"
        items={items}
        turnTimings={[ended]}
        interactions={[]}
        subagents={[]}
        live={false}
        working={false}
        provider="copilot"
        workdir="/w"
      />,
    );
    const head = headOf(view.getByText('Fixed both.'));
    // Two one-second edits, less the second the turn waited.
    expect(within(head).getByRole('button', { name: /^Took 8s/ }).title).toMatch(
      / · model 4s · local 1s · waiting on you 1s$/,
    );
    // The counts are the toggle, after the time.
    expect(
      within(head).getByRole('button', { name: '2 files changed. Show the activity of this turn' }).textContent,
    ).toBe('2 files changed');
  });

  test("a running turn's sign-off says it works, for how long, its tokens so far and its failures, never the running command", () => {
    const failed: Item = {
      id: 'x1',
      kind: 'tool',
      time: at(2),
      ended_at: at(3),
      tool: { name: 'web_fetch', status: 'failed', input: JSON.stringify({ url: 'https://example.test' }) },
    };
    const running: Item = {
      id: 'r1',
      kind: 'tool',
      time: at(4),
      tool: { name: 'bash', status: 'running', input: JSON.stringify({ command: 'go test ./internal/vterm' }) },
    };
    const view = render(
      <Transcript
        sessionId="s"
        items={[items[0], failed, running]}
        turnTimings={[
          {
            id: 't1',
            user_item_id: 'u1',
            started_at: at(0),
            state: 'working',
            output_tokens: 4100,
            generation_ms: 79000,
          },
        ]}
        interactions={[]}
        subagents={[]}
        live
        working
        provider="copilot"
        workdir="/w"
        liveCard
      />,
    );
    const head = view.container.querySelector('[data-history-anchor^="turn-head-"]') as HTMLElement;
    expect(head.textContent).toMatch(/^Working/);
    expect(head.textContent).toContain('4,100 tokens·52 tok/s');
    expect(within(head).getByText('1 failed')).toBeTruthy();
    expect(head.textContent).not.toContain('go test');
    // One step mark: the running step's dots, at the foot.
    expect(view.container.querySelectorAll('[data-step-mark]')).toHaveLength(1);
  });

  test('a turn whose only step failed shows the failure then the chevron, with no dot before an empty count', () => {
    const failed: Item = {
      id: 'x1',
      kind: 'tool',
      time: at(1),
      ended_at: at(2),
      tool: { name: 'bash', status: 'failed', input: JSON.stringify({ command: 'go test ./...' }), output: 'boom' },
    };
    const timing = [{ ...ended, ended_at: at(3) }];
    const view = render(
      <Transcript
        sessionId="s"
        items={[items[0], failed]}
        turnTimings={timing}
        interactions={[]}
        subagents={[]}
        provider="copilot"
        workdir="/w"
      />,
    );
    const steps = view.getByRole('button', { name: '1 failed. Show the activity of this turn' });
    expect(steps.textContent).toBe('');
    // The sign-off's time is a word under the caption, so it is `muted`, never `faint`.
    const head = steps.closest('[data-history-anchor^="turn-head-"]') as HTMLElement;
    expect(head.className).toContain('text-muted');
    expect(head.className).not.toContain('text-faint');
    expect(steps.previousElementSibling?.textContent).not.toBe('·');
  });

  test("a turn head's counts are a name with separators, its failure says what broke, and each received step shows at once while the turn runs", () => {
    const thought: Item = {
      id: 'th',
      kind: 'reasoning',
      time: at(1),
      ended_at: at(2),
      text: 'Look at the tests first.',
    };
    const ran: Item = {
      id: 'c1',
      kind: 'tool',
      time: at(2),
      ended_at: at(3),
      tool: { name: 'bash', status: 'completed', input: JSON.stringify({ command: 'ls' }) },
    };
    const failed: Item = {
      id: 'x1',
      kind: 'tool',
      time: at(3),
      ended_at: at(4),
      tool: {
        name: 'bash',
        status: 'failed',
        input: JSON.stringify({ command: 'go test ./...' }),
        output: 'ok  pkg/a\n--- FAIL: TestRedraw (0.01s)\nexit status 1',
      },
    };
    const running: Item = {
      id: 'r1',
      kind: 'tool',
      time: at(5),
      tool: { name: 'bash', status: 'running', input: JSON.stringify({ command: 'go vet ./...' }) },
    };
    const timing = [{ id: 't1', user_item_id: 'u1', started_at: at(0), state: 'working' as const }];
    const draw = (list: Item[]) => (
      <Transcript
        sessionId="s"
        items={[items[0], ...list]}
        turnTimings={timing}
        interactions={[]}
        subagents={[]}
        live
        working
        provider="copilot"
        workdir="/w"
        liveCard
      />
    );
    const view = render(draw([thought, ran]));
    const counts = () => view.getByRole('button', { name: /activity of this turn/ });
    expect(counts().getAttribute('aria-label')).toBe('1 thought, 1 command. Show the activity of this turn');
    // Each item the stream brings shows in the same render: the count grows, the running call stands at the foot.
    view.rerender(draw([thought, ran, failed, running]));
    expect(counts().getAttribute('aria-label')).toBe('1 thought, 1 command, 1 failed. Show the activity of this turn');
    const head = view.container.querySelector('[data-history-anchor^="turn-head-"]') as HTMLElement;
    const failure = within(head).getByText('1 failed: --- FAIL: TestRedraw (0.01s)');
    expect(failure.getAttribute('title')).toBe('--- FAIL: TestRedraw (0.01s)');
    expect(view.getByText('go vet ./...', { exact: false })).toBeTruthy();
  });

  test("a turn's end folds once: its timing ending before the state flips brings no Working row under its Took, and the next start, the queue's included, keeps its own", async () => {
    renderApp('#task=t3');
    const Source = window.EventSource;
    onTestFinished(() => {
      window.EventSource = Source;
    });
    let stream: EventSource | undefined;
    let original: SnapshotData | undefined;
    window.EventSource = class extends Source {
      constructor(url: string | URL, options?: EventSourceInit) {
        super(url, options);
        if (String(url).startsWith('/api/events?'))
          this.addEventListener('snapshot', (event) => {
            stream = event.target as EventSource;
            original ??= JSON.parse((event as MessageEvent).data) as SnapshotData;
          });
      }
    };
    await waitFor(() => expect(original?.session?.id).toBe('t3'));
    const base = original!.session!;
    let seq = 1_000_000;
    const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();
    const prompt: Item = { id: 'u-next', kind: 'user', time: ago(5), text: 'Run the tests once more.' };
    const reply: Item = { id: 'a-next', kind: 'assistant', time: ago(1), text: 'Tests pass.' };
    // As the service sends them: the state and the turn's timing come apart, at the start and at the end.
    const send = (state: SessionDetail['state'], timings: TurnTiming[], items: Item[]) =>
      act(() =>
        stream!.dispatchEvent(
          new MessageEvent('snapshot', {
            data: JSON.stringify({
              ...original!,
              seq: ++seq,
              sessions: original!.sessions.map((s) => (s.id === 't3' ? { ...s, state } : s)),
              session: { ...base, state, items: [...base.items, ...items], turn_timings: timings },
            }),
          }),
        ),
      );
    const working = () => log().queryAllByText('Working').length;
    const prior = base.turn_timings ?? [];
    // The start: working before its timing comes, the last timing still the previous turn's, ended. The Working row holds the slot, then the sign-off works on after the reply.
    send('working', prior, [prompt]);
    await waitFor(() => expect(working()).toBe(1));
    const running: TurnTiming = { id: 'tt-next', user_item_id: 'u-next', started_at: ago(5), state: 'working' };
    send('working', [...prior, running], [prompt, reply]);
    await waitFor(() => expect(working()).toBe(1));
    // The end: the timing ends while the state still says working. The head says Took and nothing under it works.
    const ended: TurnTiming = { ...running, ended_at: ago(0), state: 'completed' };
    send('working', [...prior, ended], [prompt, reply]);
    await waitFor(() => expect(log().getAllByText('Took')).toHaveLength(prior.length + 1));
    expect(working()).toBe(0);
    // The queue's next prompt, its turn begun with the state never seen turning: its Working row holds the slot until its timing comes.
    const queued: Item = { id: 'u-queued', kind: 'user', time: ago(0), text: 'And run the linter.' };
    send('working', [...prior, ended], [prompt, reply, queued]);
    await waitFor(() => expect(working()).toBe(1));
    send('completed', [...prior, ended], [prompt, reply, queued]);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop turn' })).toBeNull());
    expect(working()).toBe(0);
  });

  test("a running turn's clock, on its card alone, leaves out approval and question waits, also after a remount", () => {
    vi.useFakeTimers();
    onTestFinished(() => vi.useRealTimers());
    const start = Date.parse(at(0));
    vi.setSystemTime(start + 5000);
    const working: TurnTiming = { id: 't1', user_item_id: 'u1', started_at: at(0), state: 'working' };
    const draw = (timing: TurnTiming) => (
      <Transcript
        sessionId="s"
        items={[items[0]]}
        turnTimings={[timing]}
        interactions={[]}
        subagents={[]}
        live
        working
        provider="copilot"
        workdir="/w"
        liveCard
      />
    );
    const view = render(draw(working));
    const clock = () => view.container.textContent!.match(/Working\s*(\S+)/)?.[1];
    act(() => vi.advanceTimersByTime(0));
    expect(clock()).toBe('5s');
    view.rerender(draw({ ...working, paused_at: new Date(start + 5000).toISOString() }));
    act(() => vi.advanceTimersByTime(60_000));
    expect(clock()).toBe('5s');
    view.rerender(draw({ ...working, paused_ms: 60_000 }));
    act(() => vi.advanceTimersByTime(1000));
    expect(clock()).toBe('6s');
    view.unmount();
    const again = render(draw({ ...working, paused_ms: 60_000 }));
    act(() => vi.advanceTimersByTime(0));
    expect(again.container.textContent).toContain('Working 6s');
  });

  test('a step reads its result words apart for a screen reader, and a non-zero exit is a failure', () => {
    const vet: Item = {
      id: 'v1',
      kind: 'tool',
      time: at(1),
      ended_at: at(2),
      tool: {
        name: 'bash',
        status: 'completed',
        exit_code: 1,
        input: JSON.stringify({ command: 'go vet ./...' }),
        output: 'redraw.go:88:2: unreachable code',
      },
    };
    const view = render(
      <Transcript
        sessionId="s"
        items={[items[0], vet, items[3]]}
        turnTimings={[ended]}
        interactions={[]}
        subagents={[]}
        live={false}
        working={false}
        provider="copilot"
        workdir="/w"
      />,
    );
    fireEvent.click(view.getByRole('button', { name: /activity of this turn/ }));
    // The dots are not read; a comma parts the words (the test DOM pads inline boundaries with a space).
    const name = (n: string) =>
      n.replaceAll(/\s+,/g, ',') === 'Ran go vet ./..., exit 1, redraw.go:88:2: unreachable code';
    expect(view.getByRole('button', { name })).toBeTruthy();
  });

  test('"Show all N calls" puts focus on the first step it showed', async () => {
    const user = userEvent.setup();
    const many: Item[] = Array.from({ length: 30 }, (_, i) => ({
      id: `m${i}`,
      kind: 'tool',
      time: at(1),
      tool: {
        name: i % 2 ? 'view' : 'bash',
        status: 'completed',
        input: JSON.stringify(i % 2 ? { path: `f${i}.go` } : { command: `echo ${i}` }),
      },
    }));
    const view = render(
      <Transcript
        sessionId="s"
        items={[items[0], ...many, items[3]]}
        turnTimings={[ended]}
        interactions={[]}
        subagents={[]}
        live={false}
        working={false}
        provider="copilot"
        workdir="/w"
      />,
    );
    await user.click(view.getByRole('button', { name: /activity of this turn/ }));
    expect(view.queryByRole('button', { name: /^Read f1\.go/ })).toBeNull();
    await user.click(view.getByRole('button', { name: '17 earlier steps · Show all 30 calls' }));
    await waitFor(() => expect(document.activeElement).toBe(view.getByRole('button', { name: /^Read f1\.go/ })));
  });

  test('open steps are one clock-stamped timeline: a run of one kind folds, its duration on the row, its calls indented without a clock', async () => {
    const user = userEvent.setup();
    const view = render(
      <Transcript
        sessionId="s"
        items={items}
        turnTimings={[ended]}
        interactions={[]}
        subagents={[]}
        live={false}
        working={false}
        provider="copilot"
        workdir="/w"
      />,
    );
    const head = view.getByRole('button', { name: /activity of this turn/ });
    // The turn line keeps counts only; durations live on the rows.
    expect(head.textContent).not.toMatch(/\(/);
    await user.click(head);
    const fold = await view.findByRole('button', { name: /^Edited 2 files/ });
    const row = fold.closest('[role="listitem"]')!;
    // Its clock (the full date in its tooltip), and its span from the first call's start to the last one's end.
    expect(row.firstElementChild!.getAttribute('title')).toBeTruthy();
    expect(row.children[3].textContent).toBe('3s');
    expect(view.queryByRole('button', { name: /^Edited secret-b\.go/ })).toBeNull();
    await user.click(fold);
    const call = await view.findByRole('button', { name: /^Edited secret-b\.go/ });
    // Per-step file names stay, behind the head; an unfolded call has its duration and no clock.
    const callRow = call.closest('[role="listitem"]')!;
    expect(callRow.textContent).toContain('1s');
    expect(callRow.querySelector('[title]')).toBeNull();
    // A call opens onto its raw input.
    await user.click(call);
    await waitFor(() => expect(call.getAttribute('aria-expanded')).toBe('true'));
    expect(callRow.textContent).toContain('secret-b.go');
  });
});

describe('requests', () => {
  test('a permission card is decided in place and the turn goes on', async () => {
    const { user } = await openTask('t14');
    const card = within(screen.getByRole('group', { name: 'Run a shell command outside the project' }));
    expect(card.getByText('chmod 0644 ~/sky-dodge.png')).toBeTruthy();
    await user.click(card.getByRole('button', { name: 'Allow once' }));
    await waitFor(() =>
      expect(screen.queryByRole('group', { name: 'Run a shell command outside the project' })).toBeNull(),
    );
    expect(await screen.findByRole('button', { name: 'Stop turn' })).toBeTruthy();
  });

  test('a question takes chosen options and typed text', async () => {
    const { user } = await openTask('t2');
    const card = within(screen.getByRole('group', { name: 'Which terminals should the explanation cover?' }));
    const answer = card.getByRole('button', { name: 'Answer' });
    expect(answer).toHaveProperty('disabled', true);
    await user.click(card.getByRole('checkbox', { name: 'GNOME Terminal' }));
    await user.click(card.getByRole('checkbox', { name: 'tmux inside either' }));
    await user.click(card.getByRole('checkbox', { name: 'GNOME Terminal' }));
    const texts = card.getAllByRole('textbox', { name: 'Your answer' });
    await user.type(texts[1], 'Mention the glyph set');
    expect(answer).toHaveProperty('disabled', false);
    await user.click(answer);
    await waitFor(() =>
      expect(screen.queryByRole('group', { name: 'Which terminals should the explanation cover?' })).toBeNull(),
    );
  });

  test('a pending permission card lists its options', async () => {
    await openTask('t6');
    const card = within(screen.getByRole('group', { name: 'Run a shell command outside the project' }));
    // The title carries the request: no state chip repeats the header's and the Thread list's.
    expect(card.queryByText('Needs permission')).toBeNull();
    expect(card.getByRole('button', { name: 'Deny' })).toBeTruthy();
  });
});

describe('history', () => {
  test.each([false, true])(
    'scrolling up a long compact task reads earlier pages (over chart: %s)',
    async (overChart) => {
      await openTask('t15');
      expect(await screen.findByText('Scroll up for earlier messages')).toBeTruthy();
      expect(log().queryByText('Turn 138: check pkg138 for unused exports.')).toBeNull();
      let target = conversation();
      if (overChart) {
        // A real chart's native wheel guard must not hide input from the history loader.
        const container = conversation().appendChild(document.createElement('div'));
        const chart = {
          title: 'History chart',
          kind: 'line' as const,
          labels: ['a', 'b'],
          series: [{ name: 'values', values: [2, 8] }],
        };
        render(
          <EChart
            option={chartOption(chart, { width: 480, height: 240 })}
            width={480}
            height={240}
            label="History chart"
          />,
          { container },
        );
        target = screen.getByRole('img', { name: 'History chart' });
        await waitFor(() => expect(target.querySelector('svg')).toBeTruthy());
        const historyRead = vi.spyOn(api, 'history');
        try {
          const zoom = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -120 });
          // Happy DOM omits wheel modifier fields, so set the actual browser field explicitly.
          Object.defineProperty(zoom, 'ctrlKey', { value: true });
          fireEvent(target, zoom);
          expect(historyRead).not.toHaveBeenCalled();
        } finally {
          historyRead.mockRestore();
        }
      }
      fireEvent.wheel(target, { deltaY: -120 });
      expect(await log().findByText('Turn 138: check pkg138 for unused exports.')).toBeTruthy();
      fireEvent.keyDown(conversation(), { key: 'PageUp' });
      expect(await log().findByText('Turn 126: check pkg126 for unused exports.')).toBeTruthy();
    },
  );

  test("a subagent picked from the strip's list opens in the pane as a conversation; its Thread crumb finds where in its reply, paging the history in", async () => {
    const { user } = await openTask('t15');
    const index = await openSubagentIndex(user);
    await user.click(index.getByRole('button', { name: /^Audit the remaining packages/ }));
    await user.click(await screen.findByRole('button', { name: 'Open as conversation' }));
    expect(await screen.findByRole('region', { name: 'Transcript of Audit the remaining packages' })).toBeTruthy();
    await user.click(within(screen.getByRole('navigation', { name: 'Trail' })).getAllByRole('button')[0]);
    await waitFor(() => expect(screen.queryByRole('region', { name: /^Transcript of / })).toBeNull());
    // Its reply's chip holds its call: the conversation lands there.
    const chip = await screen.findByRole('button', { name: /^1 subagent · [\d.]+M tokens · 1 done/ });
    await waitFor(() => expect(chip.classList.contains('animate-flash')).toBe(true));
    expect(chip.dataset.subagentItems).toContain('h-audit');
  });
});
