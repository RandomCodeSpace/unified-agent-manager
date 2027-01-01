// Keep the parts of this conversation whose inputs have not changed. A part can name a thread
// elsewhere in the sidebar. Remember just those names, so a rename redraws only the parts that use it.
import type { Item } from '../api';
import { plainText } from '../lib/undrawn.ts';
import type { Part } from '../lib/transcript/conversation.ts';
import { sameData } from '../lib/sameProps.ts';
import { sameList } from '../lib/transcript/turns.ts';
import type { NamedThread } from '../lib/transcript/news.ts';
import type { Common, ConversationEntry, Entries, EntryFacts, Running } from './entries.ts';
import type { EntrySource } from './entryNews.ts';
import { keepSame } from './keepSame.ts';
import type { TimedSteps } from './stepScale.ts';

/** The entries of one part of the conversation, and what they were made of. */
interface Made {
  told: readonly unknown[];
  /** Only the threads that this part named can change its words. */
  names?: Map<string, NamedThread | undefined>;
  entries: readonly ConversationEntry[];
  sources: Map<string, EntrySource>;
  running?: Running;
}

/** A record that no line can be made of takes only its own place in the conversation. */
function attempt(name: string, part: Part, make: () => Omit<Made, 'told'>): Omit<Made, 'told'> {
  try {
    return make();
  } catch (fault) {
    console.error(fault);
    const entry: ConversationEntry = {
      kind: 'own',
      id: name,
      what: 'undrawn',
      fault: { error: fault },
      text: () => {
        if (part.kind === 'message') return plainText([part.item]);
        if (part.kind === 'empty') return '';
        return plainText(part.block.turns.flatMap((turn) => turn.entries.map(({ item }) => item)));
      },
    };
    return { entries: [entry], sources: new Map() };
  }
}

export function entryMemory() {
  // Starting another turn can change the last turn's actions while its answer stays the same.
  const answers = new WeakMap<Item, { draw: EntryFacts['drawn']; text: string; shown: string }>();
  let made = new Map<string, Made>();
  let last: Entries = { entries: [], source: () => undefined };
  /** The steps of the running turn as they were last asked for. */
  let ran: TimedSteps = { steps: [] };

  return (common: Omit<Common, 'sessions' | 'whole'>, facts: EntryFacts) => {
    const draw = facts.drawn;
    const drawn = (text: string, item: Item) => {
      if (!draw) return text;
      const last = answers.get(item);
      if (last?.draw === draw && last.text === text) return last.shown;
      const shown = draw(text);
      answers.set(item, { draw, text, shown });
      return shown;
    };
    let names: Map<string, NamedThread> | undefined;
    const nameOf = (id: string) => {
      names ??= new Map(facts.sessions.map(({ id, name, title }) => [id, { id, name, title }]));
      return names.get(id);
    };
    const next = new Map<string, Made>();
    /** What a part made of the same facts, or `make` now. */
    const part = (one: Part, told: readonly unknown[], make: (facts: Common) => Omit<Made, 'told'>) => {
      const id = one.kind === 'message' ? one.item.id : one.kind === 'block' ? one.block.id : one.key;
      const name = `${one.kind}:${id}`;
      const held = made.get(name);
      if (
        held &&
        sameList(held.told, told) &&
        (!held.names || [...held.names].every(([id, was]) => sameData(was, nameOf(id))))
      )
        return void next.set(name, held);
      let used: Made['names'];
      const sessions = (id: string) => {
        const value = nameOf(id);
        (used ??= new Map()).set(id, value);
        return value;
      };
      const { entries, sources, running } = attempt(name, one, () =>
        make({ ...common, drawn, sessions, whole: facts.whole }),
      );
      next.set(name, {
        told,
        names: used,
        sources,
        entries: keepSame(held?.entries ?? [], entries),
        running: running && {
          id: running.id,
          steps: (now) => {
            const next = running.steps(now);
            return (ran = { ...next, steps: keepSame(ran.steps, next.steps) });
          },
        },
      });
    };
    const finish = (): Entries => {
      const same = sameList([...made.values()], [...next.values()]);
      made = next;
      if (same) return last;
      const all = [...next.values()];
      // The open sheet makes the steps of the running turn only when it needs them.
      const live = all.find((one) => one.running);
      const sources = new Map<string, EntrySource>();
      for (const one of all) for (const [id, source] of one.sources) sources.set(id, source);
      return (last = {
        entries: all.flatMap((one) => one.entries),
        running: live?.running,
        source: (id) => sources.get(id) ?? live?.sources.get(id),
      });
    };
    return { part, finish };
  };
}
