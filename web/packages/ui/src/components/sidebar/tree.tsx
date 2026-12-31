import { RowGroup, RowList } from '@nodaic/ui';
import { Pin } from 'lucide-react';
import { memo, type KeyboardEvent, type ReactNode } from 'react';
import { taskName, type SessionSummary } from '../../api';
import { childParts, type threadTree, type ThreadBranch } from '../../lib/tasks';
import type { RowLine } from './rowContent';

type ThreadSections = ReturnType<typeof threadTree>;

/** Left on a child's row goes to the head of its card: the rows of a card have no level for `Row` to go up by. */
function toHead(head: string) {
  return (event: KeyboardEvent<HTMLLIElement>) => {
    const { target, currentTarget } = event;
    if (event.key !== 'ArrowLeft' || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (!(target instanceof HTMLElement) || !target.dataset.taskRow || target.dataset.taskRow === head) return;
    event.preventDefault();
    currentTarget.querySelector<HTMLElement>(`[data-task-row="${CSS.escape(head)}"]`)?.focus();
  };
}

/** Closes the card of a Thread and opens it. */
export interface CardFold {
  onFold: (id: string) => void;
  /** The open Thread is one of the children that the closed card hides. */
  holdsSelected: boolean;
}

/** Draws a Thread's row in its place: a `Row` of Nodaic, which is the item of the list. */
export type RenderRow = (thread: SessionSummary, line: RowLine, fold?: CardFold) => ReactNode;

/**
 * The Threads as the sidebar lists them. A Thread that started others is the head of a card with them, which its
 * arrow closes; the pinned Threads lie in a tray above the others. Without `fold` (search results, which are a part of
 * the children) a card stays open and says nothing of its progress.
 */
export const ThreadLists = memo(function ThreadLists({
  sections: { pinned, others },
  label,
  title,
  mounted,
  render,
  fold,
  selectedId = null,
}: Readonly<{
  sections: ThreadSections;
  label: string;
  /** A heading above the Threads. */ title?: string;
  mounted?: ReadonlySet<string>;
  render: RenderRow;
  fold?: {
    closed: (id: string) => boolean;
    toggle: (id: string) => void;
    /** How many settled Threads each Thread started (lib/tasks.ts settledChildren): a card counts them as done. */
    settled: ReadonlyMap<string, number>;
  };
  /** The open Thread, which a closed card can hide. */
  selectedId?: string | null;
}>) {
  const branch = (place: 'list' | 'pinned') =>
    function Branch({ thread, children }: ThreadBranch) {
      if (mounted && !mounted.has(thread.id)) return null;
      if (!children.length) return render(thread, { place });
      const closed = !!fold?.closed(thread.id);
      const shown = closed ? [] : mounted ? children.filter((child) => mounted.has(child.id)) : children;
      const parts = childParts(children, fold?.settled.get(thread.id));
      // A failed child has its own words.
      const group = fold && { parts, waiting: parts.split('y').length - 1, closed };
      return (
        <RowGroup
          key={thread.id}
          card
          open={!closed}
          label={`Child threads of ${taskName(thread) || 'New thread'}`}
          className="my-1.5"
          data-branch={thread.id}
          onKeyDown={toHead(thread.id)}
          head={
            <>
              {render(
                thread,
                { place: 'list', group },
                fold && {
                  onFold: fold.toggle,
                  holdsSelected: closed && children.some((child) => child.id === selectedId),
                },
              )}
            </>
          }
        >
          {shown.map((child) => render(child, { place: 'child', foreign: child.project_id !== thread.project_id }))}
        </RowGroup>
      );
    };
  return (
    <RowList label={label}>
      {pinned.length > 0 && (
        <RowGroup
          fixed
          card="quiet"
          title="Pinned"
          mark={<Pin aria-hidden="true" className="size-3.5" />}
          className="mb-2.5"
        >
          {pinned.map(branch('pinned'))}
        </RowGroup>
      )}
      {title ? (
        <RowGroup fixed title={title}>
          {others.map(branch('list'))}
        </RowGroup>
      ) : (
        others.map(branch('list'))
      )}
    </RowList>
  );
});
