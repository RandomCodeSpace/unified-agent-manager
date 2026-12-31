/** The text uam's Copilot adapter appends to a shell request's command (permission.go `describePermission`). */
const CLI_WARNING = '\n\nWarning: ';
const SANDBOX_BYPASS = '\n\nRequests to run outside the sandbox.';

// shortcut: pattern list misses unknown destructive commands, upgrade if the CLI exposes risk
const SHELL_RISKS: ReadonlyArray<[RegExp, string]> = [
  [/(?:^|[\s;&|(])(?:sudo|doas)\s/, 'Runs as root'],
  [/(?:^|[\s;&|(])(?:rm|rmdir|unlink|shred)\s/, 'Deletes files'],
  [/(?:^|[\s;&|(])(?:chmod|chown|chgrp)\s/, 'Changes file permissions'],
  [/(?:^|[\s;&|(])mv\s/, 'Moves or replaces files'],
  [/\bgit\s+push\b[^;&|]*\s(?:--force(?:-with-lease)?|-f)\b|\bgit\s+reset\s[^;&|]*--hard\b/, 'Rewrites git history'],
  // A redirect into a file; `2>&1` and `> /dev/null` write nothing.
  [/(?<![<>&=\d-])\d?>>?(?!&)\s*(?!\/dev\/null\b)[^\s>&]/, 'Writes to a file'],
];

/** A home path, or an absolute one outside the Thread's folder (`/dev/...` aside). */
function outsideProject(command: string, roots: string[]): boolean {
  if (/(?:^|[\s'"=])(?:~|\$HOME|\$\{HOME\})(?:[/\s'"]|$)/.test(command)) return true;
  for (const [, path] of command.matchAll(/(?:^|[\s'"=])(\/[^\s'";|&<>()]*)/g)) {
    if (path.startsWith('/dev/')) continue;
    if (!roots.some((root) => path === root || path.startsWith(root.endsWith('/') ? root : `${root}/`))) return true;
  }
  return false;
}

/**
 * Why a shell request is risky, as one short line, or '' when nothing marks it. The CLI's own
 * warning and sandbox escape come first; the pattern list covers what the CLI does not flag.
 * Never a "safe" verdict: an unrecognised command just gets no line.
 */
export function shellRisk(detail: string, roots: string[]): string {
  const cuts = [detail.lastIndexOf(CLI_WARNING), detail.lastIndexOf(SANDBOX_BYPASS)].filter((i) => i >= 0);
  const command = cuts.length ? detail.slice(0, Math.min(...cuts)) : detail;
  return commandRisk(command, detail.includes(CLI_WARNING), detail.includes(SANDBOX_BYPASS), roots);
}

/** `shellRisk` of a command that comes apart from the CLI's marks, as in a summary's `ask`. */
export function commandRisk(command: string, warned: boolean, unsandboxed: boolean, roots: string[]): string {
  const reasons: string[] = [];
  if (unsandboxed) reasons.push('Runs outside the sandbox');
  if (warned) reasons.push('Copilot warns about it');
  if (outsideProject(command, roots)) reasons.push('Outside the project');
  for (const [pattern, reason] of SHELL_RISKS) if (pattern.test(command)) reasons.push(reason);
  return reasons.slice(0, 3).join(' · ');
}

/** The line of a command that is most telling of its risk, with its number and how many there are; null when none is marked. */
export function riskyLine(command: string, roots: string[]): { text: string; line: number; of: number } | null {
  const lines = command.split('\n');
  const marked = [...SHELL_RISKS.map(([pattern]) => pattern), { test: (l: string) => outsideProject(l, roots) }];
  for (const mark of marked) {
    const at = lines.findIndex((l) => mark.test(l));
    if (at >= 0) return { text: lines[at].trim(), line: at + 1, of: lines.length };
  }
  return null;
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

/** The line that a match is about: the one of its first letter, as a match can start with the end of the line before. */
const lineOf = (command: string, match: RegExpExecArray): number =>
  command.slice(0, match.index + match[0].search(/\S/)).split('\n').length;

/** The parts of a shell request, and each reason of `shellRisk` with all its lines. */
export function shellRequest(detail: string, roots: string[]): ShellRequest {
  const warnsAt = detail.lastIndexOf(CLI_WARNING);
  const escapesAt = detail.lastIndexOf(SANDBOX_BYPASS);
  const cuts = [warnsAt, escapesAt].filter((i) => i >= 0);
  const command = cuts.length ? detail.slice(0, Math.min(...cuts)) : detail;
  /** An added part ends where the other one starts. */
  const added = (at: number, mark: string) =>
    at < 0 ? '' : detail.slice(at + mark.length, cuts.find((i) => i > at) ?? detail.length).trim();
  return {
    command,
    warning: added(warnsAt, CLI_WARNING),
    unsandboxed: escapesAt >= 0,
    unsandboxedWhy: added(escapesAt, SANDBOX_BYPASS),
    outside: outsideProject(command, roots),
    reasons: SHELL_RISKS.flatMap(([pattern, words]) => {
      const matches = command.matchAll(new RegExp(pattern, 'g'));
      const lines = [...new Set([...matches].map((match) => lineOf(command, match)))];
      return lines.length ? [{ words, lines }] : [];
    }),
  };
}

/** Whether something marks it: then no answer has the blue button. */
export const isRisky = (request: ShellRequest): boolean =>
  !!request.warning || request.unsandboxed || request.outside || request.reasons.length > 0;
