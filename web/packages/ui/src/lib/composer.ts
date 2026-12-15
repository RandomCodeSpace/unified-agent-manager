// Pure text rules for the composer's `/` and `@` pickers. No DOM, so the unit tests run in node.

import type { Command, PlanAction, PromptMode, SendDefault } from '../api';
import { effortLabel as modelEffortLabel } from './models.ts';

/**
 * What Enter and Ctrl/Cmd+Enter submit. With no turn running both send. While a turn runs,
 * Enter does the setting's action and the modifier the other; when a steer is impossible
 * (the provider cannot steer) both queue, and the composer says why.
 */
export function enterActions(
  live: boolean,
  sendDefault: SendDefault,
  steerBlocked: boolean,
): { enter: PromptMode; modified: PromptMode } {
  if (!live) return { enter: 'send', modified: 'send' };
  if (steerBlocked) return { enter: 'queue', modified: 'queue' };
  return sendDefault === 'queue' ? { enter: 'queue', modified: 'steer' } : { enter: 'steer', modified: 'queue' };
}

/** A reasoning effort as the composer shows it ("xhigh" reads "Extra high", none chosen "Default"); the value sent stays the provider's. */
export function effortLabel(effort: string | undefined): string {
  return effort ? modelEffortLabel(effort) : 'Default';
}

/** `/` commands, `@` files, and `$` skills: a second way into the `/` list, filtered to skills (issue #186). */
export type TriggerKind = '/' | '@' | '$';

/** The token the caret is in: `[start, end)` of the text, `query` without its sigil. */
export interface Trigger {
  kind: TriggerKind;
  start: number;
  end: number;
  query: string;
}

/**
 * Which picker the caret sits in, if any. `/` and `$` open only as the first character of
 * the text, `@` at the start or after whitespace. The token runs from its sigil to the caret
 * and holds no whitespace: a space after `/review` closes the picker and starts the arguments.
 */
export function triggerAt(text: string, caret: number): Trigger | null {
  const before = text.slice(0, caret);
  let start = before.length;
  while (start > 0 && !/\s/.test(before[start - 1])) start--;
  const token = before.slice(start);
  const sigil = token.charAt(0);
  if (sigil === '/' || sigil === '$')
    return start === 0 ? { kind: sigil, start, end: caret, query: token.slice(1) } : null;
  if (sigil === '@') return { kind: '@', start, end: caret, query: token.slice(1) };
  return null;
}

/** Replaces the trigger's token with `value` and a space; an existing space is reused and the caret lands after it. */
export function applyPick(text: string, trigger: Trigger, value: string): { text: string; caret: number } {
  const after = text.slice(trigger.end);
  const head = text.slice(0, trigger.start) + value;
  if (after.startsWith(' ')) return { text: head + after, caret: head.length + 1 };
  const space = /^\s/.test(after) ? '' : ' ';
  return { text: head + space + after, caret: head.length + space.length };
}

/** `/name arguments` when `name` is a listed command; null means the text is plain. */
export function parseCommand(
  text: string,
  commands: readonly (Pick<Command, 'name'> & Partial<Pick<Command, 'kind'>> & { aliases?: string[] })[],
): { name: string; args: string } | null {
  const m = /^([/$])(\S+)(?:\s+(\S[\s\S]*)?)?$/.exec(text.trim());
  if (!m) return null;
  const offered = commands.filter((c) => m[1] !== '$' || c.kind === 'skill');
  const command = offered.find((c) => c.name === m[2]) ?? offered.find((c) => c.aliases?.includes(m[2]));
  return command ? { name: command.name, args: (m[3] ?? '').trim() } : null;
}

/**
 * The command names a new Thread's first message is checked against, since a draft has no command list yet:
 * Copilot's native commands uam runs or refuses (internal/adapter/copilot/commands.go), the aliases `yolo` and
 * `goal`, and `/btw`. `/plan` starts the Thread in Plan; the composer refuses the others. Other text, a path
 * such as `/etc/hosts` included, is a plain message.
 */
export const DRAFT_COMMANDS: readonly Pick<Command, 'name'>[] = [
  'add-dir',
  'after',
  'allow-all',
  'autopilot',
  'blame',
  'btw',
  'compact',
  'context',
  'cwd',
  'env',
  'every',
  'fleet',
  'goal',
  'init',
  'list-dirs',
  'model',
  'permissions',
  'plan',
  'remote',
  'rename',
  'research',
  'review',
  'security-review',
  'share',
  'skills',
  'usage',
  'yolo',
].map((name) => ({ name }));

/** Whether a plan action hands the plan to autopilot. */
export function autopilotAction(action: PlanAction | undefined): boolean {
  return action === 'autopilot' || action === 'autopilot_fleet';
}

/**
 * Whether a typed command would switch the Task into Yolo with autopilot, the riskiest pair,
 * from a state that is not both (docs/reference/web-commands.md): `allow-all`/`yolo` with `on` or a
 * toggle from Safe, `permissions` with `on` or `allow-all`, or `autopilot`/`goal` with anything
 * but `off`. It is then confirmed first, as the toolbar menu does. While Autopilot is
 * not `offered` the service refuses the autopilot command, so there is no pair to ask about.
 */
export function entersRiskiest(
  name: string,
  args: string,
  state: { yolo: boolean; autopilot: boolean; offered?: boolean },
): boolean {
  if (state.yolo && state.autopilot) return false;
  const arg = args.trim().toLowerCase();
  const yolo =
    name === 'allow-all' || name === 'yolo'
      ? arg === 'on' || (arg === '' && !state.yolo)
      : name === 'permissions' && (arg === 'on' || arg === 'allow-all');
  const autopilot = state.offered !== false && (name === 'autopilot' || name === 'goal') && arg !== 'off';
  return (yolo && state.autopilot) || (autopilot && state.yolo);
}

/**
 * True while `text` is shaped like `/name…` and the command list is still on its way
 * (`commands` null, no `error`): sending then would hand an unresolved command to the
 * model as plain text. A loaded list, even an empty one, or a failed fetch never waits.
 */
export function commandPending(
  text: string,
  commands: readonly Pick<Command, 'name'>[] | null,
  error: string | null,
): boolean {
  return commands === null && !error && /^[/$]\S/.test(text.trim());
}

/** Commands matching `query`: a name starting with it first, then a name or description containing it. Case-insensitive; empty query keeps all. */
export function filterCommands<T extends Pick<Command, 'name' | 'description'> & { aliases?: string[] }>(
  commands: readonly T[],
  query: string,
): T[] {
  const q = query.toLowerCase();
  const rank = (c: T) => {
    if (!q) return 0;
    const names = [c.name, ...(c.aliases ?? [])].map((name) => name.toLowerCase());
    if (names.some((name) => name.startsWith(q))) return 0;
    if (names.some((name) => name.includes(q))) return 1;
    if (c.description.toLowerCase().includes(q)) return 2;
    return -1;
  };
  return commands
    .map((c, i) => ({ c, i, r: rank(c) }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.c);
}

/** A known command stays a command even when it cannot run. */
export function commandReason(command: Command | undefined, live: boolean): string {
  if (!command) return '';
  return (
    command.disabled_reason ||
    (live && !command.allow_during_turn ? `/${command.name} runs between turns; wait for this turn to finish.` : '')
  );
}

/**
 * What Enter does while a picker is open: picks the highlighted row; with no row, closes the
 * list, so a half-typed `@path` or `/name` is not sent as text (the next Enter sends). An
 * argument list with nothing to pick stands aside: Enter runs the command as typed.
 */
export function enterInPicker(items: number, argumentList: boolean): 'pick' | 'close' | 'submit' {
  if (items > 0) return 'pick';
  return argumentList ? 'submit' : 'close';
}

/** Literal argument choices replace only the argument before the caret. */
export function argumentTrigger(
  text: string,
  caret: number,
  commands: readonly Command[],
): { trigger: Trigger; command: Command } | null {
  const before = text.slice(0, caret);
  const match = /^([/$]\S+\s+)(\S[^\n]*)?$/.exec(before);
  if (!match) return null;
  const parsed = parseCommand(match[1].trim(), commands);
  const command = commands.find((c) => c.name === parsed?.name);
  if (!command?.input_choices?.length) return null;
  return { command, trigger: { kind: '/', start: match[1].length, end: caret, query: match[2] ?? '' } };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

/** Matches `@path` as a whole token: at the start or after whitespace, then the end or whitespace. */
const tokenRe = (path: string) => new RegExp(String.raw`(^|\s)@${escapeRe(path)}(?=\s|$)`);

/** The referenced files whose `@path` token is still in the text; the chip goes when the token goes. */
export function pruneFiles(text: string, files: readonly string[]): string[] {
  return files.filter((f) => tokenRe(f).test(text));
}

/** Removes the first `@path` token and one space after it, so removing a chip also cleans the text. */
export function removeToken(text: string, path: string): string {
  return text.replace(new RegExp(String.raw`(^|\s)@${escapeRe(path)}(?=\s|$) ?`), '$1');
}
