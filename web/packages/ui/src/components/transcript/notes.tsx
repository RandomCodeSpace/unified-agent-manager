// uam's notes to the agent in the conversation: about started Threads, stopped subagents, edited files and drawings, a resume, and the check gate.
import { useContext, useState } from 'react';
import type { Item, TurnWoke } from '../../api';
import { cn } from '../../lib/cn';
import { threadArrival, unquote, type Entry, type ThreadArrival } from '../../lib/transcript';
import { FileRef, Markdown, Summary } from '../common';
import { useTaskActions } from '../taskActions';
import { Button } from '../ui/button';
import { Uam, uamText } from '../ui/uam';
import { ThreadLine } from './arrivals';
import { CardedThreads } from './shared';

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
  item?.kind === 'notice' && !item.subagent_end && !item.plan && !item.completion && UAM_NOTES.test(item.text ?? '');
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

/** The Copilot CLI's warning after a resume found tool calls with no result (a `session.warning`, as noticeText words it). */
export const RESUME_WARNING = /^Warning: (\d+) tool call\(s\) had no recorded result at resume\./;

/** The resume warning as one folded line, the CLI's whole text on expand; the turn line already counts the failed calls. */
export function ResumeWarning({ text, className }: Readonly<{ text: string; className?: string }>) {
  const calls = RESUME_WARNING.exec(text)?.[1] ?? '';
  return (
    <div className={cn('flex min-h-6 flex-col justify-center text-caption text-muted', className)}>
      <details>
        <Summary>
          {calls} tool {calls === '1' ? 'call' : 'calls'} had no result at resume
        </Summary>
        <Markdown text={text} className="mt-1 [&_p]:m-0" uam />
      </details>
    </div>
  );
}

/** The check gate's note after a turn's sign-off (check_gate.go): "UAM ran `make test` · 2 failed · …", then the output fenced. */
export const CHECK_GATE = /^UAM ran `([^`\n]+)` · ([^\n]+)/;

/**
 * The check gate's note (mock 2B): one line on a 2px rule, `error` for a failure and `success` for a pass, the result
 * words in that tone, and Show output opening the output UAM captured, failures first.
 */
export function CheckGateNote({ text, className }: Readonly<{ text: string; className?: string }>) {
  const [open, setOpen] = useState(false);
  const [, command = '', rest = ''] = CHECK_GATE.exec(text) ?? [];
  const passed = rest.startsWith('passed');
  const [result = '', ...after] = passed ? ['passed', rest.slice('passed'.length).trim()] : rest.split(' · ');
  // The output is the fenced block after the line: its fence lines go.
  const fenced = text.includes('\n\n') ? text.slice(text.indexOf('\n\n') + 2).split('\n') : [];
  const output = fenced.slice(1, -1).join('\n');
  const dot = (
    <span aria-hidden="true" className="text-faint">
      ·
    </span>
  );
  return (
    <div className={cn('flex flex-col text-caption', className)}>
      <div
        className={cn(
          'flex min-h-6 flex-wrap items-center gap-x-1.5 border-l-2 pl-3 text-muted',
          passed ? 'border-success' : 'border-error',
        )}
      >
        <span>
          <Uam /> ran
        </span>
        <code className="font-mono text-code-sm text-body">{command}</code>
        {dot}
        <span className={cn('font-medium', passed ? 'text-success' : 'text-error')}>{result}</span>
        {after.filter(Boolean).map((part) =>
          passed ? (
            <span key={part}>{part}</span>
          ) : (
            <span key={part} className="contents">
              {dot}
              <span>{part}</span>
            </span>
          ),
        )}
        {output && (
          <Button variant="link" className="ml-1.5" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? 'Hide output' : 'Show output'}
          </Button>
        )}
      </div>
      {open && (
        <pre className="mt-1 ml-3.5 max-h-80 self-start overflow-auto rounded-md bg-sunken p-3 font-mono text-code-sm whitespace-pre-wrap [overflow-wrap:anywhere] text-body">
          {output}
        </pre>
      )}
    </div>
  );
}

/**
 * uam's notes to the agent, one line each: Threads this one started and running Threads that
 * edited a file link to the Thread; a drawing the owner edited shows only its file. The agent gets
 * the drawings' change lists; the transcript does not repeat them. A Thread's end has its line
 * (ThreadLine); what else a started Thread with a card (ChildCard) says is on the card alone. A failed setup is one line, as the owner's own. Other notes show as other notices do.
 */
export function UamNotes({ text, className }: Readonly<{ text: string; className?: string }>) {
  const actions = useTaskActions();
  const carded = useContext(CardedThreads);
  const thread = (name: string, id: string) => (
    <button
      type="button"
      className="underline decoration-hairline-strong underline-offset-2 hover:text-ink"
      onClick={() => actions.select(id)}
    >
      {unquote(name)}
    </button>
  );
  return (
    <div className={cn('flex min-h-6 flex-col justify-center text-caption text-muted', className)}>
      {noteParts(text)
        .filter((part) => !cardedNote(part, carded))
        .map((part, index) => {
          const arrival = threadArrival(part);
          if (arrival) return <ThreadLine key={index} arrival={arrival} />;
          const ended = THREAD_NOTE.exec(part);
          if (ended)
            return (
              <p key={index} className="m-0">
                Thread {thread(ended[1], ended[2])} {ended[3]}
              </p>
            );
          const trail = TRAIL_NOTE.exec(part);
          if (trail)
            return (
              <p key={index} className="m-0">
                Thread {thread(trail[1], trail[2])} edited <FileRef text={trail[3]} /> {trail[4]} and is still running.
              </p>
            );
          const drawing = DRAWING_NOTE.exec(part);
          if (drawing)
            return (
              <p key={index} className="m-0">
                You edited <FileRef text={drawing[1]} /> ({drawing[2]}).
              </p>
            );
          if (part.startsWith(SELECTION_NOTE) && part.endsWith(SELECTION_TAIL)) {
            const colon = part.indexOf(': ');
            return (
              <p key={index} className="m-0">
                You selected {part.slice(colon + 2, -SELECTION_TAIL.length)} in{' '}
                <FileRef text={part.slice(SELECTION_NOTE.length, colon)} />.
              </p>
            );
          }
          const memory = MEMORY_NOTE.exec(part);
          if (memory) {
            return (
              <details key={index}>
                <Summary>{memory[1].charAt(0).toUpperCase() + memory[1].slice(1)}</Summary>
                <p className="m-0 mt-1 break-words whitespace-pre-wrap">{memory[2]}</p>
              </details>
            );
          }
          const setup = setupLine(part);
          if (setup) return <CheckGateNote key={index} text={setup} />;
          // It names a subagent and its task in their own words, which are no Markdown.
          if (part.startsWith('uam subagent: '))
            return (
              <p key={index} className="m-0">
                {uamText(part)}
              </p>
            );
          return <Markdown key={index} text={part} className="[&_p]:m-0" uam />;
        })}
    </div>
  );
}
