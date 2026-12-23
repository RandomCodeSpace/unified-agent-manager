// uam's notes to the agent in the conversation: about started Threads, edited files and drawings, a resume, and the check gate.
import { useContext, useState } from 'react';
import { cn } from '../../lib/cn';
import { threadArrival, unquote } from '../../lib/transcript';
import { FileRef, Markdown, Summary } from '../common';
import { useTaskActions } from '../taskActions';
import { Button } from '../ui/button';
import { Uam } from '../ui/uam';
import { ThreadLine } from './arrivals';
import { CardedThreads } from './shared';

/**
 * A `uam thread:` note (create_task.go): the Thread's quoted name, its ID, then what happened; an end
 * note's last reply follows "Its last reply:". The journal hands notices back with line breaks as
 * spaces, so the reply is cut at that marker, not at a line break.
 */
const THREAD_NOTE =
  /^uam thread: Thread "((?:[^"\\]|\\.)*)" \(([^)]+)\), which you started, (.*?)(?: Its last reply:[\s\S]*| uam data \([\s\S]*|\n[\s\S]*)?$/;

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

/** Where each uam note of a notice starts, the line breaks between them gone or not. */
// One whitespace character, and a file name without spaces: patterns that cannot backtrack (Sonar S8786).
const NOTE_START =
  /\s(?=uam (?:thread|trail|budget|memory|place): |The user edited [^\s()]+ since your version \(v\d+ → v\d+\):|The user selected in [^\s()]+: )/;

/** A notice that starts with a uam note UamNotes shows. */
export const UAM_NOTES = /^(?:uam (?:thread|trail|memory|place): |The user edited |The user selected in )/;

/** A notice's notes, one each. */
export const noteParts = (text: string) =>
  text
    .split(NOTE_START)
    .map((part) => part.trim())
    .filter(Boolean);
/** A note of a started Thread's question or answer whose Thread has a card. Its end is news, and has its line beside the card. */
export const cardedNote = (part: string, carded: ReadonlySet<string>) =>
  !threadArrival(part) && carded.has(THREAD_NOTE.exec(part)?.[2] ?? '');

/** The Copilot CLI's warning after a resume found tool calls with no result (a `session.warning`, as noticeText words it). */
export const RESUME_WARNING = /^Warning: (\d+) tool call\(s\) had no recorded result at resume\./;

/** The resume warning as one folded line, the CLI's whole text on expand; the turn line already counts the failed calls. */
export function ResumeWarning({ text, className }: Readonly<{ text: string; className?: string }>) {
  const calls = RESUME_WARNING.exec(text)?.[1] ?? '';
  return (
    <div className={cn('flex min-h-8 flex-col justify-center text-caption text-muted', className)}>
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

/** The prompt the check gate sent: the note before it says so, so it has no bubble. */
export const CHECK_GATE_PROMPT = '[uam] check gate: ';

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
 * (ThreadLine); what else a started Thread with a card (ChildCard) says is on the card alone. Other notes show as other notices do.
 */
export function UamNotes({ text, at, className }: Readonly<{ text: string; at: string; className?: string }>) {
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
    <div className={cn('flex min-h-8 flex-col justify-center text-caption text-muted', className)}>
      {noteParts(text)
        .filter((part) => !cardedNote(part, carded))
        .map((part, index) => {
          const arrival = threadArrival(part);
          if (arrival) return <ThreadLine key={index} arrival={arrival} at={at} />;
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
          return <Markdown key={index} text={part} className="[&_p]:m-0" uam />;
        })}
    </div>
  );
}
