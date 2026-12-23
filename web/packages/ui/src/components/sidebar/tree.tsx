import { ChevronRight, Pin } from 'lucide-react';
import type { ReactNode } from 'react';
import { taskName, type SessionSummary } from '../../api';
import { cn } from '../../lib/cn';
import { isWorkingThread, needsYouNow, type threadTree, type ThreadBranch } from '../../lib/tasks';

type ThreadSections = ReturnType<typeof threadTree>;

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
  render: (thread: SessionSummary, count: number) => ReactNode;
  fold?: { closed: (id: string) => boolean; toggle: (id: string) => void; roving: boolean };
  selectedId: string | null;
}>) {
  const branch = ({ thread, children }: ThreadBranch) => {
    if (mounted && !mounted.has(thread.id)) return null;
    if (!children.length) return <li key={thread.id}>{render(thread, 0)}</li>;
    const closed = fold?.closed(thread.id);
    const selected = closed && children.some((child) => child.id === selectedId);
    const waiting = closed ? children.filter((child) => needsYouNow(child)).length : 0;
    const running = closed ? children.filter(isWorkingThread).length : 0;
    const shown = closed ? [] : mounted ? children.filter((child) => mounted.has(child.id)) : children;
    const title = taskName(thread) || 'New thread';
    return (
      <li key={thread.id} data-branch={thread.id}>
        <div className={cn('flex items-stretch rounded-xs', selected && 'bg-tint-selected')}>
          {fold && (
            <button
              type="button"
              data-fold=""
              tabIndex={fold.roving ? -1 : 0}
              aria-label={`${closed ? 'Expand' : 'Collapse'} child threads of ${title}`}
              aria-expanded={!closed}
              className="relative flex w-6 shrink-0 items-center justify-center rounded-sm text-muted hover:bg-fill-hover pointer-coarse:w-9 pointer-coarse:after:absolute pointer-coarse:after:inset-y-0 pointer-coarse:after:right-0 pointer-coarse:after:-left-2 pointer-coarse:after:content-['']"
              onClick={() => fold.toggle(thread.id)}
            >
              <ChevronRight aria-hidden="true" className={cn('size-4', !closed && 'rotate-z-90')} />
            </button>
          )}
          <div className="min-w-0 flex-1">
            {render(thread, children.length)}
            {(waiting > 0 || running > 0) && (
              <div className="flex flex-wrap gap-x-3 px-2.5 pb-1 text-meta">
                {waiting > 0 && (
                  <span className="font-semibold text-attention">
                    {waiting} {waiting === 1 ? 'needs' : 'need'} you
                  </span>
                )}
                {running > 0 && <span className="text-activity">{running} working</span>}
              </div>
            )}
          </div>
        </div>
        {shown.length > 0 && (
          <ul aria-label={`Child threads of ${title}`} className="ml-3 flex flex-col pointer-coarse:ml-4">
            {shown.map((child) => (
              <li
                key={child.id}
                className="relative pl-5 before:absolute before:inset-y-0 before:left-0 before:border-l before:border-hairline-strong after:absolute after:top-1/2 after:left-0 after:w-4 after:border-b after:border-hairline-strong last:before:bottom-1/2"
              >
                {render(child, 0)}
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
        <>
          <p aria-hidden="true" className="flex h-8 items-center gap-2 px-2.5 text-caption font-semibold text-body">
            <Pin className="size-3.5 text-muted" />
            <span>
              Pinned <span className="font-normal text-muted tabular-nums">{pinned.length}</span>
            </span>
          </p>
          <ul aria-label="Pinned threads" className="mb-2 flex flex-col">
            {pinned.map(branch)}
          </ul>
        </>
      )}
      <ul aria-label={label} className="flex flex-col">
        {others.map(branch)}
      </ul>
    </>
  );
}
