import assert from 'node:assert/strict';
import test from 'node:test';
import { isRisky, shellRisk } from '../src/lib/shellRisk.ts';

const roots = ['/work/project'];
/** The reasons as one line, with what is not about one line of the command first. */
const said = (detail: string) => {
  const { warning, unsandboxed, outside, reasons } = shellRisk(detail, roots);
  return [
    unsandboxed && 'Runs outside the sandbox',
    warning && 'Copilot warns about it',
    outside && 'Outside the project',
    ...reasons.map((r) => r.words),
  ]
    .filter(Boolean)
    .join(' · ');
};

test('a destructive command outside the project says why, most telling reasons first', () => {
  assert.equal(
    said('chmod 0644 ~/.config/zsh/aliases.zsh && rm -f ~/.zcompdump*'),
    'Outside the project · Deletes files · Changes file permissions',
  );
  assert.equal(said('sudo apt-get install jq'), 'Runs as root');
  assert.equal(said('git push --force origin main'), 'Rewrites git history');
  assert.equal(said('git reset --hard HEAD~1'), 'Rewrites git history');
  assert.equal(said('printf one > one.txt'), 'Writes to files');
  assert.equal(said('cat /etc/passwd'), 'Outside the project');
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
  assert.deepEqual(shellRisk(command, roots).reasons, [
    { words: 'Deletes files', lines: [2, 5] },
    { words: 'Writes to files', lines: [3, 6] },
  ]);
});

test('the CLI warning and sandbox escape are apart, and their text is not matched as the command', () => {
  assert.equal(said('ls\n\nWarning: rm -rf is mentioned here'), 'Copilot warns about it');
  assert.equal(said('make\n\nRequests to run outside the sandbox. sudo needed'), 'Runs outside the sandbox');
  const both = shellRisk(
    'make\n\nWarning: it is large\n\nRequests to run outside the sandbox. It needs the network',
    roots,
  );
  assert.equal(both.command, 'make');
  assert.equal(both.warning, 'it is large');
  assert.equal(both.unsandboxedWhy, 'It needs the network');
});

test('a harmless or unrecognised command gets no reason, never a safe verdict', () => {
  for (const command of [
    'go test ./...',
    'ls -la /work/project/src',
    'npm test 2>&1 | tail -5',
    'grep -r foo . > /dev/null',
    'node -e "[1].map(x => x)"',
    'git status',
    'tail -f server.log',
    'grep -f patterns.txt notes.md',
  ]) {
    assert.equal(said(command), '', command);
    assert.equal(isRisky(shellRisk(command, roots)), false, command);
  }
});
