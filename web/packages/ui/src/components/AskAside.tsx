import { Code, Separator, ShowMore, type ReaderProps } from '@nodaic/ui';
import { Hourglass, MessageCircleQuestion } from 'lucide-react';
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { useApi } from '../ApiContext';
import { describeError, type ApiClient, type Aside, type Command, type SessionDetail } from '../api';
import { asideQuestion, asideTurn } from '../lib/aside';
import { Markdown, clockTime, dateTime } from './common';
import { Button } from './ui/button';
import { PanelSection } from './ui/panel';
import { AnchoredReader } from './ui/reader';
import { uamText } from './ui/uam';
import {
  NONE,
  merged,
  readAsides,
  readOf,
  subscribe,
  waits,
  write,
  type LocalAside,
  type TaskAsides,
} from '../lib/asides';

/** `/btw <question>`: a question to the open conversation, answered by its current model, kept with the Task and never sent to the agent. A bare `/btw` shows the Task's asides. */
export const ASIDE_COMMAND = 'btw';
const CLOSED_REASON = "Ask aside needs the thread's conversation open. Send a prompt to open it first.";
const ASIDE: Command = {
  name: ASIDE_COMMAND,
  description: 'Ask aside, kept out of the thread',
  kind: 'command',
  input_hint: 'question',
  allow_during_turn: true,
};
const listed = new WeakMap<readonly Command[], { open: Command[]; closed: Command[] }>();

/**
 * The Task's command list with `/btw` first, in place of any command of that name; disabled with the
 * reason while the conversation is closed. One array per list and state, so the composer's memos hold.
 */
export function withAside(commands: readonly Command[], open: boolean): Command[] {
  let both = listed.get(commands);
  if (!both) {
    const rest = commands.filter((c) => c.name !== ASIDE_COMMAND);
    both = { open: [ASIDE, ...rest], closed: [{ ...ASIDE, disabled_reason: CLOSED_REASON }, ...rest] };
    listed.set(commands, both);
  }
  return open ? both.open : both.closed;
}

/** Task `task`'s asides (none for ''). The view that `load`s them (the Task's composer) reads the kept ones from the service the first time. */
export function useTaskAsides(task: string, load = false): TaskAsides {
  const api = useApi();
  const t = useSyncExternalStore(subscribe, () => (task ? readOf(api, task) : NONE));
  useEffect(() => {
    if (load && task) readAsides(api, task);
  }, [api, task, load, t]);
  return t;
}

/**
 * This Task's asides and the one question that may wait at a time. A new question carries the latest
 * kept asides as context (lib/aside); its answer is kept with the Task, and only an answer whose record
 * could not be kept stays on this page alone. A change of Task, conversation, selection, stage or open
 * state, a change of the owning API and unmounting abort the wait and drop the question.
 */
export function useAsides(session: SessionDetail, live: boolean) {
  const api = useApi();
  const t = useTaskAsides(session.id, true);
  const waiting = useRef<{ controller: AbortController; owner: ApiClient; task: string } | null>(null);
  const pending = waits(t.local);
  const scope = [
    session.id,
    session.provider,
    session.conversation_id,
    session.model,
    session.effort,
    session.context_size,
    session.stage,
    session.open,
  ].join('\u0000');

  const cancel = () => {
    const w = waiting.current;
    if (!w) return;
    waiting.current = null;
    w.controller.abort();
    write(w.owner, w.task, (x) => ({ ...x, local: null }));
  };
  // `cancel` reads only the ref: the wait ends with its scope or owner.
  useEffect(() => cancel, [api, scope]);

  const ask = (question: string) => {
    const text = question.trim();
    if (!text || pending) return;
    const owner = api,
      task = session.id;
    const prior = t.kept.map((a) => ({ question: a.question, answer: a.answer }));
    const local: LocalAside = {
      question: text,
      asked_at: new Date().toISOString(),
      turn: asideTurn(session.items),
      working: live,
    };
    const controller = new AbortController();
    waiting.current = { controller, owner, task };
    write(owner, task, (x) => ({ ...x, local }));
    const settle = (next: LocalAside | null, kept?: Aside) => {
      if (controller.signal.aborted) return;
      waiting.current = null;
      write(owner, task, (x) => ({ ...x, kept: kept ? merged(x.kept, [kept]) : x.kept, local: next }));
    };
    owner.askAside(task, asideQuestion(prior, text), text, controller.signal).then(
      (answer) => settle(answer.aside ? null : { ...local, answer }, answer.aside),
      // Copy bounded code units so a substring cannot retain a large remote error.
      (err: unknown) => settle({ ...local, error: describeError(err).slice(0, 512).split('').join('') }),
    );
  };
  return { kept: t.kept, local: t.local, read: t.read, pending, ask };
}

/** One aside as a reader lists it, kept or this page's own. */
interface Row {
  key: string;
  question: string;
  asked_at: string;
  working: boolean;
  answer?: string;
  truncated?: boolean;
  error?: string;
}

const rowOf = (a: Aside): Row => ({
  key: a.id,
  question: a.question,
  asked_at: a.asked_at,
  working: !!a.working,
  answer: a.answer,
  truncated: a.truncated,
});
const localRow = (a: LocalAside): Row => ({
  key: 'local',
  question: a.question,
  asked_at: a.asked_at,
  working: a.working,
  answer: a.answer?.text,
  truncated: a.answer?.truncated,
  error: a.error,
});

/** `code` spans in a question, the rest as typed. */
function Question({ text }: Readonly<{ text: string }>) {
  return (
    <>
      {text
        .split('`')
        .map((part, n) => (n % 2 ? <Code key={n}>{part}</Code> : <Fragment key={n}>{uamText(part)}</Fragment>))}
    </>
  );
}

function Entry({ row }: Readonly<{ row: Row }>) {
  return (
    <article aria-label="Aside">
      <PanelSection
        label={clockTime(row.asked_at)}
        meta={
          <span title={dateTime(row.asked_at)}>{row.working ? 'while the agent worked' : 'after the turn ended'}</span>
        }
      >
        <ShowMore label="Show the whole question" lessLabel="Show less" height={44}>
          <p className="break-words whitespace-pre-line text-ui font-medium text-ink">
            <Question text={row.question} />
          </p>
        </ShowMore>
        {row.error !== undefined ? (
          <p role="status" className="text-caption text-error">
            {row.error}
          </p>
        ) : row.answer !== undefined ? (
          <>
            <Markdown text={row.answer} />
            {row.truncated && (
              <p className="text-caption text-muted">The answer was longer; only its start is shown.</p>
            )}
          </>
        ) : (
          <p className="text-caption text-muted">Waiting for the answer…</p>
        )}
      </PanelSection>
    </article>
  );
}

/** A reader of asides: whether it is open, and what it stands beside. */
export interface AsideReaderAt {
  open: boolean;
  anchor: ReaderProps['anchor'];
  /** Not the message field: only the chip of a turn stands above the dim. */
  showAnchor?: boolean;
}

/** The asides, oldest first, in a reader beside what opened it. `newest` scrolls to the last one, where a new question lands. */
export function AsideReader({
  at,
  title,
  facts,
  rows,
  empty,
  newest = false,
  onClose,
  onClosed,
  finalFocus,
}: Readonly<{
  at: AsideReaderAt;
  title: string;
  facts?: ReactNode;
  rows: readonly Row[];
  empty?: ReactNode;
  newest?: boolean;
  onClose: () => void;
  onClosed: () => void;
  finalFocus?: ReaderProps['finalFocus'];
}>) {
  const id = useId();
  const end = useRef<HTMLDivElement>(null);
  const last = rows.at(-1);
  const settled = !!last && (last.answer !== undefined || last.error !== undefined);
  // Opening, a new question and its answer land at the bottom, where the newest aside is.
  useLayoutEffect(() => {
    if (newest) end.current?.scrollIntoView({ block: 'end' });
  }, [newest, at.open, rows.length, settled]);
  // The panel takes its height once it is placed.
  const endRef = useCallback(
    (el: HTMLDivElement | null) => {
      end.current = el;
      if (!el || !newest) return;
      const frame = requestAnimationFrame(() => el.scrollIntoView({ block: 'end' }));
      return () => {
        cancelAnimationFrame(frame);
        end.current = null;
      };
    },
    [newest],
  );
  return (
    <AnchoredReader
      id={id}
      {...at}
      title={title}
      description={
        <>
          {facts && <>{facts} </>}
          Never sent to the agent.
        </>
      }
      hints={[
        { keys: 'Esc', label: 'close' },
        { keys: '/btw', label: 'ask another' },
      ]}
      finalFocus={finalFocus}
      onClose={onClose}
      onClosed={onClosed}
    >
      {rows.length
        ? rows.map((row, n) => (
            <Fragment key={row.key}>
              {n > 0 && <Separator />}
              <Entry row={row} />
            </Fragment>
          ))
        : empty}
      <div ref={endRef} />
    </AnchoredReader>
  );
}

const count = (n: number) => (n === 1 ? '1 aside' : `${n} asides`);
const NOT_READ = 'Earlier asides could not be read; they show after the page reconnects.';

/** Bare `/btw` and a new question: every aside of the Task, oldest first. */
export function TaskAsideReader({
  asides,
  at,
  onClose,
  onClosed,
  finalFocus,
}: Readonly<{
  asides: ReturnType<typeof useAsides>;
  at: AsideReaderAt;
  onClose: () => void;
  onClosed: () => void;
  finalFocus: ReaderProps['finalFocus'];
}>) {
  const rows = [...asides.kept.map(rowOf), ...(asides.local ? [localRow(asides.local)] : [])];
  const facts = `${count(rows.length)}, oldest first. ${asides.read === 'failed' ? NOT_READ : 'Answered from this conversation with its current model, without tools.'}`;
  const empty = (
    <p className="py-2 text-ui text-muted">
      {asides.read === 'no' ? 'Reading the asides…' : 'No asides yet. Type /btw and a question to ask one.'}
    </p>
  );
  return (
    <AsideReader
      at={at}
      title="Asides in this thread"
      facts={facts}
      rows={rows}
      empty={empty}
      newest
      onClose={onClose}
      onClosed={onClosed}
      finalFocus={finalFocus}
    />
  );
}

const NO_COUNTS: ReadonlyMap<string, number> = new Map<string, number>();
/** How many side questions each turn has, with the one that waits. */
export function useAsideCounts(task: string): ReadonlyMap<string, number> {
  const { kept, local } = useTaskAsides(task);
  const waiting = waits(local) ? local!.turn : undefined;
  return useMemo(() => {
    const counts = new Map<string, number>();
    for (const turn of [...kept.map((aside) => aside.turn), waiting])
      if (turn) counts.set(turn, (counts.get(turn) ?? 0) + 1);
    return counts.size ? counts : NO_COUNTS;
  }, [kept, waiting]);
}

/** The side questions of a turn: those asked while it ran or after it ended. */
function useTurnAsides(task: string, turn: string) {
  const { kept, local } = useTaskAsides(task);
  const waiting = waits(local) && local!.turn === turn;
  const rows = kept.filter((a) => a.turn === turn).map(rowOf);
  return { waiting, rows: waiting ? [...rows, localRow(local!)] : rows };
}

/** The side questions of a turn, in a reader beside what opened it. */
export function TurnAsideReader({
  task,
  turn,
  ...rest
}: Readonly<{ task: string; turn: string } & Pick<Parameters<typeof AsideReader>[0], 'at' | 'onClose' | 'onClosed'>>) {
  return <AsideReader {...rest} title="Asides in this turn" rows={useTurnAsides(task, turn).rows} />;
}

/**
 * The chip of a turn with asides (`btw 2`), the ring while one of them waits. A press lists them in the reader beside
 * the chip.
 */
export function AsideChip({ task, turn }: Readonly<{ task: string; turn: string }>) {
  const { rows, waiting } = useTurnAsides(task, turn);
  const [at, setAt] = useState<AsideReaderAt | null>(null);
  const n = rows.length;
  if (!n) return null;
  return (
    <>
      <Button
        variant="secondary"
        size="xs"
        data-aside-chip=""
        aria-haspopup="dialog"
        aria-expanded={!!at?.open}
        className="flex"
        onClick={(e) => setAt({ open: true, anchor: e.currentTarget })}
      >
        {waiting ? (
          <Hourglass aria-hidden="true" className="size-3 text-activity" />
        ) : (
          <MessageCircleQuestion aria-hidden="true" className="size-3" />
        )}
        <span className="font-medium">btw</span> <span className="tabular-nums">{n}</span>
        <span className="sr-only">
          {` ${n === 1 ? 'aside' : 'asides'} in this turn${waiting ? ', one waiting for its answer' : ''}`}
        </span>
      </Button>
      {at && (
        <TurnAsideReader
          task={task}
          turn={turn}
          at={at}
          onClose={() => setAt((a) => a && { ...a, open: false })}
          onClosed={() => setAt(null)}
        />
      )}
    </>
  );
}
