import { SETTING, shellCommands, type ShellCommand, type Word } from './shellText.ts';

/** The text uam's Copilot adapter appends to a shell request's command (permission.go `describePermission`). */
const CLI_WARNING = '\n\nWarning: ';
const SANDBOX_BYPASS = '\n\nRequests to run outside the sandbox.';
/** What the service adds to the detail of each kind of request that asks for it. */
export const leavesSandbox = (detail: string) => detail.includes(SANDBOX_BYPASS);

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
/** A word that can be a branch or a file. No line says it: most often it is a branch. */
const UNCLEAR = 'Can discard changes';
/** What cannot be taken back, or what the text alone does not tell: a person reads all of the request before an answer. */
const TO_READ = new Set([ROOT, DELETES, DISCARDS, HISTORY, HIDDEN, UNKNOWN_GIT, UNREAD, UNCLEAR]);
/** What a known program does, the most telling first. */
const DEEDS = [ROOT, DELETES, DISCARDS, MODES, MOVES, HISTORY];
const RISKS = [...DEEDS, HIDDEN, UNKNOWN_GIT, GIT_SETUP, WRITES, UNREAD, OUTSIDE, UNCLEAR];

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
const TAKES_TEXTS = /^(?:echo|printf|[ef]?grep|rg|cat|ls|cd|test|\[\[?)$/;
/** Their first word that is no option, setting or number is a command that they run. */
const RUNS_NEXT = /^(?:sudo|doas|env|command|builtin|exec|nohup|nice|ionice|setsid|time|timeout|stdbuf|xargs|busybox)$/;
/** One of their words is a command that they run, or a text with some. */
const RUNS_ANY = /^(?:su|parallel|watch|find|fd|ssh|trap)$/;
/** Their words can be settings. */
const SETS = /^(?:env|sudo|doas|export|declare|typeset|local|readonly|alias)$/;
/** With these settings, Git, the shell or the loader of programs starts another program. */
const RUNS_SETTING =
  /^(?:PATH|ENV|SHELL|SHELLOPTS|BASHOPTS|BASH_ENV|BASH_FUNC\w*|PROMPT_COMMAND|LD_\w+|DYLD_\w+|VISUAL|BROWSER|\w*(?:EDITOR|PAGER|ASKPASS|_COMMAND))$/;
const GIT_PLACE = /^(?:HOME|XDG_CONFIG_HOME)$/;
const GIT_PLAIN_SETTING =
  /^GIT_(?:TERMINAL_PROMPT|OPTIONAL_LOCKS|\w+_PATHSPECS|AUTHOR_\w+|COMMITTER_\w+|MERGE_AUTOEDIT|CONFIG_NOSYSTEM|CEILING_DIRECTORIES|ADVICE|REFLOG_ACTION)$/;
/** Values that start nothing of their own. */
const PLAIN_VALUE = /^(?:|\d+|:|true|cat|less|more|\/dev\/null)$/;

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
const paths = (args: Word[]) => args.some((a) => a.text === '--');

/** Whether the only name after `git checkout` is that of a file, which then is put back. */
function checksOut(name: string): boolean | string {
  if (/^(?:HEAD|main|master|develop|trunk|[\da-f]{7,40})$|^HEAD[~^@]/.test(name)) return false;
  return /^\.|\.\w+$|\/$|[*?:]|^[A-Z]\w*file$|^[A-Z]{4,}$/.test(name) || UNCLEAR;
}

/** What a Git command does to work that is there, by its name. `when` can name another risk. */
const GIT: Record<string, [risk: string, when: (args: Word[]) => boolean | string]> = {
  am: [DISCARDS, (a) => given(a, 'abort')],
  branch: [HISTORY, (a) => given(a, 'd', 'D', 'f', 'M', 'delete', 'force')],
  // More than one name: it puts the files back.
  checkout: [
    DISCARDS,
    (a) =>
      given(a, 'f', 'B', 'force', 'ours', 'theirs', 'pathspec-from-file') ||
      paths(a) ||
      (!given(a, 'b', 'orphan') && (names(a).length > 1 || (names(a).length === 1 && checksOut(names(a)[0])))),
  ],
  'cherry-pick': [DISCARDS, (a) => given(a, 'abort')],
  clean: [DELETES, (a) => !given(a, 'n', 'dry-run') || given(a, 'e', 'exclude')],
  commit: [HISTORY, (a) => given(a, 'amend')],
  config: [
    GIT_SETUP,
    (a) =>
      (names(a).length > 1 && !/^(?:get|list)$/.test(names(a)[0]) && !given(a, 'get', 'get-all')) ||
      given(a, 'e', 'edit', 'unset', 'unset-all', 'remove-section'),
  ],
  fetch: [HISTORY, (a) => given(a, 'f', 'force')],
  'filter-branch': [HISTORY, always],
  diff: [WRITES, (a) => given(a, 'output')],
  gc: [HISTORY, (a) => given(a, 'prune')],
  grep: [HIDDEN, (a) => given(a, 'O', 'open-files-in-pager')],
  log: [WRITES, (a) => given(a, 'output')],
  merge: [DISCARDS, (a) => given(a, 'abort')],
  mv: [MOVES, always],
  prune: [HISTORY, always],
  pull: [HISTORY, (a) => given(a, 'f', 'r', 'force', 'rebase')],
  push: [
    HISTORY,
    (a) =>
      // The letters of `-onotify` are the value of an option.
      (!given(a, 'n', 'dry-run') || given(a, 'o')) &&
      (given(a, 'f', 'd', 'force', 'force-with-lease', 'delete', 'mirror', 'prune') ||
        a.some((w) => /^[+:]./.test(w.text))),
  ],
  rebase: [HISTORY, always],
  reflog: [HISTORY, (a) => /^(?:expire|delete|drop)$/.test(a[0]?.text)],
  remote: [GIT_SETUP, (a) => names(a).length > 1 && !/^(?:add|show|get-url|update)$/.test(names(a)[0])],
  replace: [HISTORY, always],
  // To a commit that is not the newest one of the branch: the branch loses the ones after it.
  reset: [
    HISTORY,
    (a) =>
      given(a, 'hard', 'merge', 'keep') ||
      (!paths(a) &&
        (/[~^]|@\{|^(?:origin|upstream)\/|^[\da-f]{7,40}$/.test(names(a)[0] ?? '') ||
          (names(a).length === 1 && !/^HEAD$|\.\w+$/.test(names(a)[0]) && UNCLEAR))),
  ],
  restore: [DISCARDS, (a) => !given(a, 'S', 'staged') || given(a, 'W', 'worktree')],
  revert: [DISCARDS, (a) => given(a, 'abort')],
  show: [WRITES, (a) => given(a, 'output')],
  rm: [DELETES, (a) => !given(a, 'n', 'cached', 'dry-run')],
  stash: [DISCARDS, (a) => /^(?:drop|clear)$/.test(a[0]?.text)],
  submodule: [DISCARDS, (a) => a[0]?.text === 'deinit' || given(a, 'f', 'force')],
  switch: [DISCARDS, (a) => given(a, 'f', 'C', 'force', 'force-create', 'discard-changes')],
  tag: [HISTORY, (a) => given(a, 'd', 'f', 'delete', 'force')],
  'update-ref': [HISTORY, always],
  worktree: [DELETES, (a) => /^(?:remove|prune)$/.test(a[0]?.text)],
};
/** The Git commands that leave the work that is there as it is. */
const GIT_PLAIN =
  /^(?:add|annotate|apply|archive|bisect|blame|bundle|cat-file|check-\S+|cherry|clone|count-objects|describe|diff-\S+|for-each-ref|format-patch|fsck|hash-object|help|init|ls-\S+|merge-base|merge-tree|mktree|name-rev|notes|patch-id|range-diff|rev-list|rev-parse|shortlog|show-\S+|sparse-checkout|status|var|verify-\S+|version|whatchanged|write-tree)$/;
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
    const setting = option === '-c' ? (args[i]?.text ?? '') : '';
    if ((option === '-c' && !GIT_SETTING.test(setting)) || /^--(?:config-env|exec-path=)/.test(option))
      risks.push(GIT_SETUP);
    // A name of its own for a Git command, or for any other one after "!".
    const alias = /^alias\.[^=]+=(!?)(.*)$/s.exec(setting);
    if (alias) risks.push(...textRisks([{ text: alias[1] ? alias[2] : `git ${alias[2]}`, open: false }], read));
  }
  const [name, ...rest] = args.slice(i);
  if (!name) return risks;
  if (name.open) return [...risks, HIDDEN];
  if (/^(?:foreach|run)$/.test(rest[0]?.text)) risks.push(...textRisks(rest.slice(1), read));
  if (!Object.hasOwn(GIT, name.text)) return GIT_PLAIN.test(name.text) ? risks : [...risks, UNKNOWN_GIT];
  const [risk, when] = GIT[name.text];
  const found = when(rest);
  return found ? [...risks, found === true ? risk : found] : risks;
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
  if (name === 'find')
    return args.flatMap((a, i) => {
      if (a.text === '-delete') return [DELETES];
      return a.open && /^-(?:exec|ok)/.test(args[i - 1]?.text) ? [HIDDEN] : [];
    });
  if (name === 'eval') return textRisks(args, read);
  if (name === 'source' || name === '.') return args[0]?.open ? [HIDDEN] : [];
  const command = SHELL.test(name) ? args.findIndex((a) => /^-\w*c/.test(a.text)) : -1;
  const text = args.slice(command + 1).find((a) => !a.text.startsWith('-'));
  if (command >= 0) return text ? textRisks([text], read) : [];
  // A file that is only there while the command runs.
  if (text) return text.open || /^\/(?:dev|proc)\//.test(text.text) ? [HIDDEN] : [];
  if (args.some((a) => /^--(?:version|help)$|^-[vVh]$/.test(a.text))) return [];
  if (!input) return [HIDDEN];
  return SHELL.test(name) ? textRisks([input], read) : [];
}

/** Whether the word that names the command which `args` run is only known then. The value of an option can stand before it. */
function hiddenNext(args: Word[]): boolean {
  const own = (w: Word) => /^-|^[\d.]+[a-z]?$/.test(w.text) || SETTING.test(w.text);
  for (const [i, word] of args.entries()) {
    if (own(word)) continue;
    if (word.open) return true;
    if (!args[i - 1]?.text.startsWith('-')) return false;
  }
  return false;
}

/** The risks of settings for the program `name`. A setting that starts a program, and `alias`, can hold a command. */
function settingRisks(settings: Word[], name: string, read: Read): string[] {
  return settings.flatMap(({ text }) => {
    const [setting, value] = [text.slice(0, text.indexOf('=')).replace('+', ''), text.slice(text.indexOf('=') + 1)];
    let risk = '';
    if (PLAIN_VALUE.test(value)) return [];
    if (setting.startsWith('GIT_')) risk = GIT_PLAIN_SETTING.test(setting) ? '' : GIT_SETUP;
    else if (RUNS_SETTING.test(setting)) risk = HIDDEN;
    else if (name === 'git' && GIT_PLACE.test(setting)) risk = GIT_SETUP;
    if (!risk && name !== 'alias') return [];
    const inValue = textRisks([{ text: value, open: false }], read).filter((r) => DEEDS.includes(r));
    return risk ? [risk, ...inValue] : inValue;
  });
}

function commandRisks({ settings, words, files, input }: ShellCommand, read: Read): string[] {
  const risks = files.some((f) => f.write && !/^\/dev\/(?:null|std\w+|tty)$/.test(f.word.text)) ? [WRITES] : [];
  const [name, args] = [words.length ? programName(words[0]) : '', words.slice(1)];
  const set = SETS.test(name) ? args.filter((a) => SETTING.test(a.text)) : [];
  const runs = set.length && args.some((a) => programName(a) === 'git') ? 'git' : name;
  risks.push(...settingRisks([...settings, ...set], runs, read));
  if (!words.length) return risks;
  risks.push(...programRisks(words, 0, input, read));
  if (TAKES_TEXTS.test(name) || name === 'git' || (name === 'command' && given(args, 'v', 'V'))) return risks;
  if (RUNS_NEXT.test(name) ? hiddenNext(args) : RUNS_ANY.test(name) && name !== 'find' && args.some((a) => a.open))
    risks.push(HIDDEN);
  // Which of the words is a command depends on the program: each one is looked at. For a search, only what it runs.
  const from = name === 'find' ? args.findIndex((a) => /^-(?:exec|ok)/.test(a.text)) : 0;
  const inWords = args.flatMap((word, i) => {
    if (from < 0 || i < from) return [];
    if (/\s/.test(word.text)) return textRisks([word], read);
    return /^(?:\S*\/)?[\w.-]+$/.test(word.text) && !word.open ? programRisks(words, i + 1, input, read) : [];
  });
  return [...risks, ...inWords.filter((r) => RUNS_NEXT.test(name) || RUNS_ANY.test(name) || DEEDS.includes(r))];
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
  if (/(?:^|[\s'"=])(?:~[\w.-]*|\$HOME|\$\{HOME\})(?:[/\s'"]|$)/.test(word)) return true;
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

/** Each reason why a command is risky, the most telling first, and what stays unclear. */
function allRisks(command: string, roots: string[]): RiskReason[] {
  const { commands, whole } = shellCommands(command);
  const found = new Map<string, Set<number>>();
  const add = (reason: string, line: number) => found.set(reason, (found.get(reason) ?? new Set()).add(line));
  let from = roots[0] ?? '';
  const read: Read = { texts: new Set(), left: 200_000 };
  commands.forEach((one, i) => {
    for (const risk of commandRisks(one, read)) add(risk, one.line);
    if ([...one.settings, ...one.words, ...one.files.map((f) => f.word)].some((w) => outside(w.text, from, roots)))
      add(OUTSIDE, one.line);
    if (one.words[0]?.text !== 'cd') return;
    // Only a `cd` before all others surely counts for them: one in brackets or after || may not.
    const first = i === 0 && /^\s*cd\s[^&|()]*(?:&&|;|\n)/.test(command) && one.words[1];
    from = first && !first.open && from ? resolved(from, first.text) : '';
  });
  if (!whole || read.left <= 0) add(UNREAD, commands.at(-1)?.line ?? 1);
  return RISKS.flatMap((words) => {
    const lines = found.get(words);
    return lines ? [{ words, lines: [...lines].sort((a, b) => a - b) }] : [];
  });
}

const risksOf = (command: string, roots: string[]) => allRisks(command, roots).filter((r) => r.words !== UNCLEAR);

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
  const found = risksOf(command, roots).map((r) => r.words);
  const reasons = [
    ...(unsandboxed ? ['Runs outside the sandbox'] : []),
    ...(warned ? ['Copilot warns about it'] : []),
    ...found.filter((r) => r === OUTSIDE),
    ...found.filter((r) => r !== OUTSIDE),
  ];
  return reasons.slice(0, 3).join(' · ');
}

/** Whether a list may only lead to the request: it is no place for a yes to this. */
export const needsReading = (command: string, roots: string[]): boolean =>
  allRisks(command, roots).some((r) => TO_READ.has(r.words));

/** The line of a command that is most telling of its risk, with its number and how many there are; null when none is marked. */
export function riskyLine(command: string, roots: string[]): { text: string; line: number; of: number } | null {
  const [first] = risksOf(command, roots);
  if (!first) return null;
  const lines = command.split('\n');
  const [line] = first.lines;
  return { text: lines[line - 1].trim(), line, of: lines.length };
}

/** One reason, and the lines of the command that it is about. */
export interface RiskReason {
  words: string;
  /** From one, each line once. */
  lines: number[];
}

/** What a shell request is, read from its detail. */
export interface ShellRequest {
  /** The command alone, as it will run. */
  command: string;
  /** What the CLI warns about, in its words. */
  warning: string;
  /** It asks to run outside the sandbox. */
  unsandboxed: boolean;
  /** Why the agent wants that, in its words. */
  unsandboxedWhy: string;
  /** It names a path outside the Thread's folder. */
  outside: boolean;
  /** What the command does that a person must know, the most telling first. */
  reasons: RiskReason[];
}

/** The parts of a shell request, and each reason of `shellRisk` with all its lines. */
export function shellRequest(detail: string, roots: string[]): ShellRequest {
  const warnsAt = detail.lastIndexOf(CLI_WARNING);
  const escapesAt = detail.lastIndexOf(SANDBOX_BYPASS);
  const cuts = [warnsAt, escapesAt].filter((i) => i >= 0);
  const command = cuts.length ? detail.slice(0, Math.min(...cuts)) : detail;
  /** An added part ends where the other one starts. */
  const added = (at: number, mark: string) =>
    at < 0 ? '' : detail.slice(at + mark.length, cuts.find((i) => i > at) ?? detail.length).trim();
  const risks = risksOf(command, roots);
  return {
    command,
    warning: added(warnsAt, CLI_WARNING),
    unsandboxed: escapesAt >= 0,
    unsandboxedWhy: added(escapesAt, SANDBOX_BYPASS),
    outside: risks.some((r) => r.words === OUTSIDE),
    reasons: risks.filter((r) => r.words !== OUTSIDE),
  };
}

/** Whether something marks it: then no answer has the blue button. */
export const isRisky = (request: ShellRequest): boolean =>
  !!request.warning || request.unsandboxed || request.outside || request.reasons.length > 0;
