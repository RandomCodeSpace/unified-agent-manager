import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { parse, stripTypes, walk } from './oxc.ts';
import {
  applyPick,
  argumentTrigger,
  autopilotAction,
  commandPending,
  commandReason,
  effortLabel,
  enterActions,
  entersRiskiest,
  filterCommands,
  parseCommand,
  pruneFiles,
  removeToken,
  triggerAt,
} from '../src/lib/composer.ts';
import { sentWith } from '../src/lib/drafts.ts';

test('the active composer permits draft settings and retains settings in prompt identity and payload', async () => {
  // The composer's code without its types, so each expression below runs as written.
  const declarations = new Map();
  let promptCall;
  for (const file of [
    'composer/ComposerToolbar.tsx',
    'composer/useNextSettings.ts',
    'composer/useSendRules.ts',
    'composer/useSend.ts',
  ]) {
    const { program, text } = parse(
      file.replace(/tsx?$/, 'jsx'),
      await stripTypes(await readFile(new URL(`../src/components/${file}`, import.meta.url), 'utf8'), file),
      'jsx',
    );
    walk(program, (node) => {
      if (node.type === 'VariableDeclarator') declarations.set(text(node.id), node.init && text(node.init));
      if (node.type === 'CallExpression' && text(node.callee) === 'api.prompt') promptCall = text(node);
    });
  }
  const evaluate = (expression, bindings) => {
    assert.ok(expression);
    const exports = {};
    runInNewContext(`'use strict'; exports.value = ${expression}`, { ...bindings, exports });
    return exports.value;
  };
  const init = (name, bindings) => evaluate(declarations.get(name), bindings);
  assert.equal(init('settingsLocked', { live: true, busy: null, locked: false }), false);
  assert.equal(init('settingsLocked', { live: true, busy: 'send', locked: false }), true);
  assert.equal(init('settingsLocked', { live: true, busy: null, locked: true }), true);
  const current = { model: 'a', effort: 'low', context_size: 'default' };
  assert.equal(init('selectionChanged', { session: current, selection: current }), false);
  assert.equal(init('selectionChanged', { session: current, selection: { ...current, effort: 'high' } }), true);
  // Draft settings make a steer impossible: Send is After this turn and Enter queues (Send now stays in its menu, dimmed).
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(
        init('{ enter, modified }', {
          enterActions,
          live: true,
          appSettings: { send_default: 'steer' },
          steerBlocked: 'Queue new settings',
        }),
      ),
    ),
    { enter: 'queue', modified: 'queue' },
  );
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(
        init('{ enter, modified }', {
          enterActions,
          live: true,
          appSettings: { send_default: 'steer' },
          steerBlocked: '',
        }),
      ),
    ),
    { enter: 'steer', modified: 'queue' },
  );
  const input = {
    t: 'follow up',
    files: ['notes.md'],
    attachmentIds: ['image-id'],
    cmd: null,
    selection: current,
    compacts: false,
    specKit: null,
  };
  const what = init('what', { ...input, sentWith });
  // Compact first and Spec Kit come and go by themselves, so they make no other request: a message that the service has
  // is not repeated for them, and one that it does not have goes with what is chosen now.
  assert.equal(init('what', { ...input, sentWith, compacts: true, specKit: 'all' }), what);
  assert.equal(init('what', { ...input, sentWith, selection: { ...current } }), what);
  assert.notEqual(init('what', { ...input, sentWith, files: [] }), what);
  assert.notEqual(init('what', { ...input, sentWith, attachmentIds: [] }), what);
  for (const change of [{ model: 'b' }, { effort: 'high' }, { context_size: 'long_context' }])
    assert.notEqual(init('what', { ...input, sentWith, selection: { ...current, ...change } }), what);
  let sent;
  const call = (compacts, specKit = null, locked = false) =>
    evaluate(promptCall, {
      api: {
        prompt: (...args) => {
          sent = args;
        },
      },
      session: { id: 'task' },
      t: input.t,
      id: 'same-request',
      promptMode: 'queue',
      extras: { files: input.files, attachments: input.attachmentIds },
      selection: current,
      compacts,
      specKit,
      locked,
    });
  const payload = { files: ['notes.md'], attachments: ['image-id'], settings: current };
  call(false);
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), ['task', 'follow up', 'same-request', 'queue', payload]);
  call(true);
  assert.deepEqual(JSON.parse(JSON.stringify(sent)).at(-1), { ...payload, compact_first: true });
  call(false, 'plan');
  assert.deepEqual(JSON.parse(JSON.stringify(sent)).at(-1), { ...payload, spec_kit: 'plan' });
  // From a settled thread, whose settings are locked, the message opens it again.
  call(false, null, true);
  assert.deepEqual(JSON.parse(JSON.stringify(sent)).at(-1), { ...payload, reopen: true });
});

const commands = [
  { name: 'review', description: 'Review the changes', kind: 'command', input_hint: '' },
  { name: 'init', description: 'Create instructions', kind: 'command', input_hint: '' },
  {
    name: 'release-notes',
    description: 'Draft release notes from recent commits',
    kind: 'skill',
    input_hint: '<range>',
  },
];

test('/ opens only as the first character and closes at the first space', () => {
  assert.deepEqual(triggerAt('/', 1), { kind: '/', start: 0, end: 1, query: '' });
  assert.deepEqual(triggerAt('/rev', 4), { kind: '/', start: 0, end: 4, query: 'rev' });
  assert.equal(triggerAt('/review ', 8), null);
  assert.equal(triggerAt('/review fo', 10), null);
  assert.equal(triggerAt('see /rev', 8), null);
  assert.equal(triggerAt(' /rev', 5), null);
});

test('@ opens at the start or after whitespace, never inside a word', () => {
  assert.deepEqual(triggerAt('@', 1), { kind: '@', start: 0, end: 1, query: '' });
  assert.deepEqual(triggerAt('look at @doc', 12), { kind: '@', start: 8, end: 12, query: 'doc' });
  assert.deepEqual(triggerAt('a\n@x', 4), { kind: '@', start: 2, end: 4, query: 'x' });
  assert.equal(triggerAt('mail a@b.c', 10), null);
  assert.equal(triggerAt('@docs/web.md done', 17), null);
});

test('the picker follows the caret, not the end of the text', () => {
  assert.deepEqual(triggerAt('@do rest', 3), { kind: '@', start: 0, end: 3, query: 'do' });
  assert.equal(triggerAt('@do rest', 8), null);
});

test('picking replaces the token and adds one space unless one follows', () => {
  assert.deepEqual(applyPick('/rev', triggerAt('/rev', 4), '/review'), { text: '/review ', caret: 8 });
  assert.deepEqual(applyPick('@do rest', triggerAt('@do rest', 3), '@docs/web.md'), {
    text: '@docs/web.md rest',
    caret: 13,
  });
  assert.deepEqual(applyPick('see @', triggerAt('see @', 5), '@Makefile'), { text: 'see @Makefile ', caret: 14 });
});

test('only a listed command runs as one; the rest of the text is its arguments', () => {
  assert.deepEqual(parseCommand('/review', commands), { name: 'review', args: '' });
  assert.deepEqual(parseCommand('/review  the last commit ', commands), { name: 'review', args: 'the last commit' });
  assert.deepEqual(parseCommand('/release-notes v1..v2\nbe brief', commands), {
    name: 'release-notes',
    args: 'v1..v2\nbe brief',
  });
  assert.equal(parseCommand('/reviews', commands), null);
  assert.equal(parseCommand('/unknown thing', commands), null);
  assert.equal(parseCommand('run /review', commands), null);
  assert.equal(parseCommand('/', commands), null);
});

test('a /name text waits for the command list, never for a loaded or failed one', () => {
  assert.equal(commandPending('/review', null, null), true);
  assert.equal(commandPending('/review the last commit', null, null), true);
  assert.equal(commandPending(' /nope ', null, null), true);
  assert.equal(commandPending('/', null, null), false);
  assert.equal(commandPending('run /review', null, null), false);
  assert.equal(commandPending('/review', commands, null), false);
  assert.equal(commandPending('/review', [], null), false);
  assert.equal(commandPending('/review', null, 'the provider conversation is not open'), false);
});

test('filtering ranks a name prefix first, then a name or description match', () => {
  assert.deepEqual(
    filterCommands(commands, '').map((c) => c.name),
    ['review', 'init', 'release-notes'],
  );
  assert.deepEqual(
    filterCommands(commands, 're').map((c) => c.name),
    ['review', 'release-notes', 'init'],
  );
  assert.deepEqual(
    filterCommands(commands, 'rel').map((c) => c.name),
    ['release-notes'],
  );
  assert.deepEqual(
    filterCommands(commands, 'notes').map((c) => c.name),
    ['release-notes'],
  );
  assert.deepEqual(
    filterCommands(commands, 'COMMITS').map((c) => c.name),
    ['release-notes'],
  );
  assert.deepEqual(filterCommands(commands, 'zzz'), []);
});

test('Enter follows the send default while a turn runs; the modifier does the other action', () => {
  assert.deepEqual(enterActions(true, 'steer', false), { enter: 'steer', modified: 'queue' });
  assert.deepEqual(enterActions(true, 'queue', false), { enter: 'queue', modified: 'steer' });
});

test('with no turn running both send; when a steer is impossible both queue', () => {
  assert.deepEqual(enterActions(false, 'steer', false), { enter: 'send', modified: 'send' });
  assert.deepEqual(enterActions(false, 'queue', true), { enter: 'send', modified: 'send' });
  assert.deepEqual(enterActions(true, 'steer', true), { enter: 'queue', modified: 'queue' });
  assert.deepEqual(enterActions(true, 'queue', true), { enter: 'queue', modified: 'queue' });
});

test('a file chip lives as long as its @token; removing the chip removes the token', () => {
  const files = ['docs/web.md', 'internal/vterm/redraw.go'];
  assert.deepEqual(pruneFiles('read @docs/web.md and @internal/vterm/redraw.go', files), files);
  assert.deepEqual(pruneFiles('read @docs/web.md', files), ['docs/web.md']);
  assert.deepEqual(pruneFiles('read @docs/web.mdx', files), []);
  assert.deepEqual(pruneFiles('x@docs/web.md', files), []);
  assert.equal(removeToken('read @docs/web.md and more', 'docs/web.md'), 'read and more');
  assert.equal(removeToken('@docs/web.md', 'docs/web.md'), '');
  assert.equal(removeToken('a\n@docs/web.md', 'docs/web.md'), 'a\n');
  assert.equal(removeToken('@docs/web.md.bak', 'docs/web.md'), '@docs/web.md.bak');
});

test('dollar opens the skills picker and resolves only listed skills', () => {
  const commands = [
    { name: 'review', kind: 'command' },
    { name: 'explain', kind: 'skill' },
  ];
  assert.deepEqual(triggerAt('$exp', 4), { kind: '$', start: 0, end: 4, query: 'exp' });
  assert.deepEqual(parseCommand('$explain this file', commands), { name: 'explain', args: 'this file' });
  assert.equal(parseCommand('$review', commands), null);
  assert.equal(parseCommand('$unknown', commands), null);
  assert.equal(commandPending('$explain this', null, null), true);
  assert.equal(commandPending('$explain this', commands, null), false);
});

test('command aliases are searchable and resolve to the canonical command, including disabled commands', () => {
  const list = [
    { name: 'permissions', description: 'Permission mode', kind: 'command', aliases: ['yolo'] },
    {
      name: 'terminal-only',
      description: 'Unavailable here',
      kind: 'command',
      aliases: ['shell'],
      disabled_reason: 'Requires the terminal interface.',
    },
  ];
  assert.equal(filterCommands(list, 'YOLO')[0].name, 'permissions');
  assert.deepEqual(parseCommand('/yolo on', list), { name: 'permissions', args: 'on' });
  assert.deepEqual(parseCommand('/shell', list), { name: 'terminal-only', args: '' });
  assert.equal(parseCommand('$yolo', list), null);
  assert.deepEqual(parseCommand('/yolo off', [...list, { name: 'yolo', kind: 'command' }]), {
    name: 'yolo',
    args: 'off',
  });
});

test('command availability keeps disabled and between-turn operations out of prompts', () => {
  assert.equal(commandReason({ name: 'review' }, true), '/review runs between turns; wait for this turn to finish.');
  assert.equal(commandReason({ name: 'yolo', allow_during_turn: true }, true), '');
  assert.equal(
    commandReason({ name: 'remote', allow_during_turn: true, disabled_reason: 'Terminal only.' }, false),
    'Terminal only.',
  );
});

test('argument choices follow aliases and replace only the argument token', () => {
  const list = [
    { name: 'autopilot', kind: 'command', aliases: ['goal'], input_choices: [{ name: 'on', description: 'Enable' }] },
  ];
  const result = argumentTrigger('/goal o', 7, list);
  assert.equal(result.command.name, 'autopilot');
  assert.deepEqual(applyPick('/goal o', result.trigger, 'on'), { text: '/goal on ', caret: 9 });
  assert.equal(argumentTrigger('/goal', 5, list), null);
  assert.equal(argumentTrigger('plain text', 10, list), null);
});

test('Enter in an open picker picks a row, closes an empty list, and runs a command whose argument list has no match', async () => {
  const { enterInPicker } = await import('../src/lib/composer.ts');
  assert.equal(enterInPicker(3, false), 'pick');
  assert.equal(enterInPicker(1, true), 'pick');
  assert.equal(enterInPicker(0, false), 'close');
  assert.equal(enterInPicker(0, true), 'submit');
});

test('a typed command that ends in Yolo with autopilot is caught before it is sent', () => {
  const safeAutopilot = { yolo: false, autopilot: true };
  const yoloInteractive = { yolo: true, autopilot: false };
  assert.equal(entersRiskiest('allow-all', 'on', safeAutopilot), true);
  assert.equal(entersRiskiest('allow-all', '', safeAutopilot), true);
  assert.equal(entersRiskiest('permissions', 'allow-all', safeAutopilot), true);
  // The service takes `on` for /permissions too.
  assert.equal(entersRiskiest('permissions', 'on', safeAutopilot), true);
  assert.equal(entersRiskiest('permissions', 'off', safeAutopilot), false);
  assert.equal(entersRiskiest('permissions', '', safeAutopilot), false);
  assert.equal(entersRiskiest('allow-all', 'off', safeAutopilot), false);
  assert.equal(entersRiskiest('allow-all', 'show', safeAutopilot), false);
  assert.equal(entersRiskiest('autopilot', 'on', yoloInteractive), true);
  assert.equal(entersRiskiest('autopilot', 'Ship the release notes', yoloInteractive), true);
  assert.equal(entersRiskiest('autopilot', 'off', yoloInteractive), false);
  // The CLI takes any word but off as an objective, show included.
  assert.equal(entersRiskiest('goal', 'show', yoloInteractive), true);
  assert.equal(entersRiskiest('autopilot', 'on', { yolo: false, autopilot: false }), false);
  assert.equal(entersRiskiest('allow-all', 'on', { yolo: false, autopilot: false }), false);
  // Already there: nothing to switch into.
  assert.equal(entersRiskiest('autopilot', 'on', { yolo: true, autopilot: true }), false);
  // Not offered: the service refuses the autopilot command, so there is no pair to ask about. Allow all on a thread still in autopilot is one.
  assert.equal(entersRiskiest('autopilot', 'on', { ...yoloInteractive, offered: false }), false);
  assert.equal(entersRiskiest('goal', 'Ship the release notes', { ...yoloInteractive, offered: false }), false);
  assert.equal(entersRiskiest('allow-all', 'on', { ...safeAutopilot, offered: false }), true);
});

test('the plan actions that hand a plan to autopilot', () => {
  assert.deepEqual(['autopilot', 'autopilot_fleet', 'interactive', 'exit_only', undefined].map(autopilotAction), [
    true,
    true,
    false,
    false,
    false,
  ]);
});

test('effort levels read as words; the value is unchanged and none chosen is Default', () => {
  assert.deepEqual(['', 'none', 'low', 'medium', 'high', 'xhigh', 'max', 'turbo'].map(effortLabel), [
    'Default',
    'None',
    'Low',
    'Medium',
    'High',
    'Extra high',
    'Max',
    'Turbo',
  ]);
  assert.equal(effortLabel(undefined), 'Default');
});
