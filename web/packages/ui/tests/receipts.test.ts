import assert from 'node:assert/strict';
import test from 'node:test';
import { askReceipts, checkReceipt } from '../src/lib/receipts.ts';

const bash = (id, test_tool, exit_code = 0, extra = {}) => ({
  id,
  kind: 'tool',
  time: '2026-10-09T10:00:01Z',
  tool: { name: 'bash', status: 'completed', exit_code, ...(test_tool && { test_tool }), ...extra },
});

test('the outcome uses the latest main check, with no pass inferred from shell success or pending work', () => {
  const green = bash('first', 'go test', 0, { tests: { passed: 3, failed: 0 } });
  assert.equal(checkReceipt([bash('other', '')]), null);
  assert.deepEqual(checkReceipt([green, { ...bash('child', 'npm test', 1), agent_id: 'a' }]), {
    id: 'first',
    text: 'Last check · 3 passed',
    tone: 'success',
  });
  for (const status of ['pending', 'running', 'stopped'])
    assert.notEqual(checkReceipt([green, bash('retry', 'go test', 0, { status })]).tone, 'success');
  assert.equal(checkReceipt([green, bash('later', 'npm test')]).tone, 'muted');
  assert.equal(checkReceipt([green, bash('later', 'npm test', 0, { exit_code: undefined })]).text, 'No test result');
  assert.equal(
    checkReceipt([green, bash('later', 'npm test', 1, { tests: { passed: 4, failed: 0 } })]).text,
    'npm test failed · exit 1',
  );
  // A failure names the tool with the counts, or with the exit when there are none.
  assert.equal(
    checkReceipt([green, bash('later', 'npm test', 0, { tests: { passed: 4, failed: 1 } })]).text,
    'npm test: 1 failed',
  );
  assert.equal(checkReceipt([bash('go', 'go test', 1)]).text, 'go test failed · exit 1');
  assert.equal(checkReceipt([bash('old', '', 1, { tests: { passed: 4, failed: 1 } })]).text, 'Tests: 1 failed');
  assert.equal(checkReceipt([{ ...green, clipped: true }]).tone, 'muted');
});

test('the turns that ask in the same moment share a request, a Thread at a time and at most 64 replies in one', async () => {
  const requests = [];
  const api = {
    receipts: async (session, replies) => {
      requests.push([session, replies.length]);
      if (session === 'lost') throw new Error('offline');
      return Object.fromEntries(
        replies.filter((r) => r !== 'gone').map((r) => [r, { contradicted: [], unrecorded: [], of: r }]),
      );
    },
  };
  const many = Array.from({ length: 65 }, (_, i) => `r${i}`);
  const answers = await Promise.all([
    ...many.map((r) => askReceipts(api, 'a', r)),
    askReceipts(api, 'a', 'r0'),
    askReceipts(api, 'b', 'gone'),
    askReceipts(api, 'lost', 'r1'),
  ]);
  assert.deepEqual(requests, [
    ['a', 64],
    ['a', 2],
    ['b', 1],
    ['lost', 1],
  ]);
  assert.deepEqual(
    answers.map((a) => a?.of),
    [...many, 'r0', undefined, undefined],
  );
});
