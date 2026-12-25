import type { Item, Subagent } from '../../api.ts';
import { plural } from '../plural.ts';
import { agentIdOf } from './timeline.ts';

/** What a `uam thread:` note says arrived from another Thread, or a `uam subagent:` note of a stalled subagent. */
export interface ThreadArrival {
  /** '' when no Thread has it (one that was not created, a subagent). */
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
 * A note of uam about another Thread (child_notes.go, messages.go): its quoted name and ID, then what happened, all on
 * its first line. Its last reply is on the lines after that, each quoted ("> ").
 */
const END =
  /^uam thread: Thread "((?:[^"\\]|\\.)*)" \(([^)]+)\), which you started, (?:ended its turn: ([a-z]+)( by the owner)?|was (settled|archived))( at its spending limit)?\./;
const REPLY = ' Its last reply:';
const NO_ANSWER =
  /^uam thread: Thread "((?:[^"\\]|\\.)*)" \(([^)]+)\) (did not answer your message|answered your message) [^:\s,]+(?:, but its answer did not arrive)?: ([\s\S]*?)\. Go on without the answer/;
const NOT_CREATED = /^uam thread: the thread \S+ you started was not created: ([\s\S]*?)\.?$/;

/** A subagent uam stopped because its model did not answer (subagents.go). */
const STALLED = /^uam subagent: uam stopped your subagent "((?:[^"\\]|\\.)*)" \(/;

const ENDS: Record<string, string> = { completed: 'finished', failed: 'failed', stopped: 'was stopped' };

/** The last reply in a note of an end: its quoted lines without the marks; an earlier uam did not quote it. */
function replyIn(note: string): string | undefined {
  const at = note.indexOf(REPLY);
  if (at < 0) return undefined;
  const lines = note
    .slice(at + REPLY.length)
    .trim()
    .split('\n');
  const end = lines.findIndex((line) => !line.startsWith('>'));
  if (end === 0)
    return lines
      .join('\n')
      .split(/\suam data \(/)[0]
      .trim();
  return lines
    .slice(0, end < 0 ? undefined : end)
    .map((line) => line.replace(/^> ?/, ''))
    .join('\n')
    .trim();
}

/** The Thread's end, its missing answer, that it was not created, or a stalled subagent, as a note tells it; null for any other note. */
export function threadArrival(note: string): ThreadArrival | null {
  const end = END.exec(note);
  if (end) {
    const [head, name, id, state, owner, stage, limit] = end;
    const did = stage ? `was ${stage}` : (ENDS[state] ?? `ended: ${state}`);
    return {
      id,
      name: unquote(name),
      did: did + (owner ? ' by you' : '') + (limit ? ' at its spending limit' : ''),
      failed: state === 'failed',
      text: replyIn(note.slice(head.length)),
    };
  }
  const gone = NOT_CREATED.exec(note);
  if (gone) return { id: '', name: '', did: `was not created: ${gone[1]}`, failed: true };
  const stalled = STALLED.exec(note);
  if (stalled) return { id: '', name: unquote(stalled[1]), did: 'did not answer' };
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
 * The news of an end with that of the ends right before it, as one item; the notes of a kept cache likewise. The same
 * object each time, so the turn it is in does not draw again with every render.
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
 * "6 subagents, 1 failed": the subagents whose work ended in a turn that ended at `until` (now, without one): those
 * the turn `spawned`, and those whose end was news in it. '' for none.
 */
export function endedSubagents(
  news: readonly Item[],
  spawned: readonly Subagent[],
  agents: readonly Subagent[],
  until = new Date(8.64e15).toISOString(),
): string {
  const ended = new Map<string, boolean>();
  for (const s of spawned) {
    const run = runBefore(s, until);
    if (run?.ended_at && Date.parse(run.ended_at) <= Date.parse(until)) ended.set(s.id, run.status === 'failed');
  }
  for (const item of news) {
    const { id, failed } = item.subagent_end!;
    const run = runBefore(
      agents.find((s) => s.id === id),
      item.time,
    );
    ended.set(id, failed || run?.status === 'failed');
  }
  const failed = [...ended.values()].filter(Boolean).length;
  return ended.size ? `${plural(ended.size, 'subagent')}${failed ? `, ${failed} failed` : ''}` : '';
}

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
