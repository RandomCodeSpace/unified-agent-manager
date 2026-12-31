import { Text } from '@nodaic/ui';
import { Fragment, type ReactNode } from 'react';
import type { ChangeFile, Changes } from '../../api';
import { cn } from '../../lib/cn';
import { LARGE_CHANGE, written } from '../../lib/review';
import { Note, Skeleton } from '../common';
import { Button } from '../ui/button';
import { Segmented } from '../ui/segmented';
import { totals } from './fileFacts';
import { FileRow, GroupHead, OtherFiles, byFolder } from './files';
import type { useReview } from './useReview';
import type { useShownFile } from './useShownFile';

/** The list of changed files by folder, with what to know before reading it and the choice of all, open or committed files. */
export function FilesPane({
  list: { changes, error, files, onRefresh },
  shown: { filter, setFilter, groups, listed, committedCount, openFile, show, body, keepPlace },
  review: { viewed, comments, drafts, toggleViewed },
  expanded,
  quiet,
  evidence,
}: Readonly<{
  list: { changes: Changes | null; error: string | null; files: ChangeFile[]; onRefresh: () => void };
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
        '@container/files flex min-h-0 flex-col',
        !openFile
          ? 'min-w-0 flex-1'
          : expanded
            ? 'w-[28%] min-w-80 bg-rail pt-2'
            : // In a low window (a page at 200%) the pane scrolls: what does not fit would be drawn over the file.
              'max-h-[40%] min-w-0 shrink-0 overflow-y-auto border-b border-hairline',
      )}
    >
      {evidence}
      {changes?.supported && changes.reason && (
        <Note tone="warn" className="mx-3 mb-1 shrink-0">
          {changes.reason.charAt(0).toUpperCase() + changes.reason.slice(1)}.
        </Note>
      )}
      {countsKnown && adds + dels > LARGE_CHANGE && (
        <Note tone="warn" className="mx-3 mb-1 shrink-0">
          Large change: {adds + dels} lines. Reviews catch the most under about {LARGE_CHANGE} lines, so go file by file
          and mark each one viewed.
        </Note>
      )}
      {committedCount > 0 && (
        <Segmented
          wide
          aria-label="Show files"
          className="mx-3 mb-2 whitespace-nowrap"
          value={filter}
          onValueChange={(v) => setFilter(v as typeof filter)}
          items={[
            {
              value: 'all',
              label: (
                <>
                  All{' '}
                  <Text as="span" tone="neutral" numeric className="ml-1 @max-[420px]/files:sr-only">
                    {files.length}
                  </Text>
                </>
              ),
            },
            {
              value: 'open',
              label: (
                <>
                  Not committed{' '}
                  <Text as="span" tone="neutral" numeric className="ml-1 @max-[420px]/files:sr-only">
                    {files.length - committedCount}
                  </Text>
                </>
              ),
              disabled: files.length === committedCount,
            },
            {
              value: 'committed',
              label: (
                <>
                  Committed{' '}
                  <Text as="span" tone="neutral" numeric className="ml-1 @max-[420px]/files:sr-only">
                    {committedCount}
                  </Text>
                </>
              ),
            },
          ]}
        />
      )}
      <div
        ref={body}
        className={cn('flex-1 overflow-y-auto overflow-x-hidden px-3 pb-3', openFile ? 'min-h-20' : 'min-h-40')}
        aria-busy={!changes && !error ? true : undefined}
        onScroll={keepPlace}
      >
        {error && (
          <Note tone="error" role="alert" className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1">Could not load the changes: {error}</span>
            <Button size="sm" variant="secondary" onClick={onRefresh}>
              Retry
            </Button>
          </Note>
        )}
        {!changes && !error && <Skeleton label="Loading the changes…" rows={3} className="gap-2" />}
        {changes && !changes.supported && <Note>{changes.reason || 'Not available for this thread.'}</Note>}
        {changes?.supported && files.length === 0 && <Note>This thread changed no files.</Note>}
        {listed.length > 0 && (
          <nav aria-label="Changed files" className="-mx-2 flex flex-col gap-2">
            {groups.map((g) => (
              <div key={g.key} className="flex flex-col">
                {g.key !== 'all' && (
                  <GroupHead
                    group={g.key}
                    files={g.files}
                    commits={g.key === 'committed' ? changes?.commits : undefined}
                  />
                )}
                {byFolder(g.files).map((folder) => (
                  <Fragment key={folder.dir}>
                    {folder.dir && (
                      <p
                        className="truncate px-2 pt-1.5 pb-0.5 font-mono text-caption text-muted"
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
                          unfinished={drafts.all.some((c) => c.path === f.path && written(c))}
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
        {changes?.supported && !!changes.others?.length && <OtherFiles files={changes.others} />}
      </div>
    </div>
  );
}
