import assert from 'node:assert/strict';
import test from 'node:test';
import { commandRisk, isRisky, riskyLine, shellRequest, shellRisk } from '../src/lib/shellRisk.ts';

const roots = ['/work/project'];

test('a destructive command outside the project says why, most telling reasons first', () => {
  assert.equal(
    shellRisk('chmod 0644 ~/.config/zsh/aliases.zsh && rm -f ~/.zcompdump*', roots),
    'Outside the project · Deletes files · Changes file permissions',
  );
  assert.equal(shellRisk('sudo apt-get install jq', roots), 'Runs as root');
  assert.equal(shellRisk('git push --force origin main', roots), 'Rewrites git history');
  assert.equal(shellRisk('git reset --hard HEAD~1', roots), 'Rewrites git history');
  assert.equal(shellRisk('printf one > one.txt', roots), 'Writes to a file');
  assert.equal(shellRisk('cat /etc/passwd', roots), 'Outside the project');
});

test('the CLI warning and sandbox escape come first, and their text is not matched as the command', () => {
  assert.equal(shellRisk('ls\n\nWarning: rm -rf is mentioned here', roots), 'Copilot warns about it');
  assert.equal(
    shellRisk('make\n\nRequests to run outside the sandbox. sudo needed', roots),
    'Runs outside the sandbox',
  );
});

test('a harmless or unrecognised command gets no line, never a safe verdict', () => {
  for (const command of [
    'go test ./...',
    'ls -la /work/project/src',
    'npm test 2>&1 | tail -5',
    'grep -r foo . > /dev/null',
    'node -e "[1].map(x => x)"',
    'git status',
    'tail -f server.log',
    'grep -f patterns.txt notes.md',
  ])
    assert.equal(shellRisk(command, roots), '', command);
});

test('a command that comes without the marks of Copilot gets them beside it', () => {
  assert.equal(commandRisk('ls', true, true, roots), 'Runs outside the sandbox · Copilot warns about it');
  assert.equal(commandRisk('echo a\n\nWarning: x', false, false, roots), '');
});

test('the most telling line of a long command is named with its number', () => {
  const command = 'cd web\nchmod +x run.sh\n  rm -f ~/.cache\necho done';
  assert.deepEqual(riskyLine(command, roots), { text: 'rm -f ~/.cache', line: 3, of: 4 });
  assert.deepEqual(riskyLine('cat /etc/hosts', roots), { text: 'cat /etc/hosts', line: 1, of: 1 });
  assert.equal(riskyLine('go test ./...', roots), null);
});

test('each reason names its lines, each line once', () => {
  const command = [
    'set -eu',
    'rm a && rm b',
    'printf x > one.txt',
    '# nothing here',
    '  rm -f c',
    'cat <<END > two.txt',
    'END',
  ].join('\n');
  assert.deepEqual(shellRequest(command, roots).reasons, [
    { words: 'Deletes files', lines: [2, 5] },
    { words: 'Writes to a file', lines: [3, 6] },
  ]);
});

test('the parts of a request are apart: the command, what Copilot warns about, and why it leaves the sandbox', () => {
  const both = shellRequest(
    'make\n\nWarning: rm is large\n\nRequests to run outside the sandbox. It needs the network',
    roots,
  );
  assert.deepEqual(both, {
    command: 'make',
    warning: 'rm is large',
    unsandboxed: true,
    unsandboxedWhy: 'It needs the network',
    outside: false,
    reasons: [],
  });
});

test('a request is risky when one line says why, and only then', () => {
  for (const detail of [
    'go test ./...',
    'chmod +x run.sh',
    'cat /etc/hosts',
    'ls\n\nWarning: it is large',
    'ls\n\nRequests to run outside the sandbox.',
  ])
    assert.equal(isRisky(shellRequest(detail, roots)), !!shellRisk(detail, roots), detail);
});
