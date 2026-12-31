/** The text uam's Copilot adapter appends to a shell request's command (permission.go `describePermission`). */
const CLI_WARNING = '\n\nWarning: ';
const SANDBOX_BYPASS = '\n\nRequests to run outside the sandbox.';

// shortcut: pattern list misses unknown destructive commands, upgrade if the CLI exposes risk
const SHELL_RISKS: ReadonlyArray<[RegExp, string]> = [
  [/(?:^|[\s;&|(])(?:sudo|doas)\s/g, 'Runs as root'],
  [/(?:^|[\s;&|(])(?:rm|rmdir|unlink|shred)\s/g, 'Deletes files'],
  [/(?:^|[\s;&|(])(?:chmod|chown|chgrp)\s/g, 'Changes file permissions'],
  [/(?:^|[\s;&|(])mv\s/g, 'Moves or replaces files'],
  [/\bgit\s+push\b[^;&|]*\s(?:--force(?:-with-lease)?|-f)\b|\bgit\s+reset\s[^;&|]*--hard\b/g, 'Rewrites git history'],
  // A redirect into a file; `2>&1` and `> /dev/null` write nothing.
  [/(?<![<>&=\d-])\d?>>?(?!&)\s*(?!\/dev\/null\b)[^\s>&]/g, 'Writes to files'],
];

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

/** A home path, or an absolute one outside the Thread's folder (`/dev/...` aside). */
function outsideProject(command: string, roots: string[]): boolean {
  if (/(?:^|[\s'"=])(?:~|\$HOME|\$\{HOME\})(?:[/\s'"]|$)/.test(command)) return true;
  for (const [, path] of command.matchAll(/(?:^|[\s'"=])(\/[^\s'";|&<>()]*)/g)) {
    if (path.startsWith('/dev/')) continue;
    if (!roots.some((root) => path === root || path.startsWith(root.endsWith('/') ? root : `${root}/`))) return true;
  }
  return false;
}

/** The line that a match is about: the one of its first letter, as a match can start with the end of the line before. */
const lineOf = (command: string, match: RegExpExecArray): number =>
  command.slice(0, match.index + match[0].search(/\S/)).split('\n').length;

/**
 * Why a shell request is risky. The CLI's own warning and sandbox escape are apart; the pattern list covers what the CLI
 * does not flag. Never a "safe" verdict: an unrecognised command just gets no reason.
 */
export function shellRisk(detail: string, roots: string[]): ShellRequest {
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
      const lines = [...new Set([...command.matchAll(pattern)].map((match) => lineOf(command, match)))];
      return lines.length ? [{ words, lines }] : [];
    }),
  };
}

/** Whether something marks it: then no answer has the blue button. */
export const isRisky = (request: ShellRequest): boolean =>
  !!request.warning || request.unsandboxed || request.outside || request.reasons.length > 0;
