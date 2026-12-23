import type { Item, Subagent } from '../../api.ts';
import { agentIdOf } from './timeline.ts';

/** What a `uam thread:` note says arrived from another Thread. */
export interface ThreadArrival {
  /** '' when no Thread has it (one that was not created). */
  id: string;
  name: string;
  did: string;
  failed?: boolean;
  /** Its last reply, as far as the note has it. */
  text?: string;
}

/** A Go-quoted name as written, when it is not also a JSON string. */
export function unquote(raw: string): string {
  try {
    return JSON.parse(`"${raw}"`) as string;
  } catch {
    return raw;
  }
}

/**
 * A note of uam about another Thread (create_task.go, messages.go): its quoted name and ID, then what happened. The
 * journal hands notices back with line breaks as spaces, so the reply is cut at its marker, not at a line break.
 */
const END =
  /^uam thread: Thread "((?:[^"\\]|\\.)*)" \(([^)]+)\), which you started, (?:ended its turn: ([a-z]+)( by the owner)?|was (settled|archived))( at its spending limit)?\.(?:[\s\S]*? Its last reply:\s*([\s\S]*?)(?: uam data \([\s\S]*)?|[\s\S]*)$/;
const NO_ANSWER =
  /^uam thread: Thread "((?:[^"\\]|\\.)*)" \(([^)]+)\) (did not answer your message|answered your message) [^:\s,]+(?:, but its answer did not arrive)?: ([\s\S]*?)\. Go on without the answer/;

const ENDS: Record<string, string> = { completed: 'finished', failed: 'failed', stopped: 'was stopped' };

/** uam's quotes ("> ") off a reply, whose line breaks may be spaces. */
const unquoted = (reply: string) =>
  /^>\s/.test(reply)
    ? reply
        .replace(/(?:^|\s)>(?=\s|$)/g, '\n')
        .replace(/\n /g, '\n')
        .trim()
    : reply.trim();

/** The Thread's end, or its missing answer, that a note tells; null for any other note. */
export function threadArrival(note: string): ThreadArrival | null {
  const end = END.exec(note);
  if (end) {
    const [, name, id, state, owner, stage, limit, reply] = end;
    const did = stage ? `was ${stage}` : (ENDS[state] ?? `ended: ${state}`);
    return {
      id,
      name: unquote(name),
      did: did + (owner ? ' by you' : '') + (limit ? ' at its spending limit' : ''),
      failed: state === 'failed',
      text: reply && unquoted(reply),
    };
  }
  const none = NO_ANSWER.exec(note);
  return (
    none && {
      id: none[2],
      name: unquote(none[1]),
      did: `${none[3].startsWith('did') ? 'did not answer' : 'answered, but it did not arrive'}: ${none[4]}`,
    }
  );
}

/** The first of several news of an end that came together, with all of them. */
type Together = Item & { together?: Item[] };
const joined = new WeakMap<Item, Together>();

/** All the news of an end that `item` stands for (`joinEnds`). */
export const endsOf = (item: Together): Item[] => item.together ?? [item];

/**
 * The news of an end with that of the ends right before it, as one item. The same object each time, so the turn it is in
 * does not draw again with every render.
 */
export function joinEnds(before: Item, news: Item): Item {
  const together = [...endsOf(before), news];
  const held = joined.get(news);
  if (held?.together?.length === together.length && together.every((item, i) => item === held.together![i]))
    return held;
  const made = { ...together[0], together };
  joined.set(news, made);
  return made;
}

/** The run of the subagent whose end was news at `at`: its last one before that, since it can run again. */
export const runBefore = (agent: Subagent | undefined, at: string) =>
  [...(agent?.runs ?? [])].reverse().find((r) => r.ended_at && Date.parse(r.ended_at) <= Date.parse(at)) ?? agent;

/**
 * Whether the main agent had this subagent's result before the news of its end: a `read_agent` in the same turn that
 * ended after the subagent did. Its line would only repeat what the agent waited for.
 */
export function readBefore(news: Item, turn: readonly Item[], agents: readonly Subagent[]): boolean {
  const id = news.subagent_end?.id;
  const ended = runBefore(
    agents.find((s) => s.id === id),
    news.time,
  )?.ended_at;
  return (
    !!ended &&
    turn.some(
      (item) =>
        item.tool?.name === 'read_agent' &&
        item.tool.status === 'completed' &&
        agentIdOf(item.tool) === id &&
        Date.parse(item.ended_at ?? item.time) >= Date.parse(ended),
    )
  );
}
