import { shellCommands, type ShellCommand, type Word } from './shellText.ts';

/** The text uam's Copilot adapter appends to a shell request's command (permission.go `describePermission`). */
const CLI_WARNING = '\n\nWarning: ';
const SANDBOX_BYPASS = '\n\nRequests to run outside the sandbox.';

const ROOT = 'Runs as root';
const DELETES = 'Deletes files';
const DISCARDS = 'Discards changes';
const MODES = 'Changes file permissions';
const MOVES = 'Moves or replaces files';
const HISTORY = 'Rewrites git history';
const HIDDEN = 'Runs what the text does not show';
const UNKNOWN_GIT = 'Unknown Git command';
const GIT_SETUP = 'Changes how Git works';
const WRITES = 'Writes to a file';
const UNREAD = 'UAM cannot read all of it';
const OUTSIDE = 'Outside the project';
/** What a known program does, the most telling first. */
const DEEDS = [ROOT, DELETES, DISCARDS, MODES, MOVES, HISTORY];
const RISKS = [...DEEDS, HIDDEN, UNKNOWN_GIT, GIT_SETUP, WRITES, UNREAD, OUTSIDE];

// shortcut: a list misses unknown destructive programs, upgrade if the CLI exposes risk
const PROGRAMS = new Map([
  ['sudo', ROOT],
  ['doas', ROOT],
  ['rm', DELETES],
  ['rmdir', DELETES],
  ['unlink', DELETES],
  ['shred', DELETES],
  ['truncate', DELETES],
  ['chmod', MODES],
  ['chown', MODES],
  ['chgrp', MODES],
  ['mv', MOVES],
  ['dd', WRITES],
]);
const SHELL = /^(?:ba|z|da|a|k|mk|c|tc|fi)?sh$/;
/** Without a file or a text, these run what they get to read. */
const INTERPRETER = /^(?:python[\d.]*|node|perl|ruby|php)$/;
/** Whether these do harm depends on their words. */
const LOOKS_AT_WORDS = /^(?:git|find|eval|source|\.)$/;
/** Their words are only texts. */
const TAKES_TEXTS = /^(?:echo|printf|[ef]?grep|rg|cat|ls|cd|test|\[)$/;
/** Their words hold a command that they run. */
const RUNS_WORDS =
  /^(?:sudo|doas|su|env|command|builtin|exec|nohup|nice|ionice|setsid|time|timeout|stdbuf|xargs|parallel|watch|busybox|find|fd|ssh|trap)$/;

/** Whether one of the options is given: a letter also among others, a long name also shortened, as Git takes it. */
function given(args: Word[], ...options: string[]): boolean {
  const end = args.findIndex((a) => a.text === '--');
  return (end < 0 ? args : args.slice(0, end)).some(({ text }) => {
    if (!text.startsWith('--'))
      return /^-[a-zA-Z]/.test(text) && options.some((o) => o.length === 1 && text.includes(o));
    const name = text.slice(2).split('=', 1)[0];
    return !!name && options.some((o) => o.length > 1 && o.startsWith(name));
  });
}
const names = (args: Word[]) => args.filter((a) => !a.text.startsWith('-')).map((a) => a.text);
const always = () => true;

/** What a Git command does to work that is there, by its name. */
const GIT: Record<string, [risk: string, when: (args: Word[]) => boolean]> = {
  am: [DISCARDS, (a) => given(a, 'abort')],
  branch: [HISTORY, (a) => given(a, 'd', 'D', 'f', 'M', 'delete', 'force')],
  // More than one name, or one like that of a file: it puts the files back. Else it is a branch.
  checkout: [
    DISCARDS,
    (a) =>
      given(a, 'f', 'B', 'force', 'ours', 'theirs', 'pathspec-from-file') ||
      a.some((w) => w.text === '--') ||
      (!given(a, 'b', 'orphan') && (names(a).length > 1 || /^\.|\.\w+$|\/$|[*?:]/.test(names(a)[0] ?? ''))),
  ],
  'cherry-pick': [DISCARDS, (a) => given(a, 'abort')],
  clean: [DELETES, (a) => !given(a, 'n', 'dry-run') || given(a, 'e', 'exclude')],
  commit: [HISTORY, (a) => given(a, 'amend')],
  config: [GIT_SETUP, (a) => names(a).length > 1 && !/^(?:get|list)$/.test(names(a)[0]) && !given(a, 'get', 'get-all')],
  fetch: [HISTORY, (a) => given(a, 'f', 'force')],
  'filter-branch': [HISTORY, always],
  gc: [HISTORY, (a) => given(a, 'prune')],
  merge: [DISCARDS, (a) => given(a, 'abort')],
  mv: [MOVES, always],
  prune: [HISTORY, always],
  pull: [HISTORY, (a) => given(a, 'f', 'force')],
  push: [
    HISTORY,
    (a) =>
      given(a, 'f', 'd', 'force', 'force-with-lease', 'delete', 'mirror', 'prune') ||
      a.some((w) => /^[+:]./.test(w.text)),
  ],
  rebase: [HISTORY, always],
  reflog: [HISTORY, (a) => /^(?:expire|delete|drop)$/.test(a[0]?.text)],
  replace: [HISTORY, always],
  reset: [HISTORY, (a) => given(a, 'hard', 'merge', 'keep')],
  restore: [DISCARDS, (a) => !given(a, 'S', 'staged') || given(a, 'W', 'worktree')],
  revert: [DISCARDS, (a) => given(a, 'abort')],
  rm: [DELETES, (a) => !given(a, 'cached')],
  stash: [DISCARDS, (a) => /^(?:drop|clear)$/.test(a[0]?.text)],
  submodule: [DISCARDS, (a) => a[0]?.text === 'deinit' || given(a, 'f', 'force')],
  switch: [DISCARDS, (a) => given(a, 'f', 'C', 'force', 'force-create', 'discard-changes')],
  tag: [HISTORY, (a) => given(a, 'd', 'f', 'delete', 'force')],
  'update-ref': [HISTORY, always],
  worktree: [DELETES, (a) => /^(?:remove|prune)$/.test(a[0]?.text)],
};
/** The Git commands that leave the work that is there as it is. */
const GIT_PLAIN =
  /^(?:add|annotate|apply|archive|bisect|blame|bundle|cat-file|check-\S+|cherry|clone|count-objects|describe|diff|diff-\S+|for-each-ref|format-patch|fsck|grep|hash-object|help|init|log|ls-\S+|merge-base|merge-tree|mktree|name-rev|notes|patch-id|range-diff|remote|rev-list|rev-parse|shortlog|show|show-\S+|sparse-checkout|status|var|verify-\S+|version|whatchanged|write-tree)$/;
/** Options before the name of the Git command that take the next word. */
const GIT_TAKES = /^(?:-C|-c|--(?:git-dir|work-tree|namespace|super-prefix|config-env|attr-source))$/;
/** Settings that start no program. */
const GIT_SETTING = /^(?:color|advice|user|init|log|pull|commit)\.|^core\.(?:quotepath|autocrlf|eol|abbrev)\b/i;

/** The texts in a command that were read already, and how many characters more are read: such texts can hold each other. */
type Read = { texts: Set<string>; left: number };

function gitRisks(args: Word[], read: Read): string[] {
  const risks: string[] = [];
  let i = 0;
  for (; args[i]?.text.startsWith('-'); i++) {
    const option = args[i].text;
    if (GIT_TAKES.test(option)) i++;
    if ((option === '-c' && !GIT_SETTING.test(args[i]?.text ?? '')) || /^--(?:config-env|exec-path=)/.test(option))
      risks.push(GIT_SETUP);
  }
  const [name, ...rest] = args.slice(i);
  if (!name) return risks;
  if (name.open) return [...risks, HIDDEN];
  if (/^(?:foreach|run)$/.test(rest[0]?.text)) risks.push(...textRisks(rest.slice(1), read));
  if (!Object.hasOwn(GIT, name.text)) return GIT_PLAIN.test(name.text) ? risks : [...risks, UNKNOWN_GIT];
  const [risk, when] = GIT[name.text];
  return when(rest) ? [...risks, risk] : risks;
}

/** The risks of words that a command runs as a text of the shell. */
function textRisks(words: Word[], read: Read): string[] {
  if (read.left <= 0) return [];
  const text = words.map((w) => w.text).join(' ');
  if (read.texts.has(text)) return [];
  read.texts.add(text);
  read.left -= text.length;
  const { commands, whole } = shellCommands(text);
  return [
    ...commands.flatMap((c) => commandRisks(c, read)),
    ...(words.some((w) => w.open) ? [HIDDEN] : []),
    ...(whole ? [] : [UNREAD]),
  ];
}

const programName = ({ text }: Word) => text.slice(text.lastIndexOf('/') + 1);

/** The risks of the program that is the word `at`, without those of a command in its words. */
function programRisks(words: Word[], at: number, input: Word | undefined, read: Read): string[] {
  if (words[at].open) return [HIDDEN];
  const name = programName(words[at]);
  const risk = PROGRAMS.get(name);
  if (risk) return [risk];
  if (!LOOKS_AT_WORDS.test(name) && !SHELL.test(name) && !INTERPRETER.test(name)) return [];
  const args = words.slice(at + 1);
  if (name === 'git') return gitRisks(args, read);
  if (name === 'find') return args.some((a) => a.text === '-delete') ? [DELETES] : [];
  if (name === 'eval') return textRisks(args, read);
  if (name === 'source' || name === '.') return args[0]?.open ? [HIDDEN] : [];
  const text = SHELL.test(name) ? args.findIndex((a) => /^-\w*c/.test(a.text)) : -1;
  if (text >= 0) return textRisks(args.slice(text + 1, text + 2), read);
  if (args.some((a) => !a.text.startsWith('-') || /^--(?:version|help)$|^-[vVh]$/.test(a.text))) return [];
  if (!input) return [HIDDEN];
  return SHELL.test(name) ? textRisks([input], read) : [];
}

function commandRisks({ words, files, input }: ShellCommand, read: Read): string[] {
  const risks = files.some((f) => f.write && !/^\/dev\/(?:null|std\w+|tty)$/.test(f.word.text)) ? [WRITES] : [];
  if (!words.length) return risks;
  risks.push(...programRisks(words, 0, input, read));
  const name = programName(words[0]);
  if (TAKES_TEXTS.test(name) || name === 'git') return risks;
  // Which of the words is a command depends on the program: each one is looked at.
  const inWords = words.slice(1).flatMap((word, i) => {
    if (/\s/.test(word.text)) return textRisks([word], read);
    return /^(?:\S*\/)?[\w.-]+$/.test(word.text) && !word.open ? programRisks(words, i + 1, input, read) : [];
  });
  return [...risks, ...inWords.filter((r) => RUNS_WORDS.test(name) || DEEDS.includes(r))];
}

/** `path` as seen from the folder `from`, with no `.` or `..` in it. */
function resolved(from: string, path: string): string {
  const parts: string[] = [];
  for (const part of `${path.startsWith('/') ? '' : `${from}/`}${path}`.split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  return `/${parts.join('/')}`;
}

/** Whether a word names a home path, or one outside the Thread's folders (`/dev/…` aside). `from`: '' when it is not known. */
function outside(word: string, from: string, roots: string[]): boolean {
  if (/(?:^|[\s'"=])(?:~|\$HOME|\$\{HOME\})(?:[/\s'"]|$)/.test(word)) return true;
  for (const [, path] of word.matchAll(/(?:^|[\s'"=])([^\s'";|&<>()=]+)/g)) {
    if (path.startsWith('/dev/')) continue;
    const up = path.split('/').includes('..');
    if (!path.startsWith('/') && !up) continue;
    if (!path.startsWith('/') && !from) return true;
    const place = resolved(from, path);
    if (!roots.some((root) => `${place}/`.startsWith(root === '/' ? root : `${resolved('', root)}/`))) return true;
  }
  return false;
}

/** Each reason why a command is risky, the most telling first, with the first line that it is about. */
function risksOf(command: string, roots: string[]): { reason: string; line: number }[] {
  const { commands, whole } = shellCommands(command);
  const found = new Map<string, number>();
  const add = (reason: string, line: number) => found.set(reason, Math.min(line, found.get(reason) ?? line));
  let from = roots[0] ?? '';
  const read: Read = { texts: new Set(), left: 200_000 };
  commands.forEach((one, i) => {
    for (const risk of commandRisks(one, read)) add(risk, one.line);
    if ([...one.words, ...one.files.map((f) => f.word)].some((w) => outside(w.text, from, roots)))
      add(OUTSIDE, one.line);
    if (one.words[0]?.text !== 'cd') return;
    // Only a `cd` before all others surely counts for them: one in brackets or after || may not.
    const first = i === 0 && /^\s*cd\s[^&|()]*(?:&&|;|\n)/.test(command) && one.words[1];
    from = first && !first.open && from ? resolved(from, first.text) : '';
  });
  if (!whole || read.left <= 0) add(UNREAD, commands.at(-1)?.line ?? 1);
  return RISKS.filter((r) => found.has(r)).map((reason) => ({ reason, line: found.get(reason)! }));
}

/**
 * Why a shell request is risky, as one short line, or '' when nothing marks it. The CLI's own
 * warning and sandbox escape come first; the rest covers what the CLI does not flag.
 * Never a "safe" verdict: an unrecognised program just gets no line.
 */
export function shellRisk(detail: string, roots: string[]): string {
  const cuts = [detail.lastIndexOf(CLI_WARNING), detail.lastIndexOf(SANDBOX_BYPASS)].filter((i) => i >= 0);
  const command = cuts.length ? detail.slice(0, Math.min(...cuts)) : detail;
  return commandRisk(command, detail.includes(CLI_WARNING), detail.includes(SANDBOX_BYPASS), roots);
}

/** `shellRisk` of a command that comes apart from the CLI's marks, as in a summary's `ask`. */
export function commandRisk(command: string, warned: boolean, unsandboxed: boolean, roots: string[]): string {
  const found = risksOf(command, roots).map((r) => r.reason);
  const reasons = [
    ...(unsandboxed ? ['Runs outside the sandbox'] : []),
    ...(warned ? ['Copilot warns about it'] : []),
    ...found.filter((r) => r === OUTSIDE),
    ...found.filter((r) => r !== OUTSIDE),
  ];
  return reasons.slice(0, 3).join(' · ');
}

/** The line of a command that is most telling of its risk, with its number and how many there are; null when none is marked. */
export function riskyLine(command: string, roots: string[]): { text: string; line: number; of: number } | null {
  const [first] = risksOf(command, roots);
  if (!first) return null;
  const lines = command.split('\n');
  return { text: lines[first.line - 1].trim(), line: first.line, of: lines.length };
}
