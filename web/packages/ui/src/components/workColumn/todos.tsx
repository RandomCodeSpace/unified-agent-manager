import { Row, TaskList, type TaskItem } from '@nodaic/ui';
import { ChevronRight } from 'lucide-react';
import { memo, useMemo, useState } from 'react';
import type { Todo, TodoView, TurnTiming } from '../../api';
import { cn } from '../../lib/cn';
import { plural } from '../../lib/plural';
import { sameData, sameProps } from '../../lib/sameProps';
import { changedTurns, firstLine, todoDetail, todoOrigins, todoTurns } from '../../lib/todos';
import { LOW } from '../../lib/usePageSize';
import { clockTime, useMedia } from '../common';
import { useDisclosure } from '../Details';
import { useActions, useScope } from '../Subagents';
import { GLYPH, Head, RIGHT, ROW, SECTION } from './parts';
import { TodoContent } from './todoRow';
import type { TodoRecords } from './useTodos';

const STATE = { in_progress: 'running', pending: 'open', blocked: 'waiting', done: 'done' } as const;

/** A todo as a row. It runs only while the thread works: one that a turn left in progress is open again. */
const taskOf = ({ id, title, status, changed_at }: Todo, working: boolean, detail?: string): TaskItem => ({
  id,
  title,
  state: status === 'in_progress' && !working ? 'open' : STATE[status],
  detail,
  end: status === 'done' && changed_at ? clockTime(changed_at) : undefined,
});

/** A low window shows so many open rows, so that the changed files stay in sight; a button shows the others. */
const MOST_LOW = 3;

/** The current list's open rows: those that run, the one the work is at first, then the others in the list's order. */
export function openTodos({ todos, now }: Pick<TodoView, 'todos' | 'now'>): Todo[] {
  const rank = (t: Todo) => (t.status !== 'in_progress' ? 2 : t.id === now ? 0 : 1);
  return todos.filter((t) => t.status !== 'done').sort((a, b) => rank(a) - rank(b));
}

/**
 * Why a row waits, in a line: what the agent wrote, else the first row that it waits for. The text of a failed agent stands
 * in Agents, not here again.
 */
function waitsFor(todo: Todo, todos: readonly Todo[], failures?: string): string | undefined {
  if (todo.status !== 'blocked') return undefined;
  const note = firstLine(todo.note);
  if (note) return failures?.split('\n').includes(note) ? 'Its agent failed' : note;
  const first = todos.find((t) => t.status !== 'done' && t.id !== todo.id && todo.depends_on?.includes(t.id));
  return first && `Waits for: ${first.title}`;
}

/**
 * Todos: "3 of 6" at the right of the head, the done rows folded to one, then the rows that run (strong, with the dot of
 * work), then the open and blocked rows (a blocked one says why under it). A press opens a row in its place. The head and
 * the line of the earlier turns open the page Todos, with all that the turns kept.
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
    names,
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
    /** The subagents' names, by id, for the rows they wrote. */
    names: ReadonlyMap<string, string>;
  }>) {
    const actions = useActions();
    const turns = changedTurns(timings);
    // While a turn runs, every turn that ended is an earlier one. Between turns the current list is as the last one left
    // it: that turn counts only when it changed a part of the list, or when there is no current list.
    const ended = todoTurns(timings);
    const repeated = !working && (view ? view.counts.total === ended.at(-1)?.kept.todo?.total : !records?.data);
    const earlier = repeated ? ended.length - 1 : ended.length;
    const low = useMedia(LOW);
    const [doneOpen, setDoneOpen] = useDisclosure(`work:${sessionId}:done`);
    const [opened, setOpened] = useState<string | null>(null);
    // A failed agent says its reason in Agents: a todo that is blocked by it does not say it again.
    const failures = useScope((d) => d.subagents.flatMap((s) => (s.error && firstLine(s.error)) || []).join('\n'));
    // Which message a row came from, only the kept records say.
    const history = records?.data;
    const origin = useMemo(() => history && todoOrigins(history, timings ?? []), [history, timings]);
    if (!view && !turns.length) return null;
    // One count, the current list's: without a list held, the one the last turn that changed it left.
    const counts = view?.counts ?? turns.at(-1)?.todo ?? {};
    const done = view?.todos.filter((t) => t.status === 'done') ?? [];
    const open = view ? openTodos(view) : [];
    const title = plan ? 'Plan' : 'Todos';
    const openPage = actions && (() => actions.open({ kind: 'todos' }));
    const openTodo = (id: string | null) => {
      setOpened(id);
      if (id && !history) readRecords();
    };
    return (
      <section data-work-section="todos" aria-label={title} className={SECTION}>
        <Head
          label={title}
          right={counts.total ? `${counts.done ?? 0} of ${counts.total}` : undefined}
          title="Show every todo by message"
          action={openPage && 'Show every todo'}
          onOpen={openPage}
        />
        {view && view.todos.length > 0 && (
          <TaskList
            label={title}
            className="-mx-1.5"
            tasks={[...done, ...open].map((t) =>
              taskOf(t, working, t.id === opened ? undefined : waitsFor(t, view.todos, failures)),
            )}
            open={doneOpen}
            onOpenChange={setDoneOpen}
            opened={opened}
            onOpenedChange={openTodo}
            contentOf={(id) => {
              const todo = view.todos.find((t) => t.id === id);
              return (
                todo && (
                  <TodoContent
                    todo={todo}
                    detail={todoDetail(todo, view.todos)}
                    working={working}
                    agent={names.get(todo.agent_id ?? '')}
                    message={origin?.(id).timing?.user_item_id}
                    onTodo={openTodo}
                  />
                )
              );
            }}
            most={low ? MOST_LOW : undefined}
          />
        )}
        {open.length > 0 && !working && (
          <p className="py-0.5 pl-5.5 text-meta text-muted">Not finished when the turn ended</p>
        )}
        {earlier > 0 && openPage && (
          <Row
            size="small"
            look="quiet"
            className={ROW}
            mark={<ChevronRight aria-hidden="true" className={cn(GLYPH, 'text-faint')} />}
            end={
              <>
                <span className={RIGHT}>{plural(earlier, 'list')}</span>
                <span className="sr-only">. Show every todo</span>
              </>
            }
            onClick={openPage}
          >
            Earlier turns
          </Row>
        )}
      </section>
    );
  },
  (a, b) => sameProps(a, b, { view: sameData }),
);
