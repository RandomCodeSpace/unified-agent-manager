import { Code } from '@nodaic/ui';
import { Hourglass, MessageCircleQuestion } from 'lucide-react';
import { Fragment, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { useApi } from '../ApiContext';
import { describeError, type ApiClient, type Aside, type Command, type SessionDetail } from '../api';
import { asideQuestion, asideTurn } from '../lib/aside';
import { useActions } from './Subagents';
import { Button } from './ui/button';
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

/** `/btw <question>`: a question to the open conversation, answered by its current model, kept with the Task and never sent to the agent. A bare `/btw` shows the Thread's asides. */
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

/** One aside as a list has it, kept or this page's own. */
export interface AsideRow {
  key: string;
  question: string;
  asked_at: string;
  /** The message that it belongs to; "" for one that has none. */
  turn: string;
  working: boolean;
  answer?: string;
  truncated?: boolean;
  error?: string;
}

/** The asides of a Thread, oldest first, and this page's own one. */
export const asideRows = ({ kept, local }: Pick<TaskAsides, 'kept' | 'local'>): AsideRow[] => [
  ...kept.map((a) => ({ ...a, key: a.id, turn: a.turn ?? '', working: !!a.working })),
  ...(local ? [{ ...local, key: 'local', answer: local.answer?.text, truncated: local.answer?.truncated }] : []),
];

/** `code` spans in a question, the rest as typed. */
export function Question({ text }: Readonly<{ text: string }>) {
  return (
    <>
      {text
        .split('`')
        .map((part, n) => (n % 2 ? <Code key={n}>{part}</Code> : <Fragment key={n}>{uamText(part)}</Fragment>))}
    </>
  );
}

/**
 * The foot chip of a turn with asides (`btw 2`): those asked while it ran or after it ended, the ring
 * while one of them waits. A press opens the page Asides at them.
 */
export function AsideChip({
  task,
  turn,
  sep = true,
}: Readonly<{
  task: string;
  turn: string;
  /** The ` · ` before it, where it follows other words in a foot. */ sep?: boolean;
}>) {
  const { kept, local } = useTaskAsides(task);
  const actions = useActions();
  const waiting = waits(local) && local!.turn === turn;
  const n = kept.filter((a) => a.turn === turn).length + (waiting ? 1 : 0);
  if (!n) return null;
  return (
    <>
      {/* A phone's foot is already full: there the chip is its glyph and count, so Turn actions stay in view. */}
      {sep && (
        <span aria-hidden="true" className="max-sm:hidden">
          {' '}
          ·{' '}
        </span>
      )}
      <Button
        variant="secondary"
        size="xs"
        data-aside-chip=""
        className="flex max-sm:px-1"
        onClick={() => actions?.open({ kind: 'asides', turn })}
      >
        {waiting ? (
          <Hourglass aria-hidden="true" className="size-3 text-activity" />
        ) : (
          <MessageCircleQuestion aria-hidden="true" className="size-3" />
        )}
        <span className="font-medium max-sm:hidden">btw</span> <span className="tabular-nums">{n}</span>
        <span className="sr-only">
          {` ${n === 1 ? 'aside' : 'asides'} in this turn${waiting ? ', one waiting for its answer' : ''}`}
        </span>
      </Button>
    </>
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
