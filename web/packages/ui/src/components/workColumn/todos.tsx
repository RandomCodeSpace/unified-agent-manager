import { List, ListItem, Row } from '@nodaic/ui';
import { ArrowUpRight, Ban, Check, Circle, History } from 'lucide-react';
import { memo, useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import type { Todo, TodoHistory, TodoView, TurnTiming } from '../../api';
import { cn } from '../../lib/cn';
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
} from '../../lib/todos';
import { clockTime } from '../common';
import { WorkingMark } from '../common/status';
import { useActions, useScope } from '../Subagents';
import { TodoReader, type ReaderParts } from '../Todos';
import { Button } from '../ui/button';
import { SECTION, ROW, GLYPH, Head, Fold, KeptFold, showRow } from './parts';
import type { TodoRecords, EarlierOpen } from './useTodos';
import { plural } from '../../lib/plural';
import { sameData, sameProps } from '../../lib/sameProps';

/** The four marks. A row runs only while the thread works: one that a turn left in progress is open again. */
const TODO_MARK = {
  in_progress: <WorkingMark />,
  pending: <Circle aria-hidden="true" className={cn(GLYPH, 'text-faint')} />,
  blocked: <Ban aria-hidden="true" className={cn(GLYPH, 'text-faint')} />,
  done: <Check aria-hidden="true" className={cn(GLYPH, 'text-success')} strokeWidth={2.5} />,
};
const markOf = ({ status }: Todo, working: boolean) =>
  TODO_MARK[status === 'in_progress' && !working ? 'pending' : status];

/** The current list's open rows: those that run, the one the work is at first, then the others in the list's order. */
export function openTodos({ todos, now }: Pick<TodoView, 'todos' | 'now'>): Todo[] {
  const rank = (t: Todo) => (t.status !== 'in_progress' ? 2 : t.id === now ? 0 : 1);
  return todos.filter((t) => t.status !== 'done').sort((a, b) => rank(a) - rank(b));
}

/** Why a row waits, in a line: what the agent wrote, else the first row that it waits for. A failed agent says its reason in Agents, not here again. */
function waitsFor(todo: Todo, todos: readonly Todo[], failures?: string): string | undefined {
  if (todo.status !== 'blocked') return undefined;
  const note = firstLine(todo.note);
  if (note && !failures?.split('\n').includes(note)) return note;
  const first = todos.find((t) => t.status !== 'done' && t.id !== todo.id && todo.depends_on?.includes(t.id));
  return first && `Waits for: ${first.title}`;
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
          tone="info"
          quiet
          aria-label={prompt && `Go to the turn “${prompt}”`}
          className="flex max-w-full justify-start self-start"
          onClick={() => actions.jumpToReply(user)}
        >
          <span className="line-clamp-2 min-w-0 break-words">{prompt ?? 'Go to the turn'}</span>
          <ArrowUpRight aria-hidden="true" />
        </Button>
      )}
      {list ? (
        <>
          {list.partial && <p className="py-0.5 text-meta text-muted">Changed in this turn</p>}
          <List compact aria-label="Todos as this turn left them">
            {list.todos.map((t) => (
              <ListItem
                key={t.id}
                mark={markOf(t, false)}
                title={
                  <span className={t.status === 'done' ? 'text-muted' : 'text-body'}>
                    {t.title}
                    <span className="sr-only">{`, ${todoWord(t.status).toLowerCase()}`}</span>
                  </span>
                }
              >
                {t.status === 'blocked' && t.note ? t.note : undefined}
              </ListItem>
            ))}
          </List>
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

type TodoReaderState = { kind: 'list' | 'history'; anchor: HTMLElement; open: boolean; row?: string };

/**
 * Todos: "3 of 6" at the right of the head, the done rows folded to one, then the rows that run (strong, with the dot of
 * work), then the open and blocked rows (a blocked one says why under it), then the earlier turns' lists, folded. A row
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
    // A failed agent says its reason in Agents: a todo that is blocked by it does not say it again.
    const failures = useScope((d) => d.subagents.flatMap((s) => (s.error && firstLine(s.error)) || []).join('\n'));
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
      setReader({ kind, anchor, open: true, row });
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
      right: `${plural(ledger.length, 'row')} · ${plural(turns.length, 'turn')}`,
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
      <Row
        size="small"
        look="quiet"
        className={ROW}
        mark={<History aria-hidden="true" className={cn(GLYPH, 'text-faint')} />}
        aria-haspopup="dialog"
        aria-label={`Todo history: ${plural(turns.length, 'turn')} changed the list. Show the history`}
        onClick={(e) => openReader('history', e.currentTarget)}
      >
        History
      </Row>
    );
    const row = (t: Todo) => {
      const current = t.id === now;
      const runs = working && t.status === 'in_progress';
      const why = waitsFor(t, view?.todos ?? [], failures);
      // A subagent's own row is titled by its name.
      const agent = t.agent_id ? names.get(t.agent_id) : undefined;
      const who = agent === t.title ? undefined : agent;
      return (
        <li key={t.id}>
          <Row
            size="small"
            className={ROW}
            wrap="all"
            mark={markOf(t, working)}
            detail={why && <span title={t.note ?? why}>{why}</span>}
            aria-haspopup="dialog"
            data-now={current || undefined}
            end={
              <>
                {t.status === 'done' && t.changed_at && <time dateTime={t.changed_at}>{clockTime(t.changed_at)}</time>}
                <span className="sr-only">
                  {`, ${current ? 'now' : t.status === 'in_progress' ? 'in progress' : t.status === 'pending' ? 'to do' : t.status}${who ? `, by ${who}` : ''}. Show its detail`}
                </span>
              </>
            }
            onClick={(e) => openReader('list', e.currentTarget, t.id)}
          >
            <span className={runs ? 'font-semibold' : t.status === 'done' ? 'text-muted' : undefined}>{t.title}</span>
          </Row>
        </li>
      );
    };
    return (
      <section ref={section} data-work-section="todos" aria-label={title} className={SECTION}>
        <Head label={title} right={counts.total ? `${counts.done ?? 0} of ${counts.total}` : undefined} />
        {done.length > 0 && (
          <KeptFold label={`${done.length} done`} mark={TODO_MARK.done} storageKey={`${sessionId}:done`}>
            <ul className="flex flex-col">{done.map(row)}</ul>
          </KeptFold>
        )}
        {open.length > 0 && <ul className="flex flex-col">{open.map(row)}</ul>}
        {open.length > 0 && !working && (
          <p className="py-0.5 pl-5.5 text-meta text-muted">Not finished when the turn ended</p>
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
          <TodoReader
            id={readerId}
            open={reader.open}
            anchor={reader.anchor}
            title={reader.kind === 'history' ? 'Todo history' : title}
            parts={reader.kind === 'history' ? ledgerParts : parts!}
            onClose={() => setReader((r) => r && { ...r, open: false })}
            onClosed={() => setReader(null)}
          />
        )}
      </section>
    );
  },
  (a, b) => sameProps(a, b, { view: sameData }),
);
