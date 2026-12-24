import { ChevronRight, Pin } from 'lucide-react';
import type { ReactNode } from 'react';
import { taskName, type SessionSummary } from '../../api';
import { cn } from '../../lib/cn';
import { childParts, needsYouNow, type threadTree, type ThreadBranch } from '../../lib/tasks';
import type { RowLine } from './rowContent';

type ThreadSections = ReturnType<typeof threadTree>;

/** Draws a Thread's row in its place. */
export type RenderRow = (thread: SessionSummary, line: RowLine) => ReactNode;

/**
 * The Threads as the sidebar lists them. A Thread that started others is the head of a card with them, which its
 * chevron closes; the pinned Threads lie in a tray above the others. Without `fold` (search results, which are a part of
 * the children) a card stays open and says nothing of its progress.
 */
export function ThreadLists({
  sections: { pinned, others },
  label,
  mounted,
  render,
  fold,
  selectedId,
}: Readonly<{
  sections: ThreadSections;
  label: string;
  mounted?: ReadonlySet<string>;
  render: RenderRow;
  fold?: {
    closed: (id: string) => boolean;
    toggle: (id: string) => void;
    roving: boolean;
    /** How many settled Threads each Thread started (lib/tasks.ts settledChildren): a card counts them as done. */
    settled: ReadonlyMap<string, number>;
  };
  selectedId: string | null;
}>) {
  const branch = (place: 'list' | 'pinned') =>
    function Branch({ thread, children }: ThreadBranch) {
      if (mounted && !mounted.has(thread.id)) return null;
      if (!children.length) return <li key={thread.id}>{render(thread, { place })}</li>;
      const closed = !!fold?.closed(thread.id);
      const selected = closed && children.some((child) => child.id === selectedId);
      const shown = closed ? [] : mounted ? children.filter((child) => mounted.has(child.id)) : children;
      const title = taskName(thread) || 'New thread';
      const group = fold && {
        parts: childParts(children, fold.settled.get(thread.id)),
        waiting: children.filter((child) => needsYouNow(child)).length,
        closed,
      };
      return (
        <li key={thread.id} data-branch={thread.id} className="my-1.5 rounded-md bg-raised p-1 shadow-raised">
          <div className={cn('relative rounded-sm', selected && 'bg-tint-selected')}>
            {render(thread, { place: 'list', group })}
            {fold && (
              <button
                type="button"
                data-fold=""
                tabIndex={fold.roving ? -1 : 0}
                aria-label={`${closed ? 'Expand' : 'Collapse'} child threads of ${title}`}
                aria-expanded={!closed}
                className="absolute top-3.5 right-1.5 flex size-7 items-center justify-center rounded-sm text-muted hover:bg-fill-hover pointer-coarse:top-1.5 pointer-coarse:right-0 pointer-coarse:size-11"
                onClick={() => fold.toggle(thread.id)}
              >
                <ChevronRight aria-hidden="true" className={cn('size-4', !closed && 'rotate-z-90')} />
              </button>
            )}
          </div>
          {shown.length > 0 && (
            <ul aria-label={`Child threads of ${title}`} className="flex flex-col pt-0.5">
              {shown.map((child) => (
                <li key={child.id}>
                  {render(child, { place: 'child', foreign: child.project_id !== thread.project_id })}
                </li>
              ))}
            </ul>
          )}
        </li>
      );
    };
  return (
    <>
      {pinned.length > 0 && (
        <div className="mb-2.5 rounded-md bg-fill p-1 pt-0">
          <p aria-hidden="true" className="flex h-7 items-center gap-1.5 px-2.5 text-meta font-semibold text-body">
            <Pin className="size-3.5 text-muted" />
            Pinned
          </p>
          <ul aria-label="Pinned threads" className="flex flex-col">
            {pinned.map(branch('pinned'))}
          </ul>
        </div>
      )}
      <ul aria-label={label} className="flex flex-col">
        {others.map(branch('list'))}
      </ul>
    </>
  );
}
