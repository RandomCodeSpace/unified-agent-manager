// The page Todos: every todo that the turns kept, below the message that added it, with its history.

import { Row, RowArea, RowList, Text } from '@nodaic/ui';
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Todo, TodoStatus, TodoView, TurnTiming } from '../../api';
import {
  changedTurns,
  firstLine,
  todoDetail,
  todoLedger,
  todoOrigins,
  turnSections,
  type LedgerRow,
} from '../../lib/todos';
import { clockTime, Skeleton } from '../common';
import { useScope } from '../Subagents';
import { ColumnPage, type PageFrame } from './ColumnPage';
import { MessageGroup } from './MessageGroup';
import { ROW, RIGHT, useOpened } from './parts';
import { againText, stateNow, TodoContent, TodoMark } from './todoRow';
import { useTodoRecords } from './useTodos';

/** What the page takes of the thread. */
export interface PageTodos {
  /** The current list. */
  view?: TodoView;
  timings?: readonly TurnTiming[];
  names: ReadonlyMap<string, string>;
}

type Filter = TodoStatus | 'removed';
const COUNTS: { value: Filter; label: string; tone?: 'work' }[] = [
  { value: 'in_progress', label: 'in progress', tone: 'work' },
  { value: 'blocked', label: 'waits' },
  { value: 'pending', label: 'to do' },
  { value: 'done', label: 'done' },
  { value: 'removed', label: 'taken off' },
];
/** In a message: what runs, then the open ones in the order of the list, then what is over. */
const RANK: Record<Filter, number> = { in_progress: 0, blocked: 1, pending: 1, done: 2, removed: 3 };

export function TodosPage({
  sessionId,
  todos: { view, timings, names },
  working,
  turn,
  ...frame
}: Readonly<PageFrame & { sessionId: string; todos: PageTodos; working: boolean; turn?: string }>) {
  const turns = changedTurns(timings);
  const { kept } = useTodoRecords(sessionId, String(turns.length));
  const messages = useScope((d) => d.messages);
  const [filter, setFilter] = useState<Filter | null>(null);
  const [opened, onOpen] = useOpened();
  const history = useMemo(
    () => kept && { turns: kept.data?.turns ?? [], live: view ?? kept.data?.live ?? null },
    [kept, view],
  );
  const rows = useMemo(() => (history ? todoLedger(history, timings) : []), [history, timings]);
  const all = useMemo(() => rows.map((r) => r.todo), [rows]);
  const list = useRef<HTMLDivElement>(null);
  // The turn that a press asked for comes into view once: the todos that it added, else the first one that it changed.
  const ready = !!history;
  useLayoutEffect(() => {
    if (!ready || !turn) return;
    const at = (timings ?? []).findIndex((t) => t.id === turn);
    const changed = rows.find((r) => r.turn === at + 1)?.todo.id;
    const seek = (name: string, id?: string) => id && list.current?.querySelector(`[data-${name}="${CSS.escape(id)}"]`);
    (seek('message', timings?.[at]?.user_item_id) || seek('todo', changed) || undefined)?.scrollIntoView?.({
      block: 'start',
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Another ask is another page.
  }, [ready]);
  const kind = (r: LedgerRow): Filter => (r.removed ? 'removed' : stateNow(r.todo.status, working));
  const shown = filter ? rows.filter((r) => kind(r) === filter) : rows;
  const origin = history && todoOrigins(history, timings ?? []);
  const sections = origin ? turnSections(shown, origin) : [];
  const openTodo = (id: string) => {
    setFilter(null);
    onOpen(id, true);
  };
  const row = (r: LedgerRow) => {
    const open = r.todo.id === opened;
    const { todo } = r;
    return (
      <TodoRow
        key={todo.id}
        todo={todo}
        state={kind(r)}
        all={all}
        open={open}
        onOpen={(next) => onOpen(todo.id, next)}
        content={() => (
          <TodoContent
            todo={todo}
            detail={todoDetail(todo, all, history)}
            working={working}
            agent={todo.agent ?? names.get(todo.agent_id ?? '')}
            message={origin?.(todo.id).timing?.user_item_id}
            onTodo={openTodo}
          />
        )}
      />
    );
  };
  const left = !working && turns.at(-1)?.ended_at;
  return (
    <ColumnPage
      {...frame}
      title="Todos"
      counts={{
        options: COUNTS.map((c) => ({ ...c, count: rows.filter((r) => kind(r) === c.value).length })).filter(
          ({ count, value }) => count || value === filter,
        ),
        value: filter,
        onValue: setFilter,
      }}
    >
      {!history && <Skeleton label="Loading the todos…" rows={6} className="gap-2 py-2" />}
      {kept?.error && (
        <Text as="p" size="s" tone="danger" role="alert" className="py-2">
          Could not read the lists of the earlier turns: {kept.error}
        </Text>
      )}
      <RowArea ref={list}>
        {sections.map((s) => {
          const user = s.timing?.user_item_id;
          const omitted = s.record?.counts.omitted ?? 0;
          return (
            <MessageGroup
              key={s.key}
              id={user ?? ''}
              text={firstLine(messages?.find((m) => m.id === user)?.text) ?? firstLine(s.record?.prompt) ?? ''}
              time={s.timing?.started_at ?? s.record?.ended_at}
            >
              <RowList label="Todos">{[...s.rows].sort((a, b) => RANK[kind(a)] - RANK[kind(b)]).map(row)}</RowList>
              {omitted > 0 && !filter && (
                <Text as="p" size="xs" tone="neutral" className="py-0.5">
                  {omitted} more not kept
                </Text>
              )}
            </MessageGroup>
          );
        })}
      </RowArea>
      {history && (
        <Text as="p" size="xs" tone="neutral" className="pt-3">
          {rows.length === 0 && 'No todos yet. '}
          {rows.length > 0 && left && `As the last turn left it, ${clockTime(left)}. `}
          {!!view?.omitted && `${view.omitted} more not shown. `}
          To change the list, write to the agent.
        </Text>
      )}
    </ColumnPage>
  );
}

function TodoRow({
  todo,
  state,
  all,
  open,
  onOpen,
  content,
}: Readonly<{
  todo: Todo;
  state: Filter;
  all: readonly Todo[];
  open: boolean;
  onOpen: (open: boolean) => void;
  content: () => ReactNode;
}>) {
  const waits =
    state === 'blocked' &&
    all.filter((t) => t.id !== todo.id && t.status !== 'done' && todo.depends_on?.includes(t.id));
  const why = waits && (waits.length ? `Waits for: ${waits.map((t) => t.title).join(', ')}` : todo.note);
  const over = state === 'done' || state === 'removed';
  return (
    <Row
      size="small"
      wrap="all"
      look={state === 'in_progress' ? 'strong' : over ? 'quiet' : undefined}
      className={ROW}
      data-todo={todo.id}
      mark={<TodoMark status={state === 'removed' ? 'pending' : state} />}
      detail={open ? undefined : state === 'removed' ? 'Taken off the list' : why || againText(todo.reopened)}
      end={
        <>
          {state === 'done' && todo.changed_at && <span className={RIGHT}>{clockTime(todo.changed_at)}</span>}
          <span className="sr-only">, {COUNTS.find((c) => c.value === state)!.label}</span>
        </>
      }
      foldPlace="none"
      expanded={open}
      onExpandedChange={onOpen}
      contentOf={content}
    >
      {todo.title}{' '}
    </Row>
  );
}
