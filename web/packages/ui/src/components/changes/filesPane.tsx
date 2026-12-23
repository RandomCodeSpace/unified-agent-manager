import { Fragment, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { LARGE_CHANGE } from '../../lib/review';
import { Note, Skeleton } from '../common';
import { Button } from '../ui/button';
import { Segmented } from '../ui/segmented';
import { totals } from './fileFacts';
import { FileRow, GroupHead, OtherFiles, byFolder } from './files';
import type { useChanges } from './useChanges';
import type { useReview } from './useReview';
import type { useShownFile } from './useShownFile';

/** The list of changed files by folder, with what to know before reading it and the choice of all, open or committed files. */
export function FilesPane({
  list: { data, error, files, reread },
  shown: { filter, setFilter, groups, listed, committedCount, openFile, show, body, keepPlace },
  review: { viewed, comments, toggleViewed },
  expanded,
  quiet,
  evidence,
}: Readonly<{
  list: ReturnType<typeof useChanges>;
  shown: ReturnType<typeof useShownFile>;
  review: ReturnType<typeof useReview>;
  expanded: boolean;
  quiet: boolean;
  evidence: ReactNode;
}>) {
  const { countsKnown, adds, dels } = totals(files);
  return (
    <div
      className={cn(
        '@container/files flex min-h-0 min-w-0 flex-col',
        !openFile
          ? 'flex-1'
          : expanded
            ? 'w-[28%] min-w-80 bg-rail pt-2'
            : // In a low window (a page at 200%) the pane scrolls: what does not fit would be drawn over the file.
              'max-h-[40%] shrink-0 overflow-y-auto border-b border-hairline',
      )}
    >
      {evidence}
      {data?.supported && data.reason && (
        <Note tone="warn" className="shrink-0 px-3 pb-1">
          {data.reason.charAt(0).toUpperCase() + data.reason.slice(1)}.
        </Note>
      )}
      {countsKnown && adds + dels > LARGE_CHANGE && (
        <Note tone="warn" className="shrink-0 px-3 pb-1">
          Large change: {adds + dels} lines. Reviews catch the most under about {LARGE_CHANGE} lines, so go file by file
          and mark each one viewed.
        </Note>
      )}
      {committedCount > 0 && (
        <Segmented
          size="sm"
          aria-label="Show files"
          className="mx-3 mb-2 self-start whitespace-nowrap @max-[420px]/files:[&_[role=radio]]:px-1.5"
          value={filter}
          onValueChange={(v) => setFilter(v as typeof filter)}
          items={[
            {
              value: 'all',
              label: (
                <>
                  All <span className="ml-1 text-muted tabular-nums @max-[420px]/files:sr-only">{files.length}</span>
                </>
              ),
            },
            {
              value: 'open',
              label: (
                <>
                  Not committed{' '}
                  <span className="ml-1 text-muted tabular-nums @max-[420px]/files:sr-only">
                    {files.length - committedCount}
                  </span>
                </>
              ),
              disabled: files.length === committedCount,
            },
            {
              value: 'committed',
              label: (
                <>
                  Committed{' '}
                  <span className="ml-1 text-muted tabular-nums @max-[420px]/files:sr-only">{committedCount}</span>
                </>
              ),
            },
          ]}
        />
      )}
      <div
        ref={body}
        className={cn('flex-1 overflow-y-auto overflow-x-hidden px-3 pb-3', openFile ? 'min-h-20' : 'min-h-40')}
        aria-busy={!data && !error ? true : undefined}
        onScroll={keepPlace}
      >
        {error && (
          <Note tone="error" role="alert" className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1">Could not load the changes: {error}</span>
            <Button size="sm" variant="secondary" onClick={reread}>
              Retry
            </Button>
          </Note>
        )}
        {!data && !error && (
          <Skeleton label="Loading the changes…" rows={3} className="gap-2" rowClassName="h-6 w-full" />
        )}
        {data && !data.supported && <Note>{data.reason || 'Not available for this thread.'}</Note>}
        {data?.supported && files.length === 0 && (
          <Note>
            No changes attributed to this thread: no file its edit tools touched or its session tracking listed still
            differs from how it was when the thread started.
          </Note>
        )}
        {listed.length > 0 && (
          <nav aria-label="Changed files" className="-mx-2 flex flex-col gap-2">
            {groups.map((g) => (
              <div key={g.key} className="flex flex-col">
                {g.key !== 'all' && (
                  <GroupHead
                    group={g.key}
                    files={g.files}
                    commits={g.key === 'committed' ? data?.commits : undefined}
                  />
                )}
                {byFolder(g.files).map((folder) => (
                  <Fragment key={folder.dir}>
                    {folder.dir && (
                      <p
                        className="truncate px-2 pt-1.5 pb-0.5 font-mono text-code-sm text-muted"
                        translate="no"
                        title={folder.dir}
                      >
                        {folder.dir}
                      </p>
                    )}
                    <ul className="flex flex-col">
                      {folder.files.map((f) => (
                        <FileRow
                          key={f.path}
                          file={f}
                          current={openFile?.path === f.path}
                          viewed={viewed(f)}
                          comments={comments.filter((c) => c.path === f.path).length}
                          quiet={quiet}
                          onOpen={() => show(f.path)}
                          onViewed={(v) => toggleViewed(f, v)}
                        />
                      ))}
                    </ul>
                  </Fragment>
                ))}
              </div>
            ))}
          </nav>
        )}
        {data?.supported && !!data.others?.length && <OtherFiles files={data.others} />}
      </div>
    </div>
  );
}
