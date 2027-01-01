// The bar of a todo list: one part for each todo, in the order of the states. The row of a thread and the live head of
// the message field show it.

import type { TodoCounts } from '../api';

/** The states of the parts, in their order. */
export const TODO_STATES = [
  { value: 'd', label: 'done', tone: 'success' },
  { value: 'w', label: 'in work', tone: 'work' },
  { value: 'b', label: 'blocked', tone: 'neutral' },
  { value: 'o', label: 'open', free: true },
] as const;

/** One letter for each todo, in the order of the bar. */
export function todoParts({ done = 0, in_progress = 0, blocked = 0, total = 0 }: TodoCounts): string {
  const open = Math.max(0, total - done - in_progress - blocked);
  return 'd'.repeat(done) + 'w'.repeat(in_progress) + 'b'.repeat(blocked) + 'o'.repeat(open);
}
