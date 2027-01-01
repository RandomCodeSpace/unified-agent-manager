// What a todo says once a press opens it in its row, in Work and on the page Todos: the words of the agent, what it waits
// for and what then comes, when it changed, its agent and its message. Read only: the owner changes the list in the chat.

import { Link, Text } from '@nodaic/ui';
import { Ban, Check, Circle } from 'lucide-react';
import type { Todo, TodoStatus } from '../../api';
import { cn } from '../../lib/cn';
import { stepsText, todoWord, type RowDetail } from '../../lib/todos';
import { clockTime } from '../common';
import { useActions } from '../Subagents';
import { Button } from '../ui/button';
import { RowContent } from './parts';

const MARK = {
  in_progress: <Circle aria-hidden="true" className="fill-current text-activity" strokeWidth={4} />,
  blocked: <Ban aria-hidden="true" className="text-faint" strokeWidth={4} />,
  pending: <Circle aria-hidden="true" className="text-faint" strokeWidth={4} />,
  done: <Check aria-hidden="true" className="text-success" strokeWidth={2.5} />,
};

/** The mark of a state, as in the list of Work: a full circle for what runs, a crossed one for what waits. */
export const TodoMark = ({ status, className = 'size-3' }: Readonly<{ status: TodoStatus; className?: string }>) => (
  <span className={cn('inline-flex shrink-0 items-center justify-center [&>svg]:size-full', className)}>
    {MARK[status]}
  </span>
);

/** The state as it reads now: one that a turn left in progress is open again. */
export const stateNow = (status: TodoStatus, working: boolean): TodoStatus =>
  status === 'in_progress' && !working ? 'pending' : status;

export const againText = (times?: number) =>
  times ? `Opened again ${times === 1 ? 'once' : `${times} times`}` : undefined;

/** Other todos by name; a press opens that one. */
function Others({
  label,
  todos,
  working,
  onTodo,
}: Readonly<{ label: string; todos: readonly Todo[]; working: boolean; onTodo: (id: string) => void }>) {
  if (!todos.length) return null;
  return (
    <div className="flex flex-col gap-1">
      <Text as="p" size="xs" tone="neutral">
        {label}
      </Text>
      <ul aria-label={label} className="flex flex-col gap-1.5 pointer-coarse:gap-4">
        {todos.map((t) => {
          const status = stateNow(t.status, working);
          return (
            <li key={t.id} className="flex items-start gap-2">
              <TodoMark status={status} className="mt-0.75 size-3" />
              <Link onClick={() => onTodo(t.id)}>
                {t.title}
                <span className="sr-only">, {todoWord(status).toLowerCase()}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function TodoContent({
  todo,
  detail,
  working,
  agent,
  message,
  onTodo,
}: Readonly<{
  todo: Todo;
  detail: RowDetail;
  working: boolean;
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
      <Others label="Waits for" todos={waits} working={working} onTodo={onTodo} />
      <Others label="Came after" todos={after} working={working} onTodo={onTodo} />
      <Others label="Then comes" todos={detail.unblocks} working={working} onTodo={onTodo} />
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
