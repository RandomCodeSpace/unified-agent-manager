// What the row of a thread says: the data that the lists of threads give to Nodaic's `Rows`.
import { describe, expect, test } from 'vitest';
import type { Project, SessionSummary } from '../../src/api';
import { childWords, rowMaker, settledItem, threadItem } from '../../src/components/sidebar/items';

const project = { id: 'p', name: 'notes-site', badge: { text: '3', color: 'pink' } } as Project;
const thread = (extra: Partial<SessionSummary> = {}) =>
  ({
    id: 't',
    project_id: 'p',
    title: 'Check the links',
    state: 'completed',
    model: 'claude-opus-5',
    updated_at: '2026-12-31T08:00:00Z',
    subagents_running: 0,
    ...extra,
  }) as SessionSummary;
const item = (extra?: Partial<SessionSummary>, facts = {}) => threadItem(thread(extra), { project, ...facts });

describe('the row of a thread', () => {
  test('a read one that rests has the name of its project, and is not strong', () => {
    expect(item()).toMatchObject({ title: 'Check the links', detail: 'notes-site', strong: false });
    expect(item().state).toBeUndefined();
    // Its mark says how it is, unless the line does.
    expect(item().tile?.label).toBe('Finished');
    expect(item({ state: 'cancelled' })).toMatchObject({ detail: 'notes-site, stopped', tile: { label: undefined } });
    expect(item({ settle_suggestion: 'merged' }).detail).toBe('notes-site, can settle');
  });

  test('one that waits for you is strong and says what it asks; its project is on its mark', () => {
    const row = item({ state: 'awaiting_answer', ask: { kind: 'question', title: 'Which size?' } });
    expect(row.strong).toBe(true);
    expect(row.state).toEqual({ tone: 'attention', label: 'Needs answer', text: 'Which size?', more: undefined });
    expect(row.detail).toBeUndefined();
    expect(row.tile?.label).toBe('notes-site');
  });

  test('one at work says its step, and how far its todos are', () => {
    const doing = {
      kind: 'local' as const,
      tool: 'bash',
      detail: 'npm test',
      todos: { done: 3, in_progress: 2, blocked: 1, total: 8 },
    };
    const row = item({ state: 'working' }, { doing });
    expect(row.state).toMatchObject({ tone: 'work', label: 'Working', text: 'Running tests', more: 'npm test' });
    expect(row.meter).toMatchObject({ text: '3 of 8', items: [...'dddwwboo'] });
    // Its list of the last turn is no news any more.
    expect(item({}, { doing }).meter).toBeUndefined();
  });

  test('its signs are a routine, a draft and the models it used', () => {
    const models_used = ['claude-opus-5', 'gpt-5.6-sol', 'gemini-3', 'claude-haiku-4.5'].map((model, i) => ({
      model,
      requests: 9 - i,
    }));
    const labels = item({ routine_id: 'r', models_used }, { draft: true }).signs?.map((sign) => sign.label);
    expect(labels?.slice(0, 2)).toEqual(['Started by a routine', 'Draft']);
    expect(labels).toHaveLength(5);
    expect(item({ models_used }).signs?.at(-1)).toMatchObject({ text: '+1' });
  });

  test('a card says what its threads need, or how far they are, and keeps its own reason', () => {
    const children = [item({ id: 'a' }), item({ id: 'b' })];
    const card = (parts: string, extra = {}) => item(extra, { children, parts });
    expect(card('dw').detail).toBe('1 working, 1 of 2 done');
    expect(card('dw').tile?.label).toBe('notes-site, Finished');
    expect(card('dw').meter?.items).toEqual(['d', 'w']);
    expect(card('wy').state).toMatchObject({ tone: 'attention', text: '1 needs you, 1 working, 0 of 2 done' });
    expect(card('dw', { state: 'failed', state_detail: 'No space left' }).state?.tone).toBe('danger');
    expect(card('dw').open).toBe(true);
    expect(item({}, { children, parts: 'dw', closed: true }).open).toBe(false);
    expect(childWords('eeyyw')).toBe('2 need you, 2 failed, 1 working, 0 of 5 done');
  });

  test('a thread in a card says its result also when you read it, and only the project that is not the one of the card', () => {
    const row = item({ outcome: 'Found the leak' }, { child: true });
    expect(row.state).toMatchObject({ tone: 'success', label: 'Finished', text: 'Found the leak' });
    expect(row.tile).toBeUndefined();
    expect(row.end).toBeUndefined();
    expect(item({}, { child: true, foreign: true }).end).toBe('notes-site');
  });

  test('a thread in a card on a wide page says its state once, and keeps the command that it asks for', () => {
    const facts = { child: true, columns: true };
    const failed = item({ state: 'failed', failure_kind: 'query', state_detail: 'exit code 1' }, facts);
    expect(failed.state).toEqual({ tone: 'danger', label: 'Error', text: 'Error' });
    const asks = item(
      { state: 'awaiting_permission', ask: { kind: 'permission', title: 'shell', detail: 'npm test' } },
      facts,
    );
    expect(asks.state).toMatchObject({ label: 'Needs permission', more: 'npm test' });
  });

  test('a settled one is quiet', () => {
    expect(settledItem(thread(), project, false)).toMatchObject({ title: 'Check the links', signs: [], strong: false });
  });

  test('a thread keeps its row while its facts are the same, so a list draws only what changed', () => {
    const make = rowMaker();
    const [a, b] = [thread({ id: 'a' }), thread({ id: 'b' })];
    const row = make(a, { project });
    expect(make(a, { project, draft: undefined })).toBe(row);
    expect(make(a, { project, draft: true })).not.toBe(row);
    expect(make({ ...a }, { project })).not.toBe(row);
    const card = (parts: string) => make(b, { project, parts, children: [make(a, { project, child: true })] });
    expect(card('d')).toBe(card('d'));
    expect(card('d')).not.toBe(card('w'));
  });
});
