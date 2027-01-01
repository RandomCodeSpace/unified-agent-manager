// The page Todos: every todo that the turns kept, below the message that added it, with its history.

import { TaskList, Text } from '@nodaic/ui';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { TodoStatus, TodoView, TurnTiming } from '../../api';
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
import { againText, stateNow, taskOf, TodoContent, useAtWork } from './todoRow';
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
  const atWork = useAtWork(working);
  const [filter, setFilter] = useState<Filter | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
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
    (seek('message', timings?.[at]?.user_item_id) || seek('nd-stop', changed) || undefined)?.scrollIntoView?.({
      block: 'start',
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Another ask is another page.
  }, [ready]);
  const kind = (r: LedgerRow): Filter => (r.removed ? 'removed' : stateNow(r.todo, atWork));
  const shown = filter ? rows.filter((r) => kind(r) === filter) : rows;
  const origin = history && todoOrigins(history, timings ?? []);
  const sections = origin ? turnSections(shown, origin) : [];
  const openTodo = (id: string) => {
    setFilter(null);
    setOpened(id);
  };
  const task = (r: LedgerRow) => {
    const { todo } = r;
    if (r.removed) return taskOf({ ...todo, status: 'pending' }, atWork, 'Taken off the list');
    const waits =
      kind(r) === 'blocked' &&
      all.filter((t) => t.id !== todo.id && t.status !== 'done' && todo.depends_on?.includes(t.id));
    const why = waits && (waits.length ? `Waits for: ${waits.map((t) => t.title).join(', ')}` : todo.note);
    return taskOf(todo, atWork, todo.id === opened ? undefined : why || againText(todo.reopened));
  };
  const content = (id: string) => {
    const todo = all.find((t) => t.id === id);
    return (
      todo && (
        <TodoContent
          todo={todo}
          detail={todoDetail(todo, all, history)}
          atWork={atWork}
          agent={todo.agent ?? names.get(todo.agent_id ?? '')}
          message={origin?.(id).timing?.user_item_id}
          onTodo={openTodo}
        />
      )
    );
  };
  const left = !working && !all.some((t) => t.status === 'in_progress' && atWork(t)) && turns.at(-1)?.ended_at;
  return (
    <ColumnPage
      {...frame}
      title="Todos"
      info="The agent keeps this list. To change it, write to the agent."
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
      <div ref={list}>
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
              <TaskList
                label="Todos"
                order="given"
                className="-mx-1.5"
                tasks={[...s.rows].sort((a, b) => RANK[kind(a)] - RANK[kind(b)]).map(task)}
                most={s.rows.length}
                opened={opened}
                onOpenedChange={setOpened}
                contentOf={content}
              />
              {omitted > 0 && !filter && (
                <Text as="p" size="xs" tone="neutral" className="py-0.5">
                  {omitted} more not kept
                </Text>
              )}
            </MessageGroup>
          );
        })}
      </div>
      {history && (rows.length === 0 || left || !!view?.omitted) && (
        <Text as="p" size="xs" tone="neutral" className="pt-3">
          {rows.length === 0 && 'No todos yet. '}
          {rows.length > 0 && left && `As the last turn left it, ${clockTime(left)}. `}
          {!!view?.omitted && `${view.omitted} more not shown.`}
        </Text>
      )}
    </ColumnPage>
  );
}
