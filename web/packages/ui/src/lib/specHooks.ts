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

const LINE_END = String.raw`[ \t]*(?:\n|$)`;
const BLANKS = String.raw`(?:[ \t]*\n)*`;
const VALUE = String.raw`([^\n]*?)`;
const EXT = String.raw`([a-z0-9][a-z0-9-]*)`;
const CMD = String.raw`([A-Za-z0-9][\w.-]*)`;

/** The two templates Spec Kit's step commands print, each under its own "## Extension Hooks" heading, maybe fenced. */
const BLOCK = new RegExp(
  [
    String.raw`^(\x60\x60\x60[a-z]*[ \t]*\n)?## Extension Hooks[ \t]*\n${BLANKS}`,
    '(?:',
    String.raw`\*\*Optional (Pre-)?Hook\*\*: ${EXT}[ \t]*\n`,
    String.raw`Command: \x60/${CMD}\x60[ \t]*\n`,
    String.raw`Description: ${VALUE}[ \t]*\n${BLANKS}`,
    String.raw`Prompt: ${VALUE}[ \t]*\n`,
    String.raw`To execute: \x60/${CMD}\x60`,
    '|',
    String.raw`\*\*Automatic (Pre-)?Hook\*\*: ${EXT}[ \t]*\n`,
    String.raw`Executing: \x60/${CMD}\x60[ \t]*\n`,
    String.raw`EXECUTE_COMMAND: ${CMD}`,
    String.raw`(\n${BLANKS}Wait for the result of the hook command before proceeding to the [^\n.]+\.)?`,
    ')',
    String.raw`(?:[ \t]*\n${BLANKS}(\x60\x60\x60))?`,
    String.raw`(?=${LINE_END})`,
  ].join(''),
  'gm',
);

/**
 * The reply's hook blocks, and its text without them. A block leaves only when it matches a template whole: the same
 * command on both of its lines, an opening fence closed, an automatic pre-hook with its wait line and an automatic
 * hook after the step without one. Text with no such block comes back unchanged.
 */
export function parseHookBlocks(text: string): { text: string; hooks: HookBlock[] } {
  const hooks: HookBlock[] = [];
  const kept: string[] = [];
  let from = 0;
  for (const m of text.matchAll(BLOCK)) {
    const [
      whole,
      open,
      optPre,
      optExt,
      optCmd,
      desc,
      prompt,
      optCmd2,
      autoPre,
      autoExt,
      autoCmd,
      autoCmd2,
      wait,
      close,
    ] = m;
    const optional = optExt !== undefined;
    const fenced = !!open === !!close;
    const same = optional ? optCmd === optCmd2 : autoCmd === autoCmd2;
    const waits = optional || !!autoPre === !!wait;
    if (!fenced || !same || !waits || (optional && !prompt?.trim())) continue;
    kept.push(text.slice(from, m.index));
    from = m.index + whole.length;
    hooks.push({
      optional,
      when: (optional ? optPre : autoPre) ? 'before' : 'after',
      extension: optional ? optExt : autoExt,
      command: optional ? optCmd : autoCmd,
      ...(optional && { prompt: prompt.trim(), ...(desc.trim() && { description: desc.trim() }) }),
    });
  }
  if (!hooks.length) return { text, hooks };
  kept.push(text.slice(from));
  return {
    text: kept
      .join('')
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

/** One hook as a timeline step: the block, the step it runs before or after, and the calls it made (an automatic one's). */
export interface HookStep {
  key: string;
  block: HookBlock;
  /** "Implement", '' when the turn ran no known step. */
  step: string;
  at: string;
  items: Item[];
}

/** A turn's hooks: where each stands (after the reply that printed it), and the calls nested under them. */
export interface TurnHooks {
  byItem: Map<string, HookStep[]>;
  nested: Set<string>;
  /** Changes whenever the hooks do: memoized rows compare it. */
  key: string;
}

/** Each reply's parse, kept while its text is unchanged; `item` null when nothing else is left of it. */
const parsed = new WeakMap<Item, { text: string; item: Item | null; hooks: HookBlock[] }>();

function parseItem(item: Item): { item: Item | null; hooks: HookBlock[] } {
  const text = item.text ?? '';
  let held = parsed.get(item);
  if (held?.text !== text) {
    const r = parseHookBlocks(text);
    held = {
      text,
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
export function turnHooks(entries: Entry[]): { entries: Entry[]; hooks: TurnHooks } | null {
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
    const r = parseItem(item);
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
        return { key: `hook:${item.id}:${k}`, block, step, at: item.time, items };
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
