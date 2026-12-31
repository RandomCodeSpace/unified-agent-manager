// uam's notes to the agent in the conversation: about started Threads, stopped subagents, edited files and drawings, a resume, and the check gate.
import { Step } from '@nodaic/chat';
import { ListChecks, TriangleAlert } from 'lucide-react';
import { Fragment, useContext } from 'react';
import { cardedNote, checkOf, noteOf, noteParts, resumeWords, type NoteWord } from '../../lib/transcript/notes';
import { CodeBlock, FileRef, Markdown } from '../common';
import { useTaskActions } from '../taskActions';
import { Button } from '../ui/button';
import { Uam, UamMark, uamText } from '../ui/uam';
import { ThreadLine } from './arrivals';
import { detailOf, rowOf, type RowProps } from './row';
import { CardedThreads } from './shared';

/** The resume warning as one line, the CLI's whole text in its details; the turn line already counts the failed calls. */
export function ResumeWarning({ text, row }: Readonly<{ text: string; row?: RowProps }>) {
  return (
    <Step
      icon={<TriangleAlert aria-hidden="true" />}
      title={resumeWords(text)}
      detail={() => <Markdown text={text} uam />}
      {...row}
    />
  );
}

/** The check gate's note: the command, its result in its tone, and in its details the output UAM captured, failures first. */
export function CheckGateNote({ text, row }: Readonly<{ text: string; row?: RowProps }>) {
  const { command, passed, result, more, output } = checkOf(text);
  return (
    <Step
      icon={<ListChecks aria-hidden="true" />}
      state={passed ? 'done' : 'failed'}
      title={
        <>
          <Uam /> ran {command}
          {more && ` · ${more}`}
        </>
      }
      result={result}
      tone={passed ? 'success' : 'danger'}
      {...detailOf(!!output && (() => <CodeBlock title="output" code={output} />))}
      wrap
      {...row}
    />
  );
}

/**
 * uam's notes to the agent, one line each: Threads this one started and running Threads that
 * edited a file link to the Thread; a drawing the owner edited shows only its file. The agent gets
 * the drawings' change lists; the transcript does not repeat them. A Thread's end has its line
 * (ThreadLine); what else a started Thread with a card (ChildCard) says is on the card alone. A failed setup is one line, as the owner's own. Other notes show as other notices do.
 */
export function UamNotes({ text, row = {} }: Readonly<{ text: string; row?: RowProps }>) {
  const carded = useContext(CardedThreads);
  const parts = noteParts(text).filter((part) => !cardedNote(part, carded));
  return parts.map((part, i) => <UamNote key={i} part={part} row={rowOf(row, i, parts.length)} />);
}

function UamNote({ part, row }: Readonly<{ part: string; row: RowProps }>) {
  const actions = useTaskActions();
  const note = noteOf(part);
  if (note.kind === 'arrival') return <ThreadLine arrival={note.arrival} row={row} />;
  if (note.kind === 'check') return <CheckGateNote text={note.text} row={row} />;
  if (note.kind === 'memory')
    return (
      <Step
        icon={<UamMark mono />}
        title={note.words}
        detail={<p className="whitespace-pre-wrap">{note.text}</p>}
        wrap
        {...row}
      />
    );
  const draw = (word: NoteWord, all: NoteWord[]) => {
    // A note that is one text is UAM's own; the others have words of a Thread.
    if (typeof word === 'string') return all.length > 1 ? word : uamText(word);
    if ('file' in word) return <FileRef text={word.file} />;
    return (
      <Button variant="link" onClick={() => actions.select(word.thread)}>
        {word.name}
      </Button>
    );
  };
  return (
    <Step
      icon={<UamMark mono />}
      title={
        <span className="text-muted">
          {note.kind === 'markdown' ? (
            <Markdown quiet text={note.text} uam />
          ) : (
            note.words.map((word, i) => <Fragment key={i}>{draw(word, note.words)}</Fragment>)
          )}
        </span>
      }
      wrap
      {...row}
    />
  );
}
