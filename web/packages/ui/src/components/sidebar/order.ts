import { useEffect, useRef, useState, type RefObject, useMemo } from 'react';
import type { Project, SessionSummary } from '../../api';
import { groupTasks } from '../../lib/tasks';

/** A Task in the list, keyed by its ID. */
export interface ListRow {
  key: string;
  task: SessionSummary;
  project: Project;
}

type TaskGroup = keyof ReturnType<typeof groupTasks>;
type Placement = readonly [group: TaskGroup, order: string];
const samePlacement = (a: Placement | undefined, b: Placement) => a?.[0] === b[0] && a[1] === b[1];

/** How long the list holds its order and automatic shelf moves after the last pointer, key, focus or scroll event in it. */
export const LIST_HOLD_MS = 10_000;

/**
 * The held order with the rows it does not know yet in their own places: the known rows keep their sequence, in the
 * slots they fill in `sorted`. A new Thread or a widened Project scope shows at once without moving the known rows.
 */
export function holdOrder(held: readonly string[], sorted: readonly string[]): string[] {
  const listed = new Set(sorted);
  const known = new Set(held);
  const queue = held.filter((key) => listed.has(key));
  let next = 0;
  return sorted.map((key) => (known.has(key) ? queue[next++] : key));
}

const sameOrder = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((k, i) => k === b[i]);

/**
 * Defer automatic shelf placement and the order by activity: rows always render the latest Task and action
 * eligibility, but they do not move under the pointer. Held changes land together once the list has had no pointer,
 * key, focus or scroll event for LIST_HOLD_MS and the pointer and focus are out of it.
 */
export function useSidebarGroups(rows: ListRow[], list: RefObject<HTMLDivElement | null>) {
  const rowOf = new Map(rows.map((row) => [row.task, row]));
  const desired = new Map<string, Placement>();
  for (const [group, tasks] of Object.entries(groupTasks(rows.map((row) => row.task)))) {
    for (const task of tasks) desired.set(rowOf.get(task)!.key, [group as TaskGroup, task.settled_at ?? '']);
  }
  const [placements, setPlacements] = useState(desired);
  const shown = new Map<string, Placement>();
  for (const row of rows) {
    const target = desired.get(row.key)!;
    const automatic = target[0] === 'settled' && !!row.task.settled_by;
    shown.set(row.key, automatic ? (placements.get(row.key) ?? target) : target);
  }
  // New Tasks, resumed work, explicit stage changes and removed sources take effect in this render.
  const moved =
    shown.size !== placements.size || [...shown].some(([key, value]) => !samePlacement(placements.get(key), value));
  if (moved) setPlacements(shown);
  // A Thread listed twice (a snapshot racing an insert) renders once; holdOrder needs unique keys.
  const sorted = [...new Set(rows.map((row) => row.key))];
  const [order, setOrder] = useState<readonly string[]>(sorted);
  const shownOrder = holdOrder(order, sorted);
  if (!sameOrder(shownOrder, order)) setOrder(shownOrder);
  // Task text/usage updates do not restart the quiet period; only a new placement target does.
  const pending = JSON.stringify({
    changes: [...desired].filter(([key, value]) => !samePlacement(shown.get(key), value)),
    order: sameOrder(shownOrder, sorted) ? null : sorted,
  });
  // When the list was last used, and when the oldest change it holds came in.
  const used = useRef(0);
  const held = useRef(0);
  useEffect(() => {
    const { changes, order: next } = JSON.parse(pending) as { changes: [string, Placement][]; order: string[] | null };
    const node = list.current;
    if ((!changes.length && !next) || !node) {
      held.current = 0;
      return;
    }
    held.current ||= Date.now();
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      clearTimeout(timer);
      const wait = Math.max(used.current, held.current) + LIST_HOLD_MS - Date.now();
      timer = setTimeout(
        () => {
          // A stationary pointer or keyboard focus still owns this list. Leaving it starts a fresh quiet period.
          if (node.matches(':hover') || node.contains(node.ownerDocument.activeElement)) return;
          setPlacements((current) => {
            const placed = new Map(current);
            for (const [key, value] of changes) if (placed.has(key)) placed.set(key, value);
            return placed;
          });
          if (next) setOrder(next);
        },
        Math.max(0, wait),
      );
    };
    const use = () => {
      used.current = Date.now();
      schedule();
    };
    const events = [
      'pointerenter',
      'pointerleave',
      'pointermove',
      'pointerdown',
      'pointerup',
      'focusin',
      'focusout',
      'keydown',
      'scroll',
    ] as const;
    for (const event of events) node.addEventListener(event, use, { passive: true, capture: true });
    schedule();
    return () => {
      clearTimeout(timer);
      for (const event of events) node.removeEventListener(event, use, true);
    };
  }, [pending, list, placements, order]);
  // The same groups while neither the rows nor their places change.
  const placed = moved ? shown : placements;
  const ordered = sameOrder(shownOrder, order) ? order : shownOrder;
  return useMemo(() => {
    const grouped: Record<TaskGroup, ListRow[]> = { active: [], settled: [], archived: [] };
    const byKey = new Map(rows.map((row) => [row.key, row]));
    for (const key of ordered) grouped[placed.get(key)![0]].push(byKey.get(key)!);
    grouped.settled.sort((a, b) => placed.get(b.key)![1].localeCompare(placed.get(a.key)![1]));
    return grouped;
  }, [rows, placed, ordered]);
}
