import { useApi } from '../ApiContext';
import { ChevronDown, ChevronUp, FileDiff, Maximize2, Minimize2, RefreshCw, X } from 'lucide-react';
import {
  Fragment,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { LIVE, describeError, readOnly, type Changes as ChangesData, type SessionSummary } from '../api';
import { cn } from '../lib/cn';
import { LARGE_CHANGE, turnFile, viewState } from '../lib/review';
import { CommentBatch } from './changes/comments';
import { splitPath } from './changes/fileFacts';
import { FileRow, GroupHead, OtherFiles, byFolder } from './changes/files';
import { OpenFile } from './changes/openFile';
import { RevertDialog, useRevert } from './changes/revert';
import { useReview } from './changes/useReview';
import { LineCounts, Note, Skeleton } from './common';
import { PanelHeader, PanelWidthButton, SidePanel } from './ui/side-panel';
import { Button } from './ui/button';
import { Segmented } from './ui/segmented';
import { Tip } from './ui/tooltip';

/** What Changes opens on: a turn's edited files (its first one opened), or one file and line to comment on (Lens). */
export interface ChangesTurn {
  files: string[];
  latest: boolean;
  at: number;
  /** A new-side line of the first file whose comment box opens. */
  line?: number;
}

/** Where the list of Changes was left in a Thread: the next open from the header scrolls back to it. */
export interface ChangesPlace {
  scrollTop: number;
}

/** Scrolls `el` back to `top` while its content grows in over the next frames (diff slices, a late image), until it holds or the reader scrolls. */
export function restoreScroll(el: HTMLElement, top: number): () => void {
  let frame = 0,
    tries = 0,
    last = -1;
  const apply = () => {
    if (last >= 0 && el.scrollTop !== last) return;
    el.scrollTop = top;
    last = el.scrollTop;
    if (last < top && tries++ < 30) frame = requestAnimationFrame(apply);
  };
  apply();
  return () => cancelAnimationFrame(frame);
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * This Thread's changes as a list of files by folder, one row each; a file opens in the list's place with its diff,
 * Revert and Comment on every change, and Previous and Next to step through the rest. The Task's event-driven list
 * seeds it; while open it reads the list again every 5 s, and an open file reads its diff again only when its digest
 * moves.
 */
export function ChangesSheet({
  turn = null,
  evidence,
  session,
  changes,
  changesError,
  isDefaultPending,
  inline,
  expanded = false,
  onExpand,
  open,
  active,
  onChanges,
  onClose,
  onClosed,
  onOpenFile,
  memory,
}: Readonly<{
  /** Open this turn's first edited file; with `line`, open a comment there. */
  turn?: ChangesTurn | null;
  evidence?: ReactNode;
  session: SessionSummary;
  changes: ChangesData | null;
  /** Why the list failed to load; null while it loads or once it has. */
  changesError: string | null;
  /** Read at refresh time so pending Task reads do not need to rerender the panel. */
  isDefaultPending: () => boolean;
  inline: boolean;
  expanded?: boolean;
  onExpand?: (expanded: boolean) => void;
  /** False while the sheet leaves; `onClosed` follows, and the owner unmounts it. */
  open: boolean;
  active: boolean;
  onChanges: (changes: ChangesData) => void;
  onClose: () => void;
  onClosed: () => void;
  /** Opens the whole file in the file viewer (Lens). */
  onOpenFile: (path: string, opener: HTMLElement) => void;
  /** This Thread's last place in the list, written as the sheet leaves; a turn's ask opens its file instead. */
  memory?: RefObject<ChangesPlace | null>;
}>) {
  const api = useApi();
  const [view, setView] = useState<{ sessionId: string; list: ChangesData | null; error: string | null } | null>(null);
  const [tick, setTick] = useState(0);
  const request = useRef<AbortController | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeRef.current?.focus({ preventScroll: true });
  }, []);

  const current = view?.sessionId === session.id ? view : null;
  const data = current?.list ?? changes;
  const error = current ? current.error : changesError;
  // By folder, then name: the list reads like the tree it came from.
  const files = useMemo(
    () =>
      [...(data?.supported ? data.files : [])].sort(
        (a, b) => cmp(splitPath(a.path).dir, splitPath(b.path).dir) || cmp(a.path, b.path),
      ),
    [data],
  );
  const countsKnown = files.every((f) => !f.counts_unknown);
  const adds = files.reduce((n, f) => n + f.additions, 0);
  const committedCount = files.filter((f) => f.committed === 'committed').length;
  // Files whose whole change is committed go below the rest, which still need a look; the filter narrows to one group.
  const [filter, setFilter] = useState<'all' | 'open' | 'committed'>('all');
  const groups = useMemo(() => {
    if (!committedCount) return [{ key: 'all' as const, files }];
    const pending = files.filter((f) => f.committed !== 'committed'),
      done = files.filter((f) => f.committed === 'committed');
    return [
      ...(filter !== 'committed' && pending.length ? [{ key: 'open' as const, files: pending }] : []),
      ...(filter !== 'open' && done.length ? [{ key: 'committed' as const, files: done }] : []),
    ];
  }, [files, committedCount, filter]);
  const listed = useMemo(() => groups.flatMap((g) => g.files), [groups]);
  const dels = files.reduce((n, f) => n + f.deletions, 0);

  const { review, comments, toggleViewed, addComment, removeComment, sending, sendNote, sendComments } =
    useReview(session);
  const viewedCount = files.filter((f) => viewState(review, f) === 'viewed').length;
  const editable = !readOnly(session);
  const working = LIVE.includes(session.state);
  const stop = useEffectEvent(() => {
    request.current?.abort();
    request.current = null;
  });
  const refresh = useEffectEvent(() => {
    if (!open || !active || document.visibilityState !== 'visible' || request.current || isDefaultPending()) return;
    const controller = new AbortController();
    request.current = controller;
    api
      .changes(session.id, 'task', controller.signal)
      .then((list) => {
        if (controller.signal.aborted) return;
        setView({ sessionId: session.id, list, error: null });
        onChanges(list);
      })
      .catch((e: unknown) => {
        if (!controller.signal.aborted) setView({ sessionId: session.id, list: data, error: describeError(e) });
      })
      .finally(() => {
        if (request.current === controller) request.current = null;
      });
  });
  useEffect(() => {
    if (!open || !active) return;
    let timer: number | undefined;
    const schedule = () => {
      timer = window.setInterval(() => {
        refresh();
      }, 5000);
    };
    const visibility = () => {
      window.clearInterval(timer);
      timer = undefined;
      if (document.visibilityState === 'visible') {
        refresh();
        schedule();
      } else stop();
    };
    if (document.visibilityState === 'visible') schedule();
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', visibility);
      stop();
    };
  }, [session.id, open, active]);
  useEffect(() => {
    if (tick) {
      stop();
      refresh();
    }
  }, [tick]);
  const reread = useCallback(() => setTick((t) => t + 1), []);

  // The list stays on top (beside the diff when expanded) and one change is always open under it: the file chosen,
  // else the first listed.
  const [opened, setOpened] = useState<{ id: string; path: string } | null>(null);
  const chosen = opened?.id === session.id ? listed.findIndex((f) => f.path === opened.path) : -1;
  const at = chosen >= 0 ? chosen : listed.length ? 0 : -1;
  const openFile = at >= 0 ? listed[at] : null;
  // A file that left the list is let go: the first listed opens in its place.
  if (opened && (opened.id !== session.id || (data && chosen < 0))) setOpened(null);
  const show = (path: string) => {
    if (!listed.some((f) => f.path === path)) setFilter('all');
    setOpened({ id: session.id, path });
    used();
  };
  // A turn's ask: its first listed file opens.
  const target = turn
    ? turnFile(
        files.map((f) => f.path),
        turn.files,
      )
    : null;
  const [shown, setShown] = useState<{ at: number; path: string } | null>(null);
  // Leaving the file ends the ask: its comment box does not open again on the next visit.
  const used = () => setShown((s) => s && { ...s, path: '' });
  if (turn && target && shown?.at !== turn.at) {
    setShown({ at: turn.at, path: target });
    setFilter('all');
    setOpened({ id: session.id, path: target });
  }
  const body = useRef<HTMLDivElement>(null);
  const [left] = useState(() => (turn ? null : (memory?.current ?? null)));
  const scrolled = useRef(left?.scrollTop ?? 0);
  useEffect(
    () => () => {
      if (memory) memory.current = { scrollTop: scrolled.current };
    },
    [memory],
  );
  const filePath = openFile?.path;
  useLayoutEffect(() => {
    const el = body.current;
    if (el && files.length) return restoreScroll(el, scrolled.current);
  }, [files.length]);
  useLayoutEffect(() => {
    if (filePath) body.current?.querySelector('[aria-current="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [filePath]);
  // At an end of the list a step button reads disabled and keeps its tip and its focus.
  const step = (by: number) => {
    if (listed[at + by]) show(listed[at + by].path);
  };

  const { revertible, revert, revertError, confirm, reverting, revertFile } = useRevert(session, reread);

  return (
    <SidePanel
      id="changes"
      inline={inline}
      expanded={expanded}
      open={open}
      onClose={expanded && onExpand ? () => onExpand(false) : onClose}
      onClosed={onClosed}
      label="Changes"
      focusSheet
    >
      <PanelHeader className="@container/changes gap-1">
        <FileDiff aria-hidden="true" className="size-4 shrink-0 text-muted" />
        <span className="shrink-0 text-title text-ink">Changes</span>
        {data?.supported ? (
          <span className="min-w-0 flex-1 truncate text-caption tabular-nums text-muted">
            {files.length} {files.length === 1 ? 'file' : 'files'}
            {countsKnown && (adds > 0 || dels > 0) && (
              <>
                {' '}
                · <LineCounts additions={adds} deletions={dels} />
              </>
            )}
            {committedCount > 0 && <span className="@max-[520px]/changes:sr-only"> · {committedCount} committed</span>}
            {viewedCount > 0 && (
              <span className="@max-[440px]/changes:sr-only">
                {' '}
                ·{' '}
                <span>
                  {viewedCount} of {files.length} viewed
                </span>
              </span>
            )}
          </span>
        ) : (
          <span className="flex-1" />
        )}
        {openFile && listed.length > 1 && (
          <span className="flex shrink-0 items-center">
            <span className="sr-only">
              {at + 1} of {listed.length}
            </span>
            <Tip label="Previous file">
              <Button
                size="icon-md"
                aria-label="Previous file"
                className="text-muted"
                aria-disabled={at === 0 || undefined}
                onClick={() => step(-1)}
              >
                <ChevronUp />
              </Button>
            </Tip>
            <Tip label="Next file">
              <Button
                size="icon-md"
                aria-label="Next file"
                className="text-muted"
                aria-disabled={at === listed.length - 1 || undefined}
                onClick={() => step(1)}
              >
                <ChevronDown />
              </Button>
            </Tip>
          </span>
        )}
        <Tip label="Refresh">
          <Button size="icon-md" aria-label="Refresh" className="text-muted" onClick={reread}>
            <RefreshCw />
          </Button>
        </Tip>
        <PanelWidthButton />
        {onExpand && (
          <Button
            size={expanded ? 'md' : 'icon-md'}
            aria-label={expanded ? 'Back to thread' : 'Expand changes'}
            title={expanded ? 'Back to thread (Esc)' : 'Expand changes'}
            className="text-muted"
            onClick={() => onExpand(!expanded)}
          >
            {expanded ? (
              <>
                <Minimize2 /> Back to thread <kbd className="text-caption">Esc</kbd>
              </>
            ) : (
              <Maximize2 />
            )}
          </Button>
        )}
        <Button ref={closeRef} size="icon-md" aria-label="Close changes" className="text-muted" onClick={onClose}>
          <X />
        </Button>
      </PanelHeader>
      {revertError && (
        <Note tone="error" role="alert" className="shrink-0 px-3 pb-1">
          {revertError}
        </Note>
      )}
      <div className={cn('flex min-h-0 flex-1', !expanded && 'flex-col')}>
        <div
          className={cn(
            '@container/files flex min-h-0 min-w-0 flex-col',
            !openFile
              ? 'flex-1'
              : expanded
                ? 'w-[28%] min-w-80 bg-rail pt-2'
                : 'max-h-[40%] shrink-0 border-b border-hairline',
          )}
        >
          {/* The evidence is the last turn's: an older turn's files show without it. */}
          {(!turn || turn.latest) && evidence}
          {data?.supported && data.reason && (
            <Note tone="warn" className="shrink-0 px-3 pb-1">
              {data.reason.charAt(0).toUpperCase() + data.reason.slice(1)}.
            </Note>
          )}
          {countsKnown && adds + dels > LARGE_CHANGE && (
            <Note tone="warn" className="shrink-0 px-3 pb-1">
              Large change: {adds + dels} lines. Reviews catch the most under about {LARGE_CHANGE} lines, so go file by
              file and mark each one viewed.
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
                      All{' '}
                      <span className="ml-1 text-muted tabular-nums @max-[420px]/files:sr-only">{files.length}</span>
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
            className="min-h-40 flex-1 overflow-y-auto overflow-x-hidden px-3 pb-3"
            aria-busy={!data && !error ? true : undefined}
            onScroll={(e) => {
              scrolled.current = e.currentTarget.scrollTop;
            }}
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
                No changes attributed to this thread: no file its edit tools touched or its session tracking listed
                still differs from how it was when the thread started.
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
                              viewed={viewState(review, f)}
                              comments={comments.filter((c) => c.path === f.path).length}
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
        {openFile && (
          <OpenFile
            key={openFile.path}
            sessionId={session.id}
            file={openFile}
            viewed={viewState(review, openFile)}
            onViewed={(v) => toggleViewed(openFile, v)}
            // Files are repository paths; the viewer opens them in the Thread's folder, and nothing outside it.
            onOpenFile={
              openFile.path.startsWith(data?.prefix ?? '')
                ? (opener) => onOpenFile(openFile.path.slice(data?.prefix?.length ?? 0), opener)
                : undefined
            }
            comments={comments}
            onComment={editable ? addComment : undefined}
            onRemoveComment={removeComment}
            // Session tracking does not prove who wrote a file, so only edit-tool changes revert, and only those the service will.
            onRevert={revertible(openFile) ? (hunk) => revert(openFile.path, hunk) : undefined}
            onRevertFile={revertible(openFile) ? () => confirm.ask(openFile) : undefined}
            draftLine={
              turn?.line !== undefined && shown?.at === turn.at && shown.path === openFile.path ? turn.line : undefined
            }
          />
        )}
      </div>
      {editable && (comments.length > 0 || sendNote) && (
        <CommentBatch
          comments={comments}
          working={working}
          sending={sending}
          note={sendNote}
          onOpen={show}
          onRemove={removeComment}
          onSend={sendComments}
        />
      )}
      <RevertDialog confirm={confirm} reverting={reverting} revertFile={revertFile} />
    </SidePanel>
  );
}
