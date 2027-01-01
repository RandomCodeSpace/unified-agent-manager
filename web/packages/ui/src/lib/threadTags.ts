// A Thread that the owner names with `@` in a message (owner, 2027-01-01). The box shows `@Name`. The message carries a
// Markdown link with the Thread's ID: the agent knows which Thread is meant, and the conversation shows a link to it.

import { taskName, type SessionSummary } from '../api.ts';

/** The Threads that a text can name: the ID of each by its name. */
export type ThreadTags = ReadonlyMap<string, string>;
export const NO_TAGS: ThreadTags = new Map();

const LINK = /\[@((?:\\.|[^[\]\\\n])+)\]\(#task=([\w:-]+)\)/g;
/** What Markdown reads as more than a character. */
const MARKS = /[\\`*_[\]<>~]/g;
/** The address of a Thread in a message. */
export const THREAD_ADDRESS = /^#task=([\w:-]+)$/;

/** A message as the box shows it, and the Threads that it names. */
export function readTags(message: string): { text: string; tags: [name: string, id: string][] } {
  if (!message.includes('](#task=')) return { text: message, tags: [] };
  const tags: [string, string][] = [];
  const text = message.replace(LINK, (_, words: string, id: string) => {
    const name = words.replace(/\\(.)/g, '$1');
    tags.push([name, id]);
    return `@${name}`;
  });
  return { text, tags };
}

/** Where the text names one of the Threads: at its start or after a space or a bracket, and not as a part of a longer word. */
export function tagsIn(text: string, tags: ThreadTags): { from: number; to: number; id: string }[] {
  const found: { from: number; to: number; id: string }[] = [];
  for (let at = text.indexOf('@'); at >= 0; at = text.indexOf('@', at + 1)) {
    if (at < (found.at(-1)?.to ?? 0) || !/^[\s([{"'“]?$/.test(text.charAt(at - 1))) continue;
    let best = '';
    for (const name of tags.keys())
      if (
        name.length > best.length &&
        text.startsWith(name, at + 1) &&
        !/^[\p{L}\p{N}_/-]/u.test(text.slice(at + 1 + name.length))
      )
        best = name;
    if (best) found.push({ from: at, to: at + 1 + best.length, id: tags.get(best)! });
  }
  return found;
}

/** The text of the box as a message. */
export function writeTags(text: string, tags: ThreadTags): string {
  let message = '';
  let done = 0;
  for (const { from, to, id } of tagsIn(text, tags)) {
    message += `${text.slice(done, from)}[${text.slice(from, to).replace(MARKS, '\\$&')}](#task=${id})`;
    done = to;
  }
  return message + text.slice(done);
}

/** The name under which a Thread goes into a text that can already name another Thread with it. */
export const tagName = (name: string, id: string, text: string, tags: ThreadTags): string =>
  tagsIn(text, tags).some((tag) => tag.id !== id && text.slice(tag.from + 1, tag.to) === name)
    ? `${name} (${id.slice(0, 4)})`
    : name;

/** A Thread to name: what its row in the list says. */
export type NamedThread = Pick<SessionSummary, 'id' | 'project_id' | 'updated_at'> & { name: string; group?: string };
export interface Nameable {
  threads: readonly NamedThread[];
  /** Those whose name no other Thread has: a name that was typed, or is in a draft, is enough for them. */
  tags: ThreadTags;
}

let last: { of: readonly SessionSummary[]; key: string; out: Nameable } | undefined;
/** The active Threads. It stays the same object until what it says changes, so a composer does not draw for each token of another Thread. */
export function nameable(sessions: readonly SessionSummary[]): Nameable {
  if (last?.of === sessions) return last.out;
  const threads = sessions
    .filter((s) => (s.stage ?? 'active') === 'active' && taskName(s))
    .map((s) => ({
      id: s.id,
      name: taskName(s),
      project_id: s.project_id,
      updated_at: s.updated_at,
      group: s.thread_group?.id,
    }));
  const key = JSON.stringify(threads.map((t) => [t.id, t.name, t.project_id, t.group]));
  if (last?.key === key) {
    last.of = sessions;
    return last.out;
  }
  const count = new Map<string, number>();
  for (const { name } of threads) count.set(name, (count.get(name) ?? 0) + 1);
  const out = { threads, tags: new Map(threads.filter((t) => count.get(t.name) === 1).map((t) => [t.name, t.id])) };
  last = { of: sessions, key, out };
  return out;
}

const MAX_ROWS = 5;
/** The Threads for what was typed after `@`, without `own`: those of its group first, then of its Project, then the newest. */
export function threadsFor(
  { threads }: Nameable,
  query: string,
  own: Pick<SessionSummary, 'id' | 'project_id' | 'thread_group'>,
): NamedThread[] {
  const words = query.toLowerCase();
  const near = (t: NamedThread) =>
    t.group && t.group === own.thread_group?.id ? 0 : t.project_id === own.project_id ? 1 : 2;
  return threads
    .filter((t) => t.id !== own.id && t.name.toLowerCase().includes(words))
    .sort((a, b) => near(a) - near(b) || b.updated_at.localeCompare(a.updated_at))
    .slice(0, MAX_ROWS);
}
