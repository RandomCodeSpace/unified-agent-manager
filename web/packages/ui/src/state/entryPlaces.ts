// Where an item of a Thread stands in its conversation: the entry or the step that a jump goes to.
import type { InnerEntry } from '@nodaic/chat/next';
import type { Item } from '../api';
import { endsOf } from '../lib/transcript/arrivals.ts';
import type { TurnView } from '../lib/transcript/views.ts';
import type { ConversationEntry, Entries } from './entries.ts';

type Steps = readonly InnerEntry[];

function* within(steps: Steps): Generator<InnerEntry> {
  for (const step of steps) {
    yield step;
    if ('steps' in step && step.steps) yield* within(step.steps);
  }
}
const stepOf = (steps: Steps, id: string) => {
  for (const step of within(steps)) if (step.id === `step:${id}`) return step.id;
  return undefined;
};
const stepsIn = (entry: ConversationEntry): Steps =>
  entry.kind === 'turn' ? (entry.steps ?? []) : entry.kind === 'step' ? [entry] : [];
/** The entry of an item that stands in the conversation itself. */
const ownEntry = (entries: readonly ConversationEntry[], id: string) =>
  entries.find((entry) => entry.id === id || entry.id === `asked:${id}`)?.id;

const holds = ({ turn }: TurnView, id: string) =>
  turn.entries.some(
    ({ item, interaction }) =>
      interaction?.id === id || (!!item && (item.id === id || endsOf(item).some((one: Item) => one.id === id))),
  );
/** The turn's line, or in a list of several turns the step of this one. */
const lineOf = ({ entries, source }: Entries, has: (view: TurnView) => boolean) => {
  for (const { id } of entries) {
    const of = source(id);
    const view = of?.kind === 'turn' ? of.views.find(has) : undefined;
    if (view) {
      const part = `part:${view.turn.key}`;
      return source(part) ? part : id;
    }
  }
  return undefined;
};

/** Where an item stands. `running`: it is a step of the turn that runs, whose steps are not in the conversation. */
export function placeOfItem(all: Entries, id: string): { id: string; running?: boolean } | undefined {
  const { entries, running, source } = all;
  const own = ownEntry(entries, id);
  if (own) return { id: own };
  for (const entry of entries) {
    const step = stepOf(stepsIn(entry), id);
    if (step) return { id: step };
  }
  const now = running && stepOf(running.steps(Date.now()).steps, id);
  if (now) return { id: now, running: true };
  const of = running && source(running.id);
  if (of?.kind === 'turn' && of.views.some((view) => holds(view, id))) return { id: '', running: true };
  const line = lineOf(all, (view) => holds(view, id));
  return line ? { id: line } : undefined;
}

/** Where the reply to a message starts: the first entry after it. `start`: what is before the first message. */
export function placeOfReply(all: Entries, key: string): string | undefined {
  const { entries, source } = all;
  if (key === 'start') return entries[0]?.id;
  const at = entries.findIndex((entry) => entry.id === key);
  if (at >= 0) return entries[at + 1] && entries[at + 1].kind !== 'user' ? entries[at + 1].id : key;
  // Another agent or UAM started it: what of it stands in the conversation, else its own line.
  for (const { id } of entries) {
    const of = source(id);
    const view = of?.kind === 'turn' ? of.views.find(({ turn }) => turn.key === key) : undefined;
    if (!view) continue;
    for (const { item } of view.turn.entries) {
      const own = item && ownEntry(entries, item.id);
      if (own) return own;
    }
  }
  return lineOf(all, ({ turn }) => turn.key === key);
}

/** The line, or in a list of several turns the step, of the turn that this reply ended. */
export const placeOfEnd = (all: Entries, reply: string) => lineOf(all, ({ turn }) => turn.lastReply?.id === reply);

/** The last message of the owner at or before the entry or the step with this name. */
export function messageBefore(entries: readonly ConversationEntry[], id: string): string | undefined {
  const at = entries.findIndex(
    (entry) => entry.id === id || [...within(stepsIn(entry))].some((step) => step.id === id),
  );
  return entries.slice(0, at + 1).findLast((entry) => entry.kind === 'user')?.id;
}

/** The message at the start of the view: the one that has `id`, the first name in view, or the answer above it (`below`). */
export function itemAt(entries: readonly ConversationEntry[], id: string, below: boolean): string | undefined {
  const at = entries.findIndex(
    (entry) => entry.id === id || [...within(stepsIn(entry))].some((step) => step.id === id),
  );
  // The parts of an answer have no name in the page.
  if (below && entries[at - 1]?.kind === 'answer') return entries[at - 1].id;
  return entries.slice(0, at + 1).findLast(({ kind }) => kind === 'user' || kind === 'answer')?.id;
}
