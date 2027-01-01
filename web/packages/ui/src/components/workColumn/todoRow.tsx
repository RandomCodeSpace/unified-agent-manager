// What a todo says once a press opens it in its row, in Work and on the page Todos: the words of the agent, what it waits
// for and what then comes, when it changed, its agent and its message. Read only: the owner changes the list in the chat.

import { TaskList, Text, type TaskItem } from '@nodaic/ui';
import { useMemo } from 'react';
import type { Todo, TodoStatus } from '../../api';
import { stepsText, type RowDetail } from '../../lib/todos';
import { clockTime } from '../common';
import { useActions, useScope } from '../Subagents';
import { Button } from '../ui/button';
import { RowContent } from './parts';

export type AtWork = (todo: Todo) => boolean;

/** Whether somebody can be at a todo now: the thread while its turn runs, and a background agent at its own, also after that. */
export function useAtWork(working: boolean): AtWork {
  const running = useScope((d) =>
    d.subagents.flatMap(({ id, status }) => (status === 'running' ? [id] : [])).join('\n'),
  );
  return useMemo(() => {
    const agents = new Set(running?.split('\n'));
    return ({ agent_id }) => working || (!!agent_id && agents.has(agent_id));
  }, [running, working]);
}

/** The state as it reads now: one that was left in progress is open again. */
export const stateNow = (todo: Todo, atWork: AtWork): TodoStatus =>
  todo.status === 'in_progress' && !atWork(todo) ? 'pending' : todo.status;

const STATE = { in_progress: 'running', pending: 'open', blocked: 'waiting', done: 'done' } as const;

/** A todo as a row. */
export const taskOf = (todo: Todo, atWork: AtWork, detail?: string): TaskItem => ({
  id: todo.id,
  title: todo.title,
  state: STATE[stateNow(todo, atWork)],
  detail,
  end: todo.status === 'done' && todo.changed_at ? clockTime(todo.changed_at) : undefined,
});

export const againText = (times?: number) =>
  times ? `Opened again ${times === 1 ? 'once' : `${times} times`}` : undefined;

/** Other todos by name; a press opens that one. */
function Others({
  label,
  todos,
  atWork,
  onTodo,
}: Readonly<{ label: string; todos: readonly Todo[]; atWork: AtWork; onTodo: (id: string) => void }>) {
  if (!todos.length) return null;
  return (
    <div className="flex flex-col gap-1">
      <Text as="p" size="xs" tone="neutral">
        {label}
      </Text>
      <TaskList
        order="given"
        label={label}
        tasks={todos.map((t) => ({ id: t.id, title: t.title, state: STATE[stateNow(t, atWork)] }))}
        most={todos.length}
        className="-mx-1.5"
        onOpen={onTodo}
      />
    </div>
  );
}

export function TodoContent({
  todo,
  detail,
  atWork,
  agent,
  message,
  onTodo,
}: Readonly<{
  todo: Todo;
  detail: RowDetail;
  atWork: AtWork;
  /** The name of the agent that wrote it. */
  agent?: string;
  /** The message of the turn that added it. */
  message?: string;
  onTodo: (id: string) => void;
}>) {
  const actions = useActions();
  const steps = stepsText(detail.history, clockTime);
  // What is done holds nothing back.
  const waits = detail.waits.filter((t) => t.status !== 'done');
  const after = detail.waits.filter((t) => t.status === 'done');
  return (
    <RowContent>
      {todo.note && (
        <Text as="p" size="s">
          {todo.note}
        </Text>
      )}
      <Others label="Waits for" todos={waits} atWork={atWork} onTodo={onTodo} />
      <Others label="Came after" todos={after} atWork={atWork} onTodo={onTodo} />
      <Others label="Then comes" todos={detail.unblocks} atWork={atWork} onTodo={onTodo} />
      {(steps || !!todo.reopened) && (
        <Text as="p" size="xs" tone="neutral">
          {[againText(todo.reopened), steps].filter(Boolean).join('. ')}
        </Text>
      )}
      {actions && ((todo.agent_id && agent) || message) && (
        <div className="flex flex-wrap items-center gap-1 pointer-coarse:gap-4">
          {todo.agent_id && agent && (
            <Button
              size="sm"
              variant="secondary"
              title={agent}
              aria-label={`Open its agent ${agent}`}
              onClick={() => actions.show(todo.agent_id!)}
            >
              Open its agent
            </Button>
          )}
          {message && (
            <Button size="sm" onClick={() => actions.jumpToReply(message)}>
              Go to message
            </Button>
          )}
        </div>
      )}
    </RowContent>
  );
}
