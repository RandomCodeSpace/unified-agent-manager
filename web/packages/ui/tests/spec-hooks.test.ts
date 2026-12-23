import assert from 'node:assert/strict';
import test from 'node:test';
import type { Item } from '../src/api/types-session.ts';
import { growsLinearly } from './growth.ts';
import { summarizeTurn } from '../src/lib/transcript/activity.ts';
import { extensionStepsOn, leadsWithSpecCommand } from '../src/lib/spec.ts';
import { hookCommands, hookLabel, hookSkillCommand, parseHookBlocks, turnHooks } from '../src/lib/specHooks.ts';

const registered = hookCommands([
  { extension: 'git', command: 'speckit.git.commit' },
  { extension: 'agent-context', command: 'speckit.agent-context.update' },
])!;

const optionalAfter = `## Extension Hooks

**Optional Hook**: git
Command: \`/speckit.git.commit\`
Description: Auto-commit after implementation

Prompt: Commit implementation changes?
To execute: \`/speckit.git.commit\``;

const automaticBefore = `## Extension Hooks

**Automatic Pre-Hook**: git
Executing: \`/speckit.git.commit\`
EXECUTE_COMMAND: speckit.git.commit

Wait for the result of the hook command before proceeding to the Outline.`;

test('a block that matches the template in full leaves the reply', () => {
  const r = parseHookBlocks(`Implement is done. All 14 tasks are ticked.\n\n${optionalAfter}\n`);
  assert.equal(r.text, 'Implement is done. All 14 tasks are ticked.');
  assert.deepEqual(r.hooks, [
    {
      optional: true,
      when: 'after',
      extension: 'git',
      command: 'speckit.git.commit',
      prompt: 'Commit implementation changes?',
      description: 'Auto-commit after implementation',
    },
  ]);
  const auto = parseHookBlocks(`${automaticBefore}\n\nRunning the hook first.`);
  assert.equal(auto.text, 'Running the hook first.');
  assert.deepEqual(auto.hooks, [{ optional: false, when: 'before', extension: 'git', command: 'speckit.git.commit' }]);
  // Fenced as the command file shows it, and an automatic hook after the step, which has no wait line.
  const after =
    '```\n## Extension Hooks\n\n**Automatic Hook**: git\nExecuting: `/speckit.git.commit`\nEXECUTE_COMMAND: speckit.git.commit\n```';
  assert.deepEqual(parseHookBlocks(after), {
    text: '',
    hooks: [{ optional: false, when: 'after', extension: 'git', command: 'speckit.git.commit' }],
  });
});

test('a partial or altered block stays as text', () => {
  const altered = [
    // No To execute line.
    optionalAfter.replace(/\nTo execute: .*$/, ''),
    // Two different commands.
    optionalAfter.replace('To execute: `/speckit.git.commit`', 'To execute: `/speckit.git.push`'),
    // Words of its own in the block.
    optionalAfter.replace('Prompt:', 'I suggest this.\nPrompt:'),
    // A different heading.
    optionalAfter.replace('## Extension Hooks', '## Hooks'),
    // The template itself, with its placeholders.
    '## Extension Hooks\n\n**Optional Hook**: {extension}\nCommand: `/{command}`\nDescription: {description}\n\nPrompt: {prompt}\nTo execute: `/{command}`',
    // A pre-hook without its wait line, an automatic hook after the step with one.
    automaticBefore.replace(/\n\nWait for .*$/, ''),
    automaticBefore.replace('Automatic Pre-Hook', 'Automatic Hook'),
    // An opening fence never closed, and text right after the block on its line.
    '```\n' + optionalAfter,
    `${optionalAfter} now`,
    // No prompt.
    optionalAfter.replace('Prompt: Commit implementation changes?', 'Prompt: '),
  ];
  for (const text of altered) {
    const r = parseHookBlocks(text);
    assert.equal(r.text, text, text);
    assert.equal(r.hooks.length, 0, text);
  }
  const plain = 'Nothing to see.\n\n\n\nStill here.';
  assert.equal(parseHookBlocks(plain).text, plain);
});

test('several blocks in one reply each leave it', () => {
  const agent = optionalAfter
    .replace('**Optional Hook**: git', '**Optional Hook**: agent-context')
    .replaceAll('speckit.git.commit', 'speckit.agent-context.update')
    .replace('Description: Auto-commit after implementation', 'Description: ')
    .replace('Prompt: Commit implementation changes?', 'Prompt: Execute speckit.agent-context.update?');
  const r = parseHookBlocks(`Plan is done.\n\n${optionalAfter}\n\n${agent}\n\nNext, run Tasks.`);
  assert.equal(r.text, 'Plan is done.\n\nNext, run Tasks.');
  assert.deepEqual(
    r.hooks.map((h) => [h.extension, h.command, h.description]),
    [
      ['git', 'speckit.git.commit', 'Auto-commit after implementation'],
      ['agent-context', 'speckit.agent-context.update', undefined],
    ],
  );
});

test('hook words', () => {
  assert.equal(hookLabel('speckit.git.commit'), 'Git commit');
  assert.equal(hookLabel('speckit-agent-context-update'), 'Agent context update');
  assert.equal(hookLabel('speckit'), 'Speckit');
  assert.equal(hookSkillCommand('speckit.git.commit'), '/speckit-git-commit');
});

const item = (id: string, kind: Item['kind'], more: Partial<Item> = {}): Item =>
  ({ id, kind, time: `2026-12-18T10:00:0${id.length}Z`, ...more }) as Item;
const call = (id: string, name: string, input: object) =>
  item(id, 'tool', { tool: { name, status: 'completed', input: JSON.stringify(input) } as Item['tool'] });

test('a turn hands its hooks to the timeline and nests an automatic hook calls', () => {
  const entries = [
    item('u', 'user', { text: '/speckit-implement' }),
    call('s1', 'skill', { skill: 'speckit-implement' }),
    item('a1', 'assistant', { text: automaticBefore }),
    call('s2', 'skill', { skill: 'speckit-git-commit' }),
    call('b1', 'bash', { command: 'git add -A' }),
    call('b2', 'bash', { command: 'git commit -m x' }),
    call('r1', 'view', { path: 'tasks.md' }),
    item('a2', 'assistant', { text: `Implement is done.\n\n${optionalAfter}` }),
    item('sub', 'assistant', { text: optionalAfter, agent_id: 'x' }),
  ].map((i) => ({ item: i }));
  const r = turnHooks(entries, registered);
  assert.ok(r);
  assert.deepEqual(
    r.entries.map((e) => e.item?.id),
    ['u', 's1', 's2', 'b1', 'b2', 'r1', 'a2', 'sub'],
  );
  assert.equal(r.entries[6].item?.text, 'Implement is done.');
  assert.equal(entries[7].item.text?.includes('Extension Hooks'), true, 'the raw item is unchanged');
  const first = r.hooks.byItem.get('a1')!;
  assert.equal(first[0].step, 'Implement');
  assert.deepEqual(
    first[0].items.map((x) => x.id),
    ['s2', 'b1', 'b2'],
  );
  assert.deepEqual([...r.hooks.nested], ['s2', 'b1', 'b2']);
  assert.equal(r.hooks.byItem.get('a2')![0].items.length, 0);
  assert.ok(r.hooks.key.includes('hook:a1:0'));
  // The same items parse once: the stripped reply keeps its identity.
  assert.equal(turnHooks(entries, registered)!.entries[6].item, r.entries[6].item);
  assert.equal(turnHooks([{ item: item('x', 'assistant', { text: 'plain' }) }], registered), null);
  // With no step command, the step skill names the step; with neither, none.
  const loaded = turnHooks(
    [
      { item: call('s', 'skill', { skill: 'speckit-plan' }) },
      { item: item('a', 'assistant', { text: optionalAfter }) },
    ],
    registered,
  )!;
  assert.equal(loaded.hooks.byItem.get('a')![0].step, 'Plan');
  assert.equal(
    turnHooks([{ item: item('a', 'assistant', { text: optionalAfter }) }], registered)!.hooks.byItem.get('a')![0].step,
    '',
  );
});

test('a hostile reply parses in linear time', () => {
  const block = '## Extension Hooks\n**Automatic Pre-Hook**: git\nExecuting: `/speckit.git.commit`\n';
  const replies: Record<string, (n: number) => string> = {
    'spaces in a description': (n) => 'Description: ' + ' \t'.repeat(n / 2) + 'x',
    'spaces after a description': (n) =>
      '## Extension Hooks\n\n**Optional Hook**: git\nCommand: `/speckit.git.commit`\nDescription: ' + ' '.repeat(n),
    'empty lines after blocks': (n) => (block + '\n'.repeat(n / 20)).repeat(20),
    'an open command': (n) => 'Prompt: ' + 'a '.repeat(n / 2) + '\nTo execute: `/speckit.git.commit',
  };
  for (const [name, make] of Object.entries(replies))
    growsLinearly(name, 40_000, make, (text) => assert.equal(parseHookBlocks(text).hooks.length, 0));
  // Past the cap, nothing is parsed.
  const big = `${optionalAfter}\n${'x'.repeat(200_001)}`;
  assert.equal(parseHookBlocks(big).text, big);
});

test('a block inside a larger fence stays, as does one with no Spec Kit command or no registered hook', () => {
  const quoted = `The template looks like this:\n\n\`\`\`markdown\nIntro\n${optionalAfter}\n\`\`\`\n\nThat is all.`;
  assert.deepEqual(parseHookBlocks(quoted), { text: quoted, hooks: [] });
  const tilde = `~~~\n${optionalAfter}\n~~~`;
  assert.equal(parseHookBlocks(tilde).hooks.length, 0);
  // After a fence closes, a block is read again.
  assert.equal(parseHookBlocks(`\`\`\`\ncode\n\`\`\`\n\n${optionalAfter}`).hooks.length, 1);
  const other = optionalAfter.replaceAll('speckit.git.commit', 'deploy.prod');
  assert.equal(parseHookBlocks(other).hooks.length, 0);
  const unregistered = optionalAfter.replaceAll('speckit.git.commit', 'speckit.git.push');
  const turn = turnHooks([{ item: item('a', 'assistant', { text: unregistered }) }], registered);
  assert.equal(turn, null);
  assert.equal(hookCommands([]), null);
});

test('an automatic hook whose skill never loaded has not run', () => {
  const r = turnHooks([{ item: item('a', 'assistant', { text: automaticBefore }) }], registered)!;
  assert.equal(r.hooks.byItem.get('a')![0].ran, false);
});

test('the turn line counts the hooks', () => {
  const s = summarizeTurn([], { live: false, hooks: 2 });
  assert.equal(s.count, 2);
  assert.equal(s.label, '2 hooks');
});

test('extension commands lead a message; both switches show extension steps', () => {
  assert.equal(leadsWithSpecCommand('/speckit-bug-assess the login fails'), true);
  assert.equal(leadsWithSpecCommand('fix /speckit-bug-assess'), false);
  assert.equal(extensionStepsOn({ spec_tools: true, sdd_extension_steps: true }), true);
  assert.equal(extensionStepsOn({ spec_tools: false, sdd_extension_steps: true }), false);
  assert.equal(extensionStepsOn({ spec_tools: true }), false);
});

test('a line that starts with a code span opens no fence', () => {
  // As CommonMark: a backtick fence's info string holds no backtick, so the block after this line is read.
  const text = `\`\`\`git status\`\`\` shows a clean tree.\n\n${optionalAfter}`;
  assert.equal(parseHookBlocks(text).hooks.length, 1);
  // A tilde fence may hold backticks in its info string, and still opens one.
  assert.equal(parseHookBlocks(`~~~ \`x\`\n${optionalAfter}\n~~~`).hooks.length, 0);
});
