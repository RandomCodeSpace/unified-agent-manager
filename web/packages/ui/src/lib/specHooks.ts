// Spec Kit extension hooks in a turn (Settings → SDD, "Show extension hooks and commands"). Spec Kit's step commands
// tell the agent to print a fixed block for each hook registered on the step; a block that matches that template in
// full leaves the shown reply and becomes one step in the turn's timeline. The raw text is never changed. No DOM, so
// the unit tests run in node.

import type { Item } from '../api';
import { specCommand, specSkillWords } from './spec.ts';
import { COMMAND_TOOLS, toolLabel } from './transcript/tools.ts';
import type { Entry } from './transcript/interactions.ts';

/** One hook block of a reply: `optional` hooks are only printed (offered); the others the agent runs itself. */
export interface HookBlock {
  optional: boolean;
  when: 'before' | 'after';
  extension: string;
  /** As printed, "speckit.git.commit". */
  command: string;
  description?: string;
  prompt?: string;
}

/** Longer replies, or longer lines, are not parsed: Spec Kit's blocks are short, and the parse stays linear. */
const MAX_TEXT = 200_000;
const MAX_LINE = 1_000;

// Each line of a block is matched alone, by an anchored pattern with no overlapping quantifiers.
const CMD = String.raw`speckit\.[a-z0-9][a-z0-9-]{0,127}\.[a-z0-9][a-z0-9-]{0,63}`;
const HEADING = /^## Extension Hooks$/;
const LEAD = /^\*\*(Optional|Automatic) (Pre-)?Hook\*\*: ([a-z0-9][a-z0-9-]{0,127})$/;
const COMMAND = new RegExp(String.raw`^Command: \x60/(${CMD})\x60$`);
const DESCRIPTION = /^Description:(?: (.*))?$/;
const PROMPT = /^Prompt: (.*\S.*)$/;
const TO_EXECUTE = new RegExp(String.raw`^To execute: \x60/(${CMD})\x60$`);
const EXECUTING = new RegExp(String.raw`^Executing: \x60/(${CMD})\x60$`);
const EXECUTE_COMMAND = new RegExp(String.raw`^EXECUTE_COMMAND: (${CMD})$`);
const WAIT = /^Wait for the result of the hook command before proceeding to the [^.]+\.$/;
/**
 * A fence's opening or closing line: up to 3 spaces, then 3 or more backticks or tildes. As in CommonMark, a backtick
 * fence's info string holds no backtick: a line that starts with a code span opens no fence.
 */
const FENCE = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})(.*)$/;

/** One block from `lines[at]` (its heading) on: the hook and the index after its last line, or null. */
function blockAt(lines: string[], at: number): { hook: HookBlock; end: number } | null {
  let i = at + 1;
  const blanks = () => {
    while (i < lines.length && lines[i] === '') i++;
  };
  const next = (re: RegExp) => {
    const m = i < lines.length ? re.exec(lines[i]) : null;
    if (m) i++;
    return m;
  };
  blanks();
  const lead = next(LEAD);
  if (!lead) return null;
  const [, kind, pre, extension] = lead;
  const when = pre ? 'before' : 'after';
  if (kind === 'Optional') {
    const command = next(COMMAND);
    const description = command && next(DESCRIPTION);
    if (!description) return null;
    blanks();
    const prompt = next(PROMPT);
    const execute = prompt && next(TO_EXECUTE);
    if (!execute || execute[1] !== command[1]) return null;
    const desc = description[1]?.trim();
    return {
      hook: {
        optional: true,
        when,
        extension,
        command: command[1],
        prompt: prompt[1].trim(),
        ...(desc && { description: desc }),
      },
      end: i,
    };
  }
  const executing = next(EXECUTING);
  const execute = executing && next(EXECUTE_COMMAND);
  if (!execute || execute[1] !== executing[1]) return null;
  const end = i;
  blanks();
  const waits = i < lines.length && WAIT.test(lines[i]);
  // A pre-hook ends with its wait line; a hook after the step has none.
  if (!!pre !== waits) return null;
  return { hook: { optional: false, when, extension, command: execute[1] }, end: pre ? i + 1 : end };
}

/**
 * The reply's hook blocks, and its text without them. A block leaves only when every line of it matches Spec Kit's
 * template: the same `speckit.<extension>.<command>` on both of its command lines, an automatic pre-hook with its wait
 * line and an automatic hook after the step without one. A block stands alone or alone inside its own fence; nothing
 * inside any other fence is touched. `accept` refuses a block that is otherwise whole (a command no extension of the
 * Project registers): it stays text. Text with no such block comes back unchanged.
 */
export function parseHookBlocks(
  text: string,
  accept: (hook: HookBlock) => boolean = () => true,
): { text: string; hooks: HookBlock[] } {
  if (text.length > MAX_TEXT || !text.includes('## Extension Hooks')) return { text, hooks: [] };
  const raw = text.split('\n');
  const lines = raw.map((l) => (l.length > MAX_LINE ? '\0' : l.trimEnd()));
  const hooks: HookBlock[] = [];
  const kept: string[] = [];
  let fence = '';
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const f = FENCE.exec(line);
    if (fence) {
      // Inside a fence only its own closing line counts.
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !f[2].trim()) fence = '';
      kept.push(raw[i++]);
      continue;
    }
    if (HEADING.test(line)) {
      const b = blockAt(lines, i);
      if (b && accept(b.hook)) {
        hooks.push(b.hook);
        i = b.end;
        continue;
      }
    } else if (f && /^ {0,3}```\w*$/.test(line) && HEADING.test(lines[i + 1] ?? '')) {
      // A block alone in its own fence, as the command file shows it.
      const b = blockAt(lines, i + 1);
      let end = b?.end ?? -1;
      while (b && lines[end] === '') end++;
      if (b && accept(b.hook) && /^ {0,3}```$/.test(lines[end] ?? '')) {
        hooks.push(b.hook);
        i = end + 1;
        continue;
      }
    }
    if (f) fence = f[1];
    kept.push(raw[i++]);
  }
  if (!hooks.length) return { text, hooks };
  return {
    text: kept
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
    hooks,
  };
}

/** A hook's command or skill in words: "speckit.git.commit" and "speckit-git-commit" are "Git commit". */
export function hookLabel(command: string): string {
  const rest = command.replace(/^\/?speckit[.-]/, '');
  const words = rest.replaceAll('.', ' ').replaceAll('-', ' ').trim() || command;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The slash command that runs a hook printed as `command`: Copilot runs Spec Kit's commands as skills. */
export function hookSkillCommand(command: string): string {
  return `/${command.replaceAll('.', '-')}`;
}

/**
 * The hooks a Thread's Project registers, as "<extension>:<command>", for the turns to take out of their replies; `key`
 * changes with them. Null while the Thread does not use Spec Kit or a setting is off.
 */
export interface SpecHookCommands {
  commands: ReadonlySet<string>;
  key: string;
}

/** The registered hooks of a spec state (`SpecState.hooks`), or null when there are none. */
export function hookCommands(
  hooks: readonly { extension: string; command: string }[] | undefined,
): SpecHookCommands | null {
  if (!hooks?.length) return null;
  const list = [...new Set(hooks.map((h) => `${h.extension}:${h.command}`))].sort();
  return { commands: new Set(list), key: list.join('|') };
}

/** One hook as a timeline step: the block, the step it runs before or after, and the calls it made (an automatic one's). */
export interface HookStep {
  key: string;
  block: HookBlock;
  /** "Implement", '' when the turn ran no known step. */
  step: string;
  at: string;
  items: Item[];
  /** An automatic hook whose skill the turn loaded after its block: "ran"; one without is "not run". */
  ran: boolean;
}

/** A turn's hooks: where each stands (after the reply that printed it), and the calls nested under them. */
export interface TurnHooks {
  byItem: Map<string, HookStep[]>;
  nested: Set<string>;
  /** Changes whenever the hooks do: memoized rows compare it. */
  key: string;
}

/**
 * Each reply's parse, kept while its text and the registered commands are unchanged; `item` null when nothing else is
 * left of it.
 */
const parsed = new WeakMap<Item, { text: string; registered: string; item: Item | null; hooks: HookBlock[] }>();

function parseItem(item: Item, registered: SpecHookCommands): { item: Item | null; hooks: HookBlock[] } {
  const text = item.text ?? '';
  let held = parsed.get(item);
  if (held?.text !== text || held.registered !== registered.key) {
    const r = parseHookBlocks(text, (h) => registered.commands.has(`${h.extension}:${h.command}`));
    held = {
      text,
      registered: registered.key,
      hooks: r.hooks,
      item: !r.hooks.length ? item : r.text ? { ...item, text: r.text } : null,
    };
    parsed.set(item, held);
  }
  return held;
}

const skillOf = (item: Item) => (item.tool?.name.toLowerCase() === 'skill' ? toolLabel(item.tool).arg.trim() : '');

/** The Spec Kit step the turn runs: its message's command, else the first step skill it loaded. */
function turnStep(entries: readonly Entry[]): string {
  for (const e of entries) {
    const item = e.item;
    if (item?.kind === 'user') {
      const cmd = specCommand(item.text ?? '');
      if (cmd?.tool === 'speckit' && cmd.step) return cmd.step;
    }
    const words = item ? specSkillWords(skillOf(item)) : '';
    if (words.startsWith('Spec Kit · ')) return words.slice('Spec Kit · '.length);
  }
  return '';
}

/**
 * The turn's entries with its main agent's hook blocks taken out of the replies (a reply that was only blocks leaves),
 * and the hooks for its timeline; null when no reply holds one. An automatic hook nests the load of its skill after
 * its block and the shell commands right after that load.
 */
export function turnHooks(
  entries: Entry[],
  registered: SpecHookCommands,
): { entries: Entry[]; hooks: TurnHooks } | null {
  let found = false;
  const out: Entry[] = [];
  const byItem = new Map<string, HookStep[]>();
  const nested = new Set<string>();
  const step = turnStep(entries);
  entries.forEach((entry, i) => {
    const item = entry.item;
    if (item?.kind !== 'assistant' || item.agent_id) {
      out.push(entry);
      return;
    }
    const r = parseItem(item, registered);
    if (r.item) out.push(r.item === item ? entry : { item: r.item });
    if (!r.hooks.length) return;
    found = true;
    byItem.set(
      item.id,
      r.hooks.map((block, k) => {
        const items: Item[] = [];
        if (!block.optional) {
          const skill = hookSkillCommand(block.command).slice(1);
          const rest = entries.slice(i + 1).flatMap((e) => (e.item && !e.item.agent_id ? [e.item] : []));
          const load = rest.findIndex((x) => x.kind === 'tool' && skillOf(x) === skill && !nested.has(x.id));
          if (load >= 0) {
            items.push(rest[load]);
            for (const x of rest.slice(load + 1)) {
              if (x.kind !== 'tool' || !COMMAND_TOOLS.has(x.tool?.name.toLowerCase() ?? '')) break;
              items.push(x);
            }
          }
        }
        for (const x of items) nested.add(x.id);
        return { key: `hook:${item.id}:${k}`, block, step, at: item.time, items, ran: items.length > 0 };
      }),
    );
  });
  if (!found) return null;
  const key = [...byItem.values()]
    .flat()
    .map((h) => `${h.key}:${h.block.command}:${h.items.map((x) => `${x.id}/${x.tool?.status ?? ''}`).join(',')}`)
    .join('|');
  return { entries: out, hooks: { byItem, nested, key } };
}
