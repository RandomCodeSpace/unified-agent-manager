// The work column (DESIGN.md Work column): at the right of the conversation, the one home of what the Thread's
// agents keep beside the words. Its sections, each only when it has something: Todos (the current list, open work
// first, done rows and earlier turns folded), Agents (subagents and background commands, running first), Changes
// (the Thread's files with their line counts) and, without a head, the checks and links (the finished turn's
// checks, the merge request, pipeline, issue, published pages, pinned charts, the spec feature and linked
// threads; the branch is on the composer, and its page on the web in the header's menu). A row opens what it names: a todo's detail, a subagent in the Conversation pane,
// a command's output, a file's change. Flat: sections are parted by space alone, and one hairline parts the
// column from the conversation. Each section renders on its own; only the clocks of running agents tick.

import { ArrowUpRight, Ban, Check, Circle, CircleDot, History, X } from 'lucide-react';
import { memo, useCallback, useEffect, useEffectEvent, useId, useRef, useState, type ReactNode } from 'react';
import { useApi } from '../ApiContext';
import { describeError, type SessionDetail, type Todo, type TodoHistory, type TodoView, type TurnTiming } from '../api';
import { cn } from '../lib/cn';
import { readJSON, writeJSON } from '../lib/storage';
import { subagentName } from '../lib/subagents';
import {
  changedTurns,
  firstLine,
  ledgerSections,
  ledgerStamp,
  stampAt,
  todoLedger,
  todoSections,
  todoTally,
  todoTurns,
  todoWord,
  tallyWords,
  turnList,
  type TodoTurn,
} from '../lib/todos';
import { clockTime } from './common';
import { useActions, useScope } from './Subagents';
import { plural } from './TimeSplit';
import { Reader, type ReaderParts } from './Todos';
import { Button } from './ui/button';
import { PHONE } from './ui/dialog';
import type { WorkSection } from './StatusLine';
import { SECTION, ROW, GLYPH, Head, Fold, KeptFold, showRow } from './workColumn/parts';

const COLUMN_KEY = 'uam.workColumn';

/** Whether the owner keeps the work column open, per browser; open by default. */
export function useWorkColumnOpen(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(() => readJSON<boolean>(COLUMN_KEY, true) !== false);
  const set = useCallback((next: boolean) => {
    setOpen(next);
    writeJSON(COLUMN_KEY, next);
  }, []);
  return [open, set];
}

/** `next` while `key` changes, else the value kept with the last key: a list rebuilt on every frame stays one reference. */
export function useSame<T>(next: T, key: string): T {
  const [kept, setKept] = useState({ key, value: next });
  if (kept.key !== key) {
    setKept({ key, value: next });
    return next;
  }
  return kept.value;
}

/** The todo lists uam kept for a Thread (`todoHistory`): read when `want` changes to a non-empty key, and on `read()`; `reading` until those of `want` are here. */
export function useTodoRecords(sessionId: string, want: string) {
  const api = useApi();
  const [history, setHistory] = useState<{ id: string; want: string; data?: TodoHistory; error?: string } | null>(null);
  const reading = useRef<AbortController | null>(null);
  const read = useCallback(() => {
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    api.todoHistory(sessionId, controller.signal).then(
      (data) => setHistory({ id: sessionId, want, data }),
      (err: unknown) => {
        if (!controller.signal.aborted) setHistory({ id: sessionId, want, error: describeError(err) });
      },
    );
  }, [api, sessionId, want]);
  useEffect(() => () => reading.current?.abort(), []);
  useEffect(() => {
    if (want) read();
  }, [want, read]);
  const kept = history?.id === sessionId ? history : null;
  return { kept, read, reading: !!want && kept?.want !== want };
}
export type TodoRecords = ReturnType<typeof useTodoRecords>['kept'];

/** What is unfolded under Earlier turns: the fold itself and in it one turn, by its prompt's timing. `asked`: the turn a link opens, until it is in view. */
export interface EarlierOpen {
  open: boolean;
  turn?: string;
  asked?: string;
}

/** Each Thread's, for the life of the page. */
const earlierKept = new Map<string, EarlierOpen>();

function useEarlierOpen(sessionId: string): [EarlierOpen, (next: EarlierOpen) => void] {
  const [open, setOpen] = useState(() => earlierKept.get(sessionId) ?? { open: false });
  const set = useCallback(
    (next: EarlierOpen) => {
      earlierKept.set(sessionId, { ...next, asked: undefined });
      setOpen(next);
    },
    [sessionId],
  );
  return [open, set];
}

/**
 * The Thread's current todo list for the column (the live one, else, a closed Thread's, the last one uam kept), with
 * the turn timings the lists read and the kept records, each kept while what it shows is unchanged.
 */
export function useCurrentTodos(session: Pick<SessionDetail, 'id' | 'turn_activity' | 'turn_timings' | 'subagents'>) {
  const live = session.turn_activity?.todos;
  const known = live?.known && live.counts.total ? live : undefined;
  const timings = useSame(
    session.turn_timings,
    (session.turn_timings ?? [])
      .map((t) => `${t.id} ${t.started_at} ${t.ended_at ?? ''} ${t.user_item_id ?? ''} ${JSON.stringify(t.todo ?? '')}`)
      .join('\n'),
  );
  const turns = (timings ?? []).filter((t) => t.todo?.total).length;
  const [earlierOpen, onEarlierOpen] = useEarlierOpen(session.id);
  const records = useTodoRecords(
    session.id,
    (!known || earlierOpen.open || earlierOpen.asked) && turns ? String(turns) : '',
  );
  const kept = records.kept?.data?.live;
  const names = useSame(
    new Map(session.subagents.map((a) => [a.id, subagentName(a)])),
    session.subagents.map((a) => `${a.id} ${subagentName(a)}`).join('\n'),
  );
  return {
    view: known ?? (kept?.known && kept.counts.total ? kept : undefined),
    timings,
    records: records.kept,
    readRecords: records.read,
    reading: records.reading,
    names,
    earlierOpen,
    onEarlierOpen,
  };
}

/* ---------- Todos ---------- */

const TODO_GLYPH = {
  in_progress: <CircleDot aria-hidden="true" className={cn(GLYPH, 'text-activity')} />,
  pending: <Circle aria-hidden="true" className={cn(GLYPH, 'text-faint')} />,
  blocked: <Ban aria-hidden="true" className={cn(GLYPH, 'text-warning')} />,
  done: <Check aria-hidden="true" className={cn(GLYPH, 'text-success')} strokeWidth={2.5} />,
};

/** The current list's open rows: the row the work is at first, then the open and blocked rows in the list's order. */
export function openTodos(view: Pick<TodoView, 'todos' | 'now'>): Todo[] {
  const open = view.todos.filter((t) => t.status !== 'done');
  const now =
    open.find((t) => t.id === view.now && t.status === 'in_progress') ?? open.find((t) => t.status === 'in_progress');
  return now ? [now, ...open.filter((t) => t !== now)] : open;
}

/**
 * An earlier turn's list, unfolded in the column: the turn's title, which goes to the turn in the conversation, then the
 * rows as it left them, a blocked one with its reason. uam keeps only the rows a turn changed: when the list held others
 * too, it says so.
 */
function TurnTodos({
  turn,
  prompt,
  history,
  reading,
  error = 'The list of this turn is no longer kept.',
}: Readonly<{
  turn: TodoTurn;
  prompt?: string;
  history: TodoHistory | null;
  reading: boolean;
  error?: string;
}>) {
  const actions = useActions();
  const list = history && turnList(turn, history);
  const user = turn.timing.user_item_id;
  return (
    <div className="flex min-w-0 flex-col pb-1.5 pl-5.5">
      {user && actions && (
        <Button
          variant="link"
          aria-label={prompt && `Go to the turn “${prompt}”`}
          className="flex h-auto min-h-6 max-w-full justify-start self-start text-left whitespace-normal pointer-coarse:min-h-11"
          onClick={() => actions.jumpToReply(user)}
        >
          <span className="line-clamp-2 min-w-0 break-words">{prompt ?? 'Go to the turn'}</span>
          <ArrowUpRight aria-hidden="true" />
        </Button>
      )}
      {list ? (
        <>
          {list.partial && <p className="py-0.5 text-meta text-muted">Changed in this turn</p>}
          <ul aria-label="Todos as this turn left them" className="flex flex-col">
            {list.todos.map((t) => (
              <li key={t.id} className="flex min-w-0 items-start gap-2 py-1 text-ui">
                {TODO_GLYPH[t.status]}
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className={cn('break-words', t.status === 'done' ? 'text-muted' : 'text-body')}>
                    {t.title}
                    <span className="sr-only">{`, ${todoWord(t.status).toLowerCase()}`}</span>
                  </span>
                  {t.status === 'blocked' && t.note && (
                    <span className="text-meta break-words text-muted">{t.note}</span>
                  )}
                </span>
              </li>
            ))}
          </ul>
          {list.omitted > 0 && <p className="py-0.5 text-meta text-muted">{`${list.omitted} more not kept`}</p>}
        </>
      ) : (
        <p role="status" className="py-1 text-meta text-muted">
          {reading ? '…' : error}
        </p>
      )}
    </div>
  );
}

type TodoReaderState = { kind: 'list' | 'history'; anchor: HTMLElement; open: boolean; phone: boolean; row?: string };

/**
 * Todos: "3 of 6" at the right of the head, the row the work is at first (in ink, its mark blue), then the open and
 * blocked rows (a blocked one says why under it), then the done rows and the earlier turns' lists, each folded. A row
 * opens the list's reader with its detail open; an earlier turn unfolds its list under its row, one turn at a time;
 * History opens every row the turns kept.
 */
export const TodosSection = memo(
  function TodosSection({
    sessionId,
    view,
    plan,
    working,
    timings,
    records,
    readRecords,
    reading,
    names,
    earlierOpen,
    onEarlierOpen,
  }: Readonly<{
    sessionId: string;
    /** The current list: the live one, else the last one uam kept. */
    view?: TodoView;
    plan: boolean;
    working: boolean;
    /** The Thread's turn timings, kept while what the lists read of them is unchanged. */
    timings?: readonly TurnTiming[];
    records: TodoRecords;
    readRecords: () => void;
    /** The kept records of the turns there are now are on their way. */
    reading: boolean;
    /** The subagents' names, by id, for the rows they wrote. */
    names: ReadonlyMap<string, string>;
    /** What is unfolded under Earlier turns. */
    earlierOpen: EarlierOpen;
    onEarlierOpen: (next: EarlierOpen) => void;
  }>) {
    const turns = changedTurns(timings);
    // While a turn runs, every turn that ended is an earlier one. Between turns the current list is as the last one left
    // it: that turn is listed only when it changed a part of the list, or when there is no current list.
    const ended = todoTurns(timings);
    const current = ended.at(-1);
    const repeated = !working && (view ? view.counts.total === current?.kept.todo?.total : !records?.data);
    const earlier = repeated ? ended.slice(0, -1) : ended;
    const [reader, setReader] = useState<TodoReaderState | null>(null);
    const messages = useScope((d) => d.messages);
    const readerId = useId();
    const section = useRef<HTMLElement>(null);
    // A turn a link asks for unfolds, and comes into view with the focus once its list is here. One that is not listed is
    // the current list: that comes into view.
    const { asked } = earlierOpen;
    const askedTurn = earlier.find((t) => t.timing.id === asked);
    const unfolded: EarlierOpen = askedTurn ? { open: true, turn: asked } : { ...earlierOpen, asked: undefined };
    const waiting = !!askedTurn && reading && !(records?.data && turnList(askedTurn, records.data));
    const show = useEffectEvent(() => {
      const row = askedTurn && `[data-todo-turn="${CSS.escape(askedTurn.timing.id)}"]`;
      showRow(row ? section.current?.querySelector<HTMLElement>(row) : section.current);
      onEarlierOpen(unfolded);
    });
    useEffect(() => {
      if (!asked || waiting) return;
      // In the next frame: a sheet that opens with the link has taken the focus by then.
      const frame = requestAnimationFrame(() => show());
      return () => cancelAnimationFrame(frame);
    }, [asked, waiting]);
    if (!view && !turns.length) return null;
    // One count, the current list's: without a list held, the one the last turn that changed it left.
    const counts = view?.counts ?? turns.at(-1)?.todo ?? {};
    const done = view?.todos.filter((t) => t.status === 'done') ?? [];
    const open = view ? openTodos(view) : [];
    const now = working ? open.find((t) => t.status === 'in_progress')?.id : undefined;
    const openReader = (kind: TodoReaderState['kind'], anchor: HTMLElement, row?: string) => {
      setReader({ kind, anchor, open: true, phone: window.matchMedia(PHONE).matches, row });
      // The reader groups the rows by the turn that added each, which only the kept records say.
      readRecords();
    };
    const lastTurn = turns.at(-1);
    const records_ = records?.data ? { ...records.data, live: view ?? records.data.live } : null;
    const parts: ReaderParts | null = view
      ? {
          todos: view.todos,
          counts: view.counts,
          facts: [
            working
              ? view.touched
                ? ''
                : 'Left by the last turn; this turn has not changed it yet'
              : lastTurn?.ended_at
                ? `As the last turn left it, ${clockTime(lastTurn.ended_at)}`
                : '',
            view.omitted ? `${view.omitted} more not shown` : '',
          ].filter(Boolean),
          sections: todoSections(view),
          rows: view.todos,
          now: working ? view.now : undefined,
          foot: 'Read only · to change it, ask in the chat',
          name: (t) => names.get(t.agent_id ?? ''),
          history: records_,
          timings,
          pending: !records,
          open: reader?.row,
        }
      : null;
    const ledger = records_ ? todoLedger(records_, timings) : [];
    const byId = new Map(ledger.map((r) => [r.todo.id, r]));
    const ledgerParts: ReaderParts = {
      todos: [],
      counts: {},
      glyph: History,
      right: (
        <span className="shrink-0 text-caption tabular-nums text-muted">{`${plural(ledger.length, 'row')} · ${plural(turns.length, 'turn')}`}</span>
      ),
      facts: [
        records?.data
          ? 'Every row the agents kept, with when it changed; rows they removed stay here'
          : (records?.error ?? '…'),
      ],
      sections: ledgerSections(ledger),
      rows: ledger.map((r) => r.todo),
      foot: 'Kept by UAM when each turn ended',
      history: records_,
      timings,
      name: (t) => byId.get(t.id)?.todo.agent ?? names.get(t.agent_id ?? ''),
      stamp: (t) => {
        const r = byId.get(t.id);
        const at = r && stampAt(r);
        return (
          r && (
            <>
              {ledgerStamp(r, at ? clockTime(at) : '')}
              {r.removed && <span className="text-muted"> · removed from the list since</span>}
            </>
          )
        );
      },
    };
    const title = plan ? 'Plan' : 'Todos';
    // Every row the turns kept, with when it changed: among the earlier turns, or in their place when there are none.
    const historyRow = turns.length > 0 && (
      <button
        type="button"
        aria-haspopup="dialog"
        aria-label={`Todo history: ${plural(turns.length, 'turn')} changed the list. Show the history`}
        className={cn(ROW, 'items-center text-muted')}
        onClick={(e) => openReader('history', e.currentTarget)}
      >
        <History aria-hidden="true" className="size-3.5 shrink-0 text-faint" />
        <span className="min-w-0 truncate">History</span>
      </button>
    );
    const row = (t: Todo) => {
      const current = t.id === now;
      // A subagent's own row is titled by its name.
      const agent = t.agent_id ? names.get(t.agent_id) : undefined;
      const who = agent === t.title ? undefined : agent;
      return (
        <li key={t.id}>
          <button
            type="button"
            aria-haspopup="dialog"
            data-now={current || undefined}
            className={ROW}
            onClick={(e) => openReader('list', e.currentTarget, t.id)}
          >
            {TODO_GLYPH[t.status]}
            <span className="flex min-w-0 flex-1 flex-col">
              <span
                className={cn(
                  'min-w-0 break-words',
                  current ? 'font-semibold text-ink' : t.status === 'done' ? 'text-muted' : 'text-body',
                )}
              >
                {t.title}
              </span>
              {t.status === 'blocked' && t.note && (
                <span className="truncate text-meta text-muted" title={t.note}>
                  {firstLine(t.note)}
                </span>
              )}
            </span>
            <span className="sr-only">
              {`, ${current ? 'now' : t.status === 'in_progress' ? 'in progress' : t.status === 'pending' ? 'to do' : t.status}${who ? `, by ${who}` : ''}. Show its detail`}
            </span>
          </button>
        </li>
      );
    };
    return (
      <section ref={section} data-work-section="todos" aria-label={title} className={SECTION}>
        <Head label={title} right={counts.total ? `${counts.done ?? 0} of ${counts.total}` : undefined} />
        {open.length > 0 && <ul className="flex flex-col">{open.map(row)}</ul>}
        {done.length > 0 && (
          <KeptFold label={`${done.length} done`} storageKey={`${sessionId}:done`}>
            <ul className="flex flex-col">{done.map(row)}</ul>
          </KeptFold>
        )}
        {earlier.length > 0 ? (
          <Fold
            label="Earlier turns"
            right={plural(earlier.length, 'list')}
            open={unfolded.open}
            onOpen={(open) => onEarlierOpen({ ...unfolded, open })}
          >
            <ul className="flex flex-col">
              {[...earlier].reverse().map((t) => {
                const { id, user_item_id, started_at } = t.timing;
                const prompt =
                  firstLine(messages?.find((m) => m.id === user_item_id)?.text) ??
                  firstLine(records?.data?.turns.find((r) => r.timing_id === t.kept.id)?.prompt);
                const { todo = {} } = t.kept;
                const shown = unfolded.turn === id;
                const at = clockTime(started_at);
                const tally = tallyWords(todoTally(todo));
                return (
                  <li key={id} data-todo-turn={id}>
                    <Fold
                      // Unfolded, the prompt is the title under it. The name has the words on screen as they stand, so a
                      // space parts the count from them.
                      label={prompt && !shown ? `“${prompt}”` : at}
                      right={` ${todo.done ?? 0} of ${todo.total}`}
                      name={
                        prompt && shown
                          ? `“${prompt}”, turn at ${at}: ${tally}`
                          : `Turn at ${at}${prompt ? `, “${prompt}”` : ''}: ${tally}`
                      }
                      open={shown}
                      onOpen={(open) => onEarlierOpen({ open: true, turn: open ? id : undefined })}
                      className="text-body"
                    >
                      <TurnTodos turn={t} prompt={prompt} history={records_} reading={reading} error={records?.error} />
                    </Fold>
                  </li>
                );
              })}
            </ul>
            {historyRow}
          </Fold>
        ) : (
          historyRow
        )}
        {reader && (reader.kind === 'history' || parts) && (
          <Reader
            id={readerId}
            open={reader.open}
            phone={reader.phone}
            anchor={reader.anchor}
            side="left"
            label={reader.kind === 'history' ? 'Todo history' : title}
            title={reader.kind === 'history' ? 'Todo history' : title}
            parts={reader.kind === 'history' ? ledgerParts : parts!}
            onClose={() => setReader((r) => r && { ...r, open: false })}
            onClosed={() => setReader(null)}
          />
        )}
      </section>
    );
  },
  (a, b) =>
    (Object.keys(a) as (keyof typeof a)[]).every(
      (key) => a[key] === b[key] || (key === 'view' && JSON.stringify(a.view) === JSON.stringify(b.view)),
    ),
);

/**
 * The column's frame: inline, an aside at the conversation's right with one hairline between them; in a sheet (a
 * narrow pane, a phone), the same sections under a head with a close button. `children` are the sections.
 */
export function WorkColumn({
  sheet,
  hidden,
  onClose,
  children,
}: Readonly<{
  sheet?: boolean;
  /** A panel holds the column's place: the column keeps its state (folds, scroll, the focus a panel gives back) under it. */
  hidden?: boolean;
  onClose?: () => void;
  children: ReactNode;
}>) {
  if (sheet)
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex h-header shrink-0 items-center gap-2 pr-2 pl-4">
          <h2 className="min-w-0 flex-1 truncate text-title text-ink">Work</h2>
          <button
            type="button"
            aria-label="Close"
            className="grid size-8 place-items-center rounded-sm text-muted hover:bg-fill-hover pointer-coarse:size-11"
            onClick={onClose}
          >
            <X aria-hidden="true" className="size-4" />
          </button>
        </div>
        {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- The press is a button's or a link's inside it, which the keyboard presses too. */}
        <div
          data-work-column=""
          className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-4 pt-1"
          // A row that opens something elsewhere (a panel, the subagent's view) closes the sheet; a fold or a reader keeps it.
          // After the row's own action: without motion the sheet is gone at once, and the press would never reach the row.
          onClick={(e) => {
            const control = (e.target as Element).closest('button, a');
            // A press in a reader or popover the column opened comes here too: it is drawn elsewhere, and the sheet stays.
            if (
              control &&
              e.currentTarget.contains(control) &&
              !control.matches('[aria-expanded], [aria-haspopup]:not([data-work-head])')
            )
              onClose?.();
          }}
        >
          {children}
        </div>
      </div>
    );
  return (
    <aside
      aria-label="Work"
      hidden={hidden}
      data-work-column=""
      className="relative w-78 shrink-0 overflow-x-hidden overflow-y-auto overscroll-contain border-l border-hairline px-4.5 pt-2"
    >
      {children}
    </aside>
  );
}

/** Brings a section of the column into view and moves the focus to its head (or its first row). */
export function showSection(root: ParentNode | null, section: WorkSection) {
  showRow(root?.querySelector<HTMLElement>(`[data-work-section="${section}"]`));
}
