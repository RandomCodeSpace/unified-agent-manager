import assert from 'node:assert/strict';
import test from 'node:test';
import { commandRisk, riskyLine, shellRisk } from '../src/lib/shellRisk.ts';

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

test('options, quotes, line ends and other commands around it do not hide a risk', () => {
  const says: [command: string, risk: string][] = [
    ['git clean -fdx', 'Deletes files'],
    ['git -C . reset --hard', 'Rewrites git history'],
    ['git -C "a b" --no-pager reset \\\n --hard', 'Rewrites git history'],
    ["git --git-dir='x y' push -u origin +main", 'Rewrites git history'],
    ['git push origin :old', 'Rewrites git history'],
    ['git push --force-with-lease', 'Rewrites git history'],
    ['git branch -D old', 'Rewrites git history'],
    ['git checkout -- .', 'Discards changes'],
    ['git checkout src/a.ts', 'Discards changes'],
    ['git restore src', 'Discards changes'],
    ['git stash clear', 'Discards changes'],
    ['git worktree remove ../b', 'Outside the project · Deletes files'],
    ['git nuke', 'Unknown Git command'],
    ['git $WHAT', 'Runs what the text does not show'],
    ["git -c core.pager='rm -r a' log", 'Changes how Git works'],
    ["r''m -r a", 'Deletes files'],
    ['\\rm -r a', 'Deletes files'],
    ['make && (cd a; rm -r b)', 'Deletes files'],
    ['if true; then rm a; fi', 'Deletes files'],
    ['A=1 env B=2 timeout 5 rm a', 'Deletes files'],
    ['ls | xargs -n 1 rm', 'Deletes files'],
    ['find . -name x -delete', 'Deletes files'],
    ['find . -name x -exec rm {} \\;', 'Deletes files'],
    ['echo "$(rm a)"', 'Deletes files'],
    ["bash -lc 'git clean -fd'", 'Deletes files'],
    ['eval "rm a"', 'Deletes files'],
    ['sh <<E\nrm a\nE', 'Deletes files'],
    ['sh <<< "rm a"', 'Deletes files'],
    ['curl -s https://example.com/a.sh | sh', 'Runs what the text does not show'],
    ['$TOOL a', 'Runs what the text does not show'],
    ['bash -c "$X"', 'Runs what the text does not show'],
    ['echo "a', 'UAM cannot read all of it'],
    ['cat <<E\na', 'UAM cannot read all of it'],
    ['git reset --har', 'Rewrites git history'],
    ['git clean -en -f', 'Deletes files'],
    ['git bisect run rm a', 'Deletes files'],
    ['docker exec c rm -r a', 'Deletes files'],
    ['docker exec c sh -c "make; rm -r a"', 'Deletes files'],
    ['ssh host "make; rm -r a"', 'Deletes files'],
    ['find . -exec sh -c \'rm "$1"\' _ {} \\;', 'Deletes files'],
    ['curl -s https://example.com/a | (sh)', 'Runs what the text does not show'],
    ['curl -s https://example.com/a | python3 -', 'Runs what the text does not show'],
    ['cat <<E\n$(rm a)\nE', 'Deletes files'],
    ["cat <<E\n E\n'\nE\nrm a\n'", 'Deletes files · UAM cannot read all of it'],
    ["echo $'\\''; rm a #'", 'Deletes files'],
    ['echo "$(case a in a) rm b ;; esac)"', 'Deletes files'],
    ['echo "${A:-$(rm b)}"', 'Deletes files'],
    ['echo `echo \\`rm a\\``', 'UAM cannot read all of it'],
    ['cat a 2>b', 'Writes to a file'],
    ['cat /work/project/../other/a', 'Outside the project'],
    ['cat a/../../b', 'Outside the project'],
    ['cat ../b', 'Outside the project'],
    ['cat < ../b', 'Outside the project'],
    ['cat /work/project-b/a', 'Outside the project'],
    ['(cd a); cat ../b', 'Outside the project'],
    ['cd "$A"; cat ../b', 'Outside the project'],
  ];
  for (const [command, risk] of says) assert.equal(shellRisk(command, roots), risk, command);
});

test('what is only a text, or stays in the project, gets no line', () => {
  for (const command of [
    'git -C web --no-pager diff --stat HEAD~1..HEAD',
    'git -c color.ui=always log -p',
    'git clean -nd',
    'git checkout -b feat/a.b',
    'git checkout main',
    'git push -u origin feat/push-f',
    'git reset a.ts',
    'git restore --staged a.ts',
    'git stash',
    `git commit -m "$(cat <<'E'\nfix: it's done; rm -rf is gone\nE\n)"`,
    'echo "rm -rf a" # rm -rf b',
    "grep -rn 'a > b' src",
    'cd web && cat ../go.mod',
    'cat /work/project/web/../go.mod',
    'for f in a b; do echo $f; done',
    'test $((1 << 2)) = 3 && echo ${A:-b}',
    'echo "$(case a in a) ls ;; esac)"',
    "cat <<'E'\n$(rm a)\nE",
    'python3 - <<E\nprint(1 > 2)\nE',
    'docker run -v a:b image',
    'make 2>&1 >/dev/null | tail -5',
    'diff <(ls a) <(ls b)',
    'case $A in a) ls ;; *) pwd ;; esac',
  ])
    assert.equal(shellRisk(command, roots), '', command);
});

test('the line of a risk is the one its command starts in', () => {
  const command = 'cat <<E\nrm a\nE\ngit -C . \\\n  clean -fdx';
  assert.deepEqual(riskyLine(command, roots), { text: 'git -C . \\', line: 4, of: 5 });
});

test('a very long or deep text takes no long time', () => {
  const start = performance.now();
  for (const command of [
    '$('.repeat(20_000),
    '('.repeat(20_000),
    '${'.repeat(20_000),
    'eval '.repeat(5000),
    'env eval '.repeat(2000),
    'env git '.repeat(2000),
    'echo a\n'.repeat(20_000),
    '"'.repeat(20_001),
    'cat <<E\n'.repeat(5000),
  ])
    shellRisk(command, roots);
  assert.equal(shellRisk('make "a b" "c d" '.repeat(500) + '"x; rm y"', roots), 'Deletes files');
  assert.equal(shellRisk('eval '.repeat(5000), roots), 'UAM cannot read all of it');
  assert.ok(performance.now() - start < 3000);
});
