import assert from 'node:assert/strict';
import test from 'node:test';
import { rowReason } from '../src/lib/rowReason.ts';
import { needsYouNow } from '../src/lib/tasks.ts';

const thread = (extra = {}) => ({
  id: 't',
  project_id: 'p',
  state: 'working',
  updated_at: '2026-12-31T08:00:00Z',
  subagents_running: 0,
  ...extra,
});
/** The line as a person reads it. */
const says = (extra, doing = undefined, unread = false) => {
  const r = rowReason(thread(extra), unread, doing);
  return r && `${r.tone}: ${[r.text, r.what].filter(Boolean).join(' | ')}`;
};

test('a thread that waits for you says what it asks', () => {
  const ask = (kind, title, detail = undefined) => ({
    state: kind === 'permission' ? 'awaiting_permission' : 'awaiting_answer',
    ask: { kind, title, detail },
  });
  assert.equal(says(ask('question', 'Which `package manager`?')), 'attention: Which package manager?');
  assert.equal(says(ask('plan_review', 'Plan')), 'attention: Plan ready');
  assert.equal(says(ask('permission', 'Run shell command')), 'attention: Needs permission to run a shell command');
  assert.equal(says(ask('permission', 'Run shell command', 'npm ci\n\nmore')), 'attention: Allow | npm ci');
  assert.equal(says(ask('permission', 'Write file', 'a.md')), 'attention: Allow writing | a.md');
  assert.equal(says(ask('permission', 'Confirm deploy', 'production')), 'attention: Confirm deploy | production');
  assert.equal(says(ask('question', 'why '.repeat(99))).length, 'attention: '.length + 120);
  assert.equal(rowReason(thread(ask('permission', 'Run shell command', 'npm ci')), false).code, true);
  // An older service names no request.
  assert.equal(says({ state: 'awaiting_permission' }), 'attention: Needs permission');
  assert.equal(says({ state: 'interrupted' }), 'attention: Interrupted');
  assert.equal(says({ state: 'interrupted', queue_paused: true }), 'attention: Interrupted | queue paused');
});

test('a colour that asks for you is only for the threads that the count "need you" has', () => {
  const asks = (extra) => /^(attention|danger):/.test(says(extra) ?? '');
  const states = ['idle', 'starting', 'working', 'awaiting_permission', 'awaiting_answer', 'completed', 'cancelled'];
  const extras = [
    {},
    { queue_paused: true },
    { waiting: { reason: 'limit', limit: 1 } },
    { waiting: { reason: 'limit', limit: 1 }, queue_paused: true },
    { retry: { attempt: 1, of: 3 } },
    { ship: { state: 'stuck', reason: 'checks failed' } },
    { settle_suggestion: 'merged' },
    { subagents_running: 1 },
  ];
  for (const state of [...states, 'failed', 'interrupted'])
    for (const extra of extras) {
      // Only a failed turn is tried again.
      if (extra.retry && state !== 'failed') continue;
      const s = { state, ...extra };
      assert.equal(asks(s), needsYouNow(thread(s)), JSON.stringify(s));
    }
  assert.equal(says({ state: 'completed', queue_paused: true }), 'neutral: Queue paused');
  assert.equal(
    says({ state: 'completed', queue_paused: true, waiting: { reason: 'limit', limit: 1 } }),
    'neutral: Waiting to start | 1 of 1 thread works',
  );
});

test('a thread at work says its step, and only that it works until the service names one', () => {
  assert.equal(says({}), 'work: Working');
  assert.equal(says({ state: 'starting' }), 'work: Starting');
  assert.equal(says({ state: 'starting', setup_started_at: 'x' }), 'work: Setting up the worktree');
  assert.equal(says({}, { kind: 'model' }), 'work: Thinking');
  assert.equal(says({}, { kind: 'model', by: 'subagent' }), 'work: Waiting on subagents');
  assert.equal(says({}, { kind: 'model', by: 'compaction' }), 'work: Compacting the conversation');
  assert.equal(says({ compacting: true }), 'work: Compacting the conversation');
  assert.equal(
    says({}, { kind: 'local', tool: 'bash', detail: 'go test ./...' }),
    'work: Running tests | go test ./...',
  );
  assert.equal(says({}, { kind: 'local', tool: 'view', detail: 'app.go' }), 'work: Reading | app.go');
  assert.equal(says({}, { kind: 'local', tool: 'uam_publish', detail: 'x' }), 'work: Publish');
  // Its todos are known before its first step.
  assert.equal(says({}, { todos: { done: 1, total: 3 } }), 'work: Working');
  assert.equal(says({ state: 'completed', subagents_running: 2 }), 'work: In the background | 2 subagents');
});

test('a failed thread says why', () => {
  assert.match(says({ state: 'failed', state_detail: 'gradle: exit code 1' }), /^danger: ./);
  assert.match(says({ state: 'failed', retry: {}, state_detail: 'rate limit' }), /^neutral: Retrying/);
});

test('a finished thread says its result until you read it, then nothing', () => {
  const done = {
    state: 'completed',
    diff: { files: 2, additions: 52, deletions: 3 },
    merge_request: { iid: 128, state: 'open' },
  };
  assert.equal(says(done, undefined, true), 'success: Finished | +52 −3 in 2 files, !128 open');
  assert.equal(says(done), null);
  assert.equal(says({ state: 'completed', outcome: 'Answered' }, undefined, true), 'success: Finished');
  assert.equal(says({ state: 'completed', outcome: 'Found the leak' }, undefined, true), 'success: Found the leak');
  assert.equal(says({ state: 'completed', settle_suggestion: 'merged' }), 'neutral: Can settle');
  assert.equal(says({ state: 'completed', budget: { reached: true } }, undefined, true), 'neutral: Budget reached');
  assert.equal(says({ state: 'cancelled' }), 'neutral: Stopped');
  assert.equal(says({ state: 'idle' }), null);
  assert.equal(says({ state: 'completed', stage: 'settled' }), null);
});
