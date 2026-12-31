import assert from 'node:assert/strict';
import test from 'node:test';
import { rowReason } from '../src/lib/rowReason.ts';
import { rowWide, settleLines } from '../src/lib/rowWide.ts';
import { askedRow } from '../src/lib/askWords.ts';

const thread = (extra = {}) => ({
  id: 't',
  project_id: 'p',
  state: 'completed',
  state_detail: '',
  updated_at: '2026-12-31T08:00:00Z',
  subagents_running: 0,
  workdir: '/home/user/projects/site',
  capabilities: { permissions: true, questions: true },
  ...extra,
});
/** A line as a person reads it, with the tone of each part that has one. */
const read = (line) =>
  (typeof line === 'string' ? [line] : line)
    .map((part) => {
      if (typeof part === 'string') return part;
      const text = part.code ? `\`${part.text}\`` : part.text;
      return part.tone ? `<${part.tone}>${text}</>` : text;
    })
    .join('');
const lines = (extra, { doing, unread = false, parts } = {}) => {
  const s = thread(extra);
  return rowWide(s, rowReason(s, unread, doing), { parts }).lines.map(read);
};

test('a row says the reason of its state, then what goes with it', () => {
  const doing = { kind: 'local', tool: 'bash', detail: 'go test ./...' };
  assert.deepEqual(lines({ state: 'working', subagents_running: 3 }, { doing }), [
    '<work>Running tests</> `go test ./...`',
    '3 agents work',
  ]);
  assert.deepEqual(lines({ subagents_running: 1 }), ['<work>In the background</> 1 subagent']);
  assert.deepEqual(lines({ state: 'failed', failure_kind: 'query', state_detail: 'exit code 1\nmore' }), [
    '<danger>Provider error</> exit code 1',
  ]);
  assert.deepEqual(lines({ state: 'interrupted', queue_paused: true, queued: 1 }), [
    '<attention>Interrupted</> queue paused',
  ]);
  assert.deepEqual(lines({ state: 'cancelled', stop_reason: 'time_limit', outcome: 'Read 3 files' }), [
    'Stopped: time limit',
    'Read 3 files',
  ]);
});

test('a finished row says its result, and the changes only at the end', () => {
  const done = {
    outcome: 'Fixed the flaky test; 3 files changed; tests fail',
    diff: { files: 3, additions: 17, deletions: 1 },
    merge_request: { iid: 128, state: 'opened' },
  };
  assert.deepEqual(lines(done, { unread: true }), [
    '<success>Finished</> Fixed the flaky test; <danger>tests fail</>',
    '!128 open',
  ]);
  assert.deepEqual(lines(done), ['Fixed the flaky test; <danger>tests fail</>', '!128 open']);
  const { end } = rowWide(thread(done), null);
  assert.deepEqual(end.map(read), ['<added>+17</> <removed>−1</>', '3 files']);
  assert.deepEqual(rowWide(thread({ diff: { files: 1, additions: 0, deletions: 4 } }), null).end.map(read), [
    '<removed>−4</>',
    '1 file',
  ]);
  assert.equal(rowWide(thread(), null).end, undefined);
});

test('a quiet row says what is saved nowhere else, what its threads did and its budget', () => {
  const own = { worktree: { path: '/w', branch: 'uam/x' }, git_pending: { uncommitted: 2, unpushed: 1 } };
  assert.deepEqual(lines(own), ['2 files not committed, 1 commit not pushed', 'Own worktree, branch uam/x']);
  // Work in a folder that threads share is not only its own.
  assert.deepEqual(lines({ git_pending: own.git_pending }), ['Finished']);
  assert.deepEqual(lines({ outcome: 'Answered' }, { parts: 'dye' }), [
    '3 threads: <attention>1 needs you</>, <danger>1 failed</>, 1 done',
  ]);
  assert.deepEqual(lines({ outcome: 'Read it', budget: { credits: 50, spent: 12 } }), [
    'Read it',
    'Budget: 12 of 50 AI credits',
  ]);
  assert.deepEqual(lines({ budget: { credits: 50, spent: 50, reached: true }, outcome: 'Read it' }), [
    'Budget reached',
    'Read it',
  ]);
});

test('a settled row says its result, else who settled it', () => {
  const settled = { stage: 'settled', state: 'closed' };
  assert.deepEqual(lines({ ...settled, outcome: 'Read it' }), ['Read it']);
  assert.deepEqual(lines({ ...settled, settled_by: 'auto' }), ['Settled after 7 quiet days']);
  assert.deepEqual(lines(settled), ['Settled by you']);
});

test('what can settle says why, and what its threads left', () => {
  const s = thread({ settle_suggestion: 'The change is merged', outcome: 'Bumped 6 packages' });
  assert.deepEqual(settleLines(s).map(read), ['<success>The change is merged</>', 'Bumped 6 packages']);
  assert.deepEqual(settleLines(s, 'de').map(read), [
    '<success>The change is merged</> Bumped 6 packages',
    '2 threads: <danger>1 failed</>, 1 done',
  ]);
});

const OPTIONS = [
  { id: 'once', label: 'Allow once', allow_once: true },
  {
    id: 'session',
    label: 'Allow all',
    hint: 'Allows every rm command without asking until this Copilot session ends.',
  },
  { id: 'no', label: 'Deny', reject: true },
];
const asks = (ask, fits = 100) => {
  const row = askedRow(thread({ state: 'awaiting_permission', ask: { id: 'a', kind: 'permission', ...ask } }), fits);
  return { lines: row.lines.map(read), buttons: row.buttons.map((b) => (b.primary ? `[${b.label}]` : b.label)) };
};
const command = (detail, more = {}) => ({ title: 'Run shell command', detail, options: OPTIONS, ...more });

test('a permission is answered in its row, and only a harmless one has the blue button', () => {
  assert.deepEqual(asks(command('npm test')), {
    lines: ['<attention>Run a shell command</>', '`npm test`'],
    buttons: ['Deny', '[Allow once]'],
  });
  assert.deepEqual(asks(command('chmod 0644 ~/sky.png')), {
    lines: [
      '<attention>Run a shell command outside the project</>, changes file permissions',
      '`chmod 0644 ~/sky.png`',
    ],
    buttons: ['Deny', 'Allow once'],
  });
  assert.deepEqual(asks({ title: 'Write file', detail: '/home/user/projects/site/a.md', options: OPTIONS }), {
    lines: ['<attention>Write a file</>', '`a.md`'],
    buttons: ['Deny', '[Allow once]'],
  });
});

test('a command that the row does not show whole is never allowed there: it shows the dangerous line', () => {
  const long = [...Array(22).fill('echo ok'), 'rm -f ~/.zcompdump*', ...Array(6).fill('echo ok')].join('\n');
  assert.deepEqual(asks(command(long)), {
    lines: [
      '<attention>Run a shell command outside the project</>, <danger>deletes files</>',
      '`rm -f ~/.zcompdump*` line 23 of 29',
    ],
    buttons: ['Review'],
  });
  assert.deepEqual(asks(command('npm test -- --a-long-name'), 10), {
    lines: ['<attention>Run a shell command</>', '`npm test…`'],
    buttons: ['Review'],
  });
  assert.deepEqual(asks(command('npm test', { cut: true })).buttons, ['Review']);
  // An older service gives no way to answer.
  assert.deepEqual(asks(command('npm test', { id: undefined })).buttons, ['Review']);
});

test('a question says its choices or its reason, and is answered in the thread', () => {
  const question = (ask) => asks({ kind: 'question', title: 'Which one?', ...ask }, 30);
  assert.deepEqual(question({ choices: ['pnpm (Recommended)', 'npm'], more_choices: 2 }), {
    lines: ['<attention>Which one?</>', 'pnpm (Recommended), npm, 2 more'],
    buttons: ['Answer'],
  });
  assert.deepEqual(question({ reason: 'Name it', choices: ['a'] }).lines, ['<attention>Which one?</>', 'Name it']);
  assert.deepEqual(question({ fields: 3 }).lines, ['<attention>Which one?</>, and 2 more questions']);
  assert.equal(question({ title: 'long '.repeat(20), choices: ['a'] }).lines.length, 1);
  assert.deepEqual(asks({ kind: 'plan_review', title: 'Plan' }), {
    lines: ['<attention>Plan ready</>'],
    buttons: ['Review'],
  });
});
