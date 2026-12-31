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
