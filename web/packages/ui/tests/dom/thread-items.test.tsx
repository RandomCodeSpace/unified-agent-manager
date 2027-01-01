// What the row of a thread says: the data that the lists of threads give to Nodaic's `Rows`.
import { describe, expect, test } from 'vitest';
import type { Project, SessionSummary } from '../../src/api';
import { rowMaker, settledItem, threadItem } from '../../src/components/sidebar/items';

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
    const labels = item({ routine_id: 'r', models_used }, { draft: 'and then' }).signs?.map((sign) => sign.label);
    expect(labels?.slice(0, 2)).toEqual(['Started by a routine', 'Draft']);
    expect(labels).toHaveLength(5);
    expect(item({ models_used }).signs?.at(-1)).toMatchObject({ text: '+1' });
  });

  test('a thread of a group has one short line, and a second one only where it waits for you or failed', () => {
    const member = (extra: Partial<SessionSummary>, facts = {}) => item(extra, { member: true, ...facts });
    const rests = member({ models_used: [{ model: 'gpt-5-mini', requests: 1 }] });
    expect(rests.detail).toBeUndefined();
    expect(rests.state).toBeUndefined();
    expect(rests.signs).toEqual([]);
    expect(rests.point?.label).toBe('notes-site, Finished');
    const works = member(
      { state: 'working' },
      { doing: { kind: 'local', tool: 'bash', todos: { done: 1, total: 2 } } },
    );
    expect(works.state).toBeUndefined();
    expect(works.meter).toBeUndefined();
    expect(works.point?.label).toBe('notes-site, Working');
    const asks = member({ state: 'awaiting_answer', ask: { kind: 'question', title: 'Which size?' } });
    expect(asks.state).toMatchObject({ tone: 'attention', text: 'Which size?' });
    expect(asks.point?.label).toBe('notes-site');
    expect(member({ state: 'failed', state_detail: 'No space left' }).state?.tone).toBe('danger');
    expect(member({}, { draft: 'and then' }).signs).toMatchObject([{ label: 'Draft' }]);
  });

  test('a draft has the second line with its words, and a state goes before it', () => {
    const rests = item({}, { draft: 'also check the tests' });
    expect(rests.detail).toBe('also check the tests');
    expect(rests.signs?.[0]).toMatchObject({ label: 'Draft', icon: { props: { 'data-draft-words': '' } } });
    const works = item({ state: 'working' }, { draft: 'also check the tests' });
    expect(works.state?.tone).toBe('work');
    expect(works.signs?.[0]).toMatchObject({ label: 'Draft' });
    expect(works.signs?.[0]).not.toMatchObject({ icon: { props: { 'data-draft-words': '' } } });
  });

  test('a settled one is quiet', () => {
    expect(settledItem(thread(), project, false)).toMatchObject({ title: 'Check the links', signs: [], strong: false });
  });

  test('a thread keeps its row while its facts are the same, so a list draws only what changed', () => {
    const make = rowMaker();
    const a = thread({ id: 'a' });
    const row = make(a, { project });
    expect(make(a, { project, draft: undefined })).toBe(row);
    expect(make(a, { project, draft: true })).not.toBe(row);
    expect(make({ ...a }, { project })).not.toBe(row);
  });
});
