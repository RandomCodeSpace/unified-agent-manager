// UAM's notes in the conversation, as data: which notice is one, what it says, and which of them a card or a line of its own
// says already. The words of a note come from the service (child_notes.go, trails.go, memory.go, worktree_setup.go).
import type { Item, TurnWoke } from '../../api';
import { threadArrival, unquote, type ThreadArrival } from './arrivals.ts';
import type { Entry } from './interactions.ts';

/** A `uam thread:` note (child_notes.go) that is no arrival: the Thread's quoted name, its ID, then what happened. */
const THREAD_NOTE = /^uam thread: Thread "((?:[^"\\]|\\.)*)" \(([^)]+)\), which you started, ([\s\S]*)$/;

/** A `uam trail:` note (trails.go): the running Thread's quoted name and ID, the file it edited and when; the agent's instruction after it is not shown. */
const TRAIL_NOTE =
  /^uam trail: Thread "((?:[^"\\]|\\.)*)" \(([^)]+)\) edited (.+?) (\d+ min ago) and is still running\./;

/** The head of a drawing change note (the drawing editor of earlier versions): the owner made the changes, so only the agent gets their list. */
const DRAWING_NOTE = /^The user edited (.+?) since your version \((v\d+ → v\d+)\):/;

/** A drawing selection note (the drawing editor of earlier versions): the file after the head, the picked elements up to the tail. */
const SELECTION_NOTE = 'The user selected in ';
const SELECTION_TAIL = '. Their message refers to these.';

/** A `uam memory:` note (memory.go): its first sentence, then what uam pinned after a compaction. */
const MEMORY_NOTE = /^uam memory: ([^.]*\.)\s*([\s\S]*)$/;

/**
 * Where each uam note of a notice starts: at the start of a line, where no words stand that a note only quotes (a
 * Thread's reply is quoted line by line, a name has no line break).
 */
const NOTE_START =
  /^(?:uam (?:thread|subagent|trail|budget|memory|place): |The user edited [^\s()]+ since your version \(v\d+ → v\d+\):|The user selected in [^\s()]+: )/;

/** The start of a notice with a uam note UamNotes shows. */
const UAM_NOTES = /^(?:uam (?:thread|subagent|trail|memory|place): |The user edited |The user selected in )/;

/** A notice's notes, one each. The output of a setup command in a `uam place:` note is fenced: no note starts in it. */
export function noteParts(text: string): string[] {
  const parts: string[][] = [];
  let fence = '';
  for (const line of text.split('\n')) {
    if (!parts.length || (!fence && NOTE_START.test(line))) parts.push([line]);
    else parts[parts.length - 1].push(line);
    const mark = parts[parts.length - 1][0].startsWith('uam place: ') ? /^`{3,}/.exec(line)?.[0] : undefined;
    if (mark) fence = fence ? (line === fence ? '' : fence) : mark;
  }
  return parts.map((lines) => lines.join('\n').trim()).filter(Boolean);
}
/**
 * A `uam place:` note of a setup command that failed (worktree_setup.go), in the words of the owner's line about it.
 * Only the note is in Copilot's record, and only the Thread that ran the command has the line.
 */
function setupLine(part: string): string | null {
  const [, command, how, output] =
    /^uam place: this worktree's setup command `([^`\n]+)` failed \(([^()\n]+)\)\.(?:\n([\s\S]+))?$/.exec(part) ?? [];
  if (!command) return null;
  return `UAM ran \`${command}\` · ${how} · the worktree setup failed, and the agent was told${output ? `\n\n${output}` : ''}`;
}

/**
 * A note of what has its place elsewhere (`carded`): a started Thread's question or answer whose Thread has a card, or a
 * failed setup that has its line. A Thread's end is news, and has its line beside the card.
 */
export const cardedNote = (part: string, carded: ReadonlySet<string>) =>
  !threadArrival(part) && carded.has(THREAD_NOTE.exec(part)?.[2] ?? setupLine(part)?.split('\n')[0] ?? '');

/** A notice that says a worktree's setup failed, which has no line of its own here: the owner must correct it. */
export const tellsFailedSetup = (item: Item, carded: ReadonlySet<string>) =>
  noteParts(item.text ?? '').some((part) => !!setupLine(part) && !cardedNote(part, carded));

/** A notice with notes of uam. One with an agent's words (a subagent's last text, a plan, a summary) is none, however it starts. */
export const isUamNotice = (item: Item | undefined): item is Item & { kind: 'notice' } =>
  item?.kind === 'notice' &&
  !item.subagent_end &&
  !item.subagent_message &&
  !item.plan &&
  !item.completion &&
  UAM_NOTES.test(item.text ?? '');
/** The notices with notes of uam that `entries` starts with, and the entries after them. */
export function leadingNotes(entries: Entry[]): [Item[], Entry[]] {
  const end = entries.findIndex((e) => !isUamNotice(e.item));
  const at = end < 0 ? entries.length : end;
  return [entries.slice(0, at).flatMap((e) => e.item ?? []), entries.slice(at)];
}
/** A notice with nothing but notes that the cards show: no row. */
export const onCards = (item: Item | undefined, carded: ReadonlySet<string>) =>
  isUamNotice(item) && noteParts(item.text ?? '').every((part) => cardedNote(part, carded));

const cut = new WeakMap<Item, Item>();
/** The notice with only `text` left. The same object each time, so the turn it is in does not draw again with every render. */
function leave(item: Item, text: string): Item {
  let held = cut.get(item);
  if (held?.text !== text) cut.set(item, (held = { ...item, text }));
  return held;
}

/** How a Thread whose note is not loaded woke the turn, as the turn's own record has it. */
export function wokeAs({ thread, name = '', end, why }: TurnWoke): ThreadArrival {
  const did = end === 'finished' ? 'finished' : end === 'no answer' ? 'did not answer' : `was ${end}`;
  return { id: thread, name, did: why ? `${did}: ${why}` : did };
}

/**
 * The news a turn starts with, for the Threads that woke it: each one's note among `beside`, the notices next to the
 * turn's prompt with the nearest first. Copilot records those before the prompt; one after it counts too. A note
 * among `later`, the rest of the turn, came while the turn worked: its line stands there, not at the head. `left` is
 * what stays of each notice a note was taken from, null for nothing.
 */
export function wakeNews(woke: readonly TurnWoke[], beside: readonly Item[], later: readonly Entry[]) {
  const read = (item: Item | undefined) =>
    isUamNotice(item)
      ? noteParts(item.text ?? '').map((text) => ({ item, text, news: threadArrival(text), taken: false }))
      : [];
  // A subagent has no Thread, so its name tells it.
  const about = (news: ThreadArrival | null, w: TurnWoke) =>
    news?.id === w.thread && (!!w.thread || !w.name || news.name === w.name);
  const near = beside.flatMap(read);
  const lines = woke.flatMap((w) => {
    const note = near.find((n) => !n.taken && about(n.news, w));
    if (note) {
      note.taken = true;
      return note.news!;
    }
    return later.some((e) => read(e.item).some((n) => about(n.news, w))) ? [] : wokeAs(w);
  });
  const left = new Map<string, Item | null>();
  for (const { item } of near.filter((n) => n.taken)) {
    const rest = near.filter((n) => n.item === item && !n.taken).map((n) => n.text);
    left.set(item.id, rest.length ? leave(item, rest.join('\n')) : null);
  }
  return { lines, left };
}

/** Words of a note, with the Thread or the file that they name. */
export type NoteWord = string | { thread: string; name: string } | { file: string };
/** What one note says. */
export type Note =
  | { kind: 'arrival'; arrival: ThreadArrival }
  /** A setup command that failed, as the check gate's note says it. */
  | { kind: 'check'; text: string }
  | { kind: 'memory'; words: string; text: string }
  | { kind: 'words'; words: NoteWord[] }
  | { kind: 'markdown'; text: string };

/**
 * A Thread's end has its line; what else a started Thread with a card says is on the card alone (`cardedNote`). Of a drawing
 * that the owner edited only the file is named: the agent gets the list of the changes.
 */
export function noteOf(part: string): Note {
  const arrival = threadArrival(part);
  if (arrival) return { kind: 'arrival', arrival };
  const setup = setupLine(part);
  if (setup) return { kind: 'check', text: setup };
  const memory = MEMORY_NOTE.exec(part);
  if (memory) return { kind: 'memory', words: memory[1].charAt(0).toUpperCase() + memory[1].slice(1), text: memory[2] };
  const words = (...all: NoteWord[]): Note => ({ kind: 'words', words: all });
  const ended = THREAD_NOTE.exec(part);
  if (ended) return words('Thread ', { name: unquote(ended[1]), thread: ended[2] }, ` ${ended[3]}`);
  const trail = TRAIL_NOTE.exec(part);
  if (trail)
    return words(
      'Thread ',
      { name: unquote(trail[1]), thread: trail[2] },
      ' edited ',
      { file: trail[3] },
      ` ${trail[4]} and is still running.`,
    );
  const drawing = DRAWING_NOTE.exec(part);
  if (drawing) return words('You edited ', { file: drawing[1] }, ` (${drawing[2]}).`);
  if (part.startsWith(SELECTION_NOTE) && part.endsWith(SELECTION_TAIL)) {
    const colon = part.indexOf(': ');
    return words(
      `You selected ${part.slice(colon + 2, -SELECTION_TAIL.length)} in `,
      { file: part.slice(SELECTION_NOTE.length, colon) },
      '.',
    );
  }
  // It names a subagent and its task in their own words, which are no Markdown.
  if (part.startsWith('uam subagent: ')) return words(part);
  return { kind: 'markdown', text: part };
}

/** The Copilot CLI's warning after a resume found tool calls with no result (a `session.warning`, as noticeText words it). */
export const RESUME_WARNING = /^Warning: (\d+) tool call\(s\) had no recorded result at resume\./;

/** The check gate's note after a turn's sign-off (check_gate.go): "UAM ran `make test` · 2 failed · …", then the output fenced. */
export const CHECK_GATE = /^UAM ran `([^`\n]+)` · ([^\n]+)/;

/** The parts of the check gate's note: the output is the fenced block after its line. */
export function checkOf(text: string): {
  command: string;
  passed: boolean;
  result: string;
  more: string;
  output: string;
} {
  const [, command = '', rest = ''] = CHECK_GATE.exec(text) ?? [];
  const passed = rest.startsWith('passed');
  const [result = '', ...after] = passed ? ['passed', rest.slice('passed'.length).trim()] : rest.split(' · ');
  const fenced = text.includes('\n\n') ? text.slice(text.indexOf('\n\n') + 2).split('\n') : [];
  return { command, passed, result, more: after.filter(Boolean).join(' · '), output: fenced.slice(1, -1).join('\n') };
}

/** The resume warning in short; the turn's line already counts the failed calls. */
export function resumeWords(text: string): string {
  const calls = RESUME_WARNING.exec(text)?.[1] ?? '';
  return `${calls} tool ${calls === '1' ? 'call' : 'calls'} had no result at resume`;
}

/** The summary a completion receipt of older uam also wrote into its line, as a code span (completion.go's fence never occurs inside it). */
const LINE_SUMMARY = / · Summary: (`+) [\s\S]*? \1(?= · |$)/;
/** An accepted completion receipt's line names who decided: the agent said it is done, so Autopilot stopped. */
const ACCEPTED = /^Completion accepted\b/;
const ACCEPTED_WORDS = 'Autopilot stopped: the agent said it is done';
/** The line of a notice. The summary of a completion is not in it: it opens under the line. */
export function noticeLine({ completion }: Item, text: string): string {
  const kept = completion?.summary ? text.replace(LINE_SUMMARY, '') : text;
  return completion?.decision === 'accepted' ? kept.replace(ACCEPTED, ACCEPTED_WORDS) : kept;
}
