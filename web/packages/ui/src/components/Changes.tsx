import { useApi } from '../ApiContext';
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  Ellipsis,
  Eye,
  FileDiff,
  GitCommitHorizontal,
  Maximize2,
  MessageSquare,
  MessageSquarePlus,
  Minimize2,
  RefreshCw,
  ShieldAlert,
  Undo2,
  X,
} from 'lucide-react';
import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react';
import { diffWordsWithSpace, parsePatch, structuredPatch, type StructuredPatch } from 'diff';
import {
  LIVE,
  describeError,
  newRequestId,
  readOnly,
  type ChangeFile,
  type Changes as ChangesData,
  type FileDiff as FileDiffData,
  type SessionSummary,
} from '../api';
import { useCopied } from '../lib/clipboard';
import { cn } from '../lib/cn';
import { hunkText } from '../lib/lens';
import {
  LARGE_CHANGE,
  commentsMessage,
  emptyReview,
  fileDigest,
  parseReview,
  reviewKey,
  riskOf,
  serializeReview,
  statusLetter,
  turnFile,
  viewState,
  type Review,
  type ReviewComment,
} from '../lib/review';
import { Highlighted, LineCounts, Note, Skeleton } from './common';
import { lineCountsText } from '../lib/cost';
import { FileIcon } from './FileIcon';
import { PanelHeader, PanelWidthButton, SidePanel } from './ui/side-panel';
import { Button, rowClass } from './ui/button';
import { Checkbox } from './ui/checkbox';
import { AlertDialog, useConfirm } from './ui/dialog';
import { Menu, type ActionItem } from './ui/menu';
import { Segmented } from './ui/segmented';
import { Textarea } from './ui/textarea';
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

function readReview(id: string): Review {
  try {
    return parseReview(localStorage.getItem(reviewKey(id)));
  } catch {
    return emptyReview();
  }
}

function writeReview(id: string, r: Review) {
  try {
    const raw = serializeReview(r);
    if (raw) localStorage.setItem(reviewKey(id), raw);
    else localStorage.removeItem(reviewKey(id));
  } catch {
    // Storage full or unavailable: the review lasts until reload.
  }
}

const splitPath = (p: string) => ({ dir: p.slice(0, p.lastIndexOf('/') + 1), name: p.slice(p.lastIndexOf('/') + 1) });
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Runs of files sharing a folder, in the listing's order. */
function byFolder(files: ChangeFile[]): { dir: string; files: ChangeFile[] }[] {
  const out: { dir: string; files: ChangeFile[] }[] = [];
  for (const f of files) {
    const dir = splitPath(f.path).dir;
    if (out.at(-1)?.dir === dir) out.at(-1)?.files.push(f);
    else out.push({ dir, files: [f] });
  }
  return out;
}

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

  // Viewed marks and line comments, per Task in localStorage; every change writes through.
  const [stored, setStored] = useState(() => ({ id: session.id, review: readReview(session.id) }));
  const review = stored.id === session.id ? stored.review : readReview(session.id);
  // The latest review, for a change that lands later (a comment send resolving): it must not undo marks made meanwhile.
  const latest = useRef(stored);
  const updateReview = useCallback(
    (change: (r: Review) => Review) => {
      const id = session.id;
      const next = change(latest.current.id === id ? latest.current.review : readReview(id));
      writeReview(id, next);
      latest.current = { id, review: next };
      setStored(latest.current);
    },
    [session.id],
  );
  const viewedCount = files.filter((f) => viewState(review, f) === 'viewed').length;
  const toggleViewed = (f: ChangeFile, viewed: boolean) =>
    updateReview((r) => {
      const marks = { ...r.viewed };
      if (viewed) marks[f.path] = fileDigest(f);
      else delete marks[f.path];
      return { ...r, viewed: marks };
    });
  const editable = !readOnly(session);
  const revertible = (f: ChangeFile) => editable && !f.session_tracked && !f.no_revert;
  const comments = review.comments;
  const working = LIVE.includes(session.state);
  const [sending, setSending] = useState(false);
  const [sendNote, setSendNote] = useState<{ tone: 'error' | 'info'; text: string } | null>(null);
  // A retry of the same batch reuses its request ID, so the service never takes it twice.
  const pendingSend = useRef<{ text: string; id: string } | null>(null);
  const sendComments = () => {
    const batch = comments;
    const text = commentsMessage(batch);
    if (pendingSend.current?.text !== text) pendingSend.current = { text, id: newRequestId() };
    setSending(true);
    setSendNote(null);
    // Queue mode sends at once to an idle Task and waits for the end of a running turn.
    api
      .prompt(session.id, text, pendingSend.current.id, 'queue')
      .then((sub) => {
        if (sub.status !== 'accepted' && sub.status !== 'queued') {
          setSendNote({ tone: 'error', text: sub.error || 'The thread did not take the comments.' });
          return;
        }
        pendingSend.current = null;
        const sent = new Set(batch.map((c) => c.id));
        updateReview((r) => ({ ...r, comments: r.comments.filter((c) => !sent.has(c.id)) }));
        setSendNote({
          tone: 'info',
          text:
            sub.status === 'queued' ? 'Comments queued: they go out after this turn.' : 'Comments sent to the thread.',
        });
      })
      .catch((e: unknown) => {
        setSendNote({ tone: 'error', text: `Could not send the comments: ${describeError(e)}` });
      })
      .finally(() => setSending(false));
  };
  const addComment = useCallback(
    (c: Omit<ReviewComment, 'id'>) => {
      setSendNote(null);
      updateReview((r) => ({ ...r, comments: [...r.comments, { ...c, id: newRequestId() }] }));
    },
    [updateReview],
  );
  const removeComment = useCallback(
    (id: string) => updateReview((r) => ({ ...r, comments: r.comments.filter((c) => c.id !== id) })),
    [updateReview],
  );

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

  const confirm = useConfirm<ChangeFile>();
  const [reverting, setReverting] = useState(false);
  const [revertError, setRevertError] = useState<string | null>(null);
  const revert = async (path: string, ...rest: [hunk?: string, digest?: string, oldPath?: string]) => {
    setRevertError(null);
    try {
      await api.revertChange(session.id, path, ...rest);
      reread();
    } catch (e) {
      // The service's refusal often names the file already, as "<path>: why".
      const message = describeError(e);
      setRevertError(message.includes(`${path}:`) ? message : `Could not revert ${path}: ${message}`);
      throw e;
    }
  };
  const revertFile = () => {
    const f = confirm.target;
    if (!f) return;
    setReverting(true);
    (renamedBack(f) ? revert(f.path, undefined, f.digest, f.old_path) : revert(f.path, undefined, f.digest))
      .then(confirm.close, () => confirm.close())
      .finally(() => setReverting(false));
  };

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
      <AlertDialog
        {...confirm.props}
        className="max-w-88"
        title="Revert this file?"
        description={
          confirm.target && renamedBack(confirm.target)
            ? `${confirm.target.old_path} comes back as it was before this thread committed or changed it, and ${confirm.target.path} is deleted. Any other changes made to them are lost too.`
            : confirm.target
              ? `${confirm.target.path} goes back to how it was before this thread ${confirm.target.committed ? 'committed or changed' : 'changed'} it${confirm.target.status === 'untracked' || confirm.target.status === 'added' ? ': the new file is deleted' : ''}. Any other changes made to it are lost too.`
              : undefined
        }
        confirmLabel="Revert file"
        busy={reverting}
        onConfirm={revertFile}
      />
    </SidePanel>
  );
}

/** The folder's other changed files, behind one line: read-only, attributed to no Thread. */
function OtherFiles({ files }: Readonly<{ files: ChangeFile[] }>) {
  const [open, setOpen] = useState(false);
  return (
    <section aria-label="Also changed in this folder" className="-mx-2 mt-3 flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        className={cn(rowClass, 'text-caption text-muted pointer-coarse:min-h-11')}
        onClick={() => setOpen((o) => !o)}
      >
        <ChevronRight
          aria-hidden="true"
          className={cn('size-3.5 shrink-0 transition-transform duration-100', open && 'rotate-90')}
        />
        <span className="min-w-0 flex-1">
          <span className="tabular-nums">{files.length}</span> other changed {files.length === 1 ? 'file' : 'files'} in
          this folder, not by this thread
        </span>
      </button>
      {open && (
        <>
          <Note className="px-2 pb-1">
            Not attributed to this thread: neither its edit tools nor its session tracking list these files.
          </Note>
          <ul className="flex flex-col">
            {files.map((f) => (
              <li key={f.path} className="flex min-h-7 items-center gap-2 px-2 text-ui">
                <FileIcon path={f.path} />
                <span className="min-w-0 flex-1 truncate text-muted" title={f.path}>
                  {f.path}
                </span>
                <span className="shrink-0 text-caption tabular-nums text-muted">{changeCounts(f)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/** A committed rename reverts as a pair: its old path comes back and the new one goes. */
const renamedBack = (f: ChangeFile) => !!f.committed && f.status === 'renamed' && !!f.old_path;

const changeCounts = (f: ChangeFile) =>
  f.binary ? 'binary' : f.counts_unknown ? 'counts unknown' : lineCountsText(f.additions, f.deletions);

const STATUS_TONE: Record<string, string> = {
  A: 'text-success',
  U: 'text-success',
  D: 'text-error',
  M: 'text-warning',
};

/** A file's status as git's letter, in its tone. */
function StatusLetter({ status }: Readonly<{ status: string }>) {
  const letter = statusLetter(status);
  return (
    // A sign, not a word of the row: drawn by the style, so the row's text is its name's.
    <span
      aria-hidden="true"
      title={status}
      data-letter={letter}
      className={cn(
        'w-3 shrink-0 text-center font-mono text-code-sm font-semibold before:content-[attr(data-letter)]',
        STATUS_TONE[letter] ?? 'text-muted',
      )}
    />
  );
}

/** What a file's line counts say, or why it has none. */
function Counts({ file: f }: Readonly<{ file: ChangeFile }>) {
  if (f.binary || f.counts_unknown)
    return <span className="shrink-0 text-caption text-muted">{f.binary ? 'binary' : '—'}</span>;
  return (
    <span className="shrink-0 text-caption tabular-nums">
      <LineCounts additions={f.additions} deletions={f.deletions} />
    </span>
  );
}

/** One changed file in the list: what happened to it, its name, what to know before opening it, its counts, and Viewed. */
function FileRow({
  file: f,
  current,
  viewed,
  comments,
  onOpen,
  onViewed,
}: Readonly<{
  file: ChangeFile;
  current: boolean;
  viewed: 'viewed' | 'changed' | 'unviewed';
  comments: number;
  onOpen: () => void;
  onViewed: (viewed: boolean) => void;
}>) {
  const risk = riskOf(f.path);
  const notes = [
    f.old_path && `from ${f.old_path}`,
    viewed === 'changed' && 'Changed since viewed',
    f.committed && (f.committed === 'committed' ? 'Committed' : 'Partly committed'),
    f.session_tracked && 'Session tracking',
  ].filter(Boolean);
  // The row's name says all the row shows: the label stands in for its content.
  const label = [
    `Go to ${f.path}`,
    changeCounts(f),
    f.status,
    risk?.label,
    ...notes,
    comments > 0 && `${comments} ${comments === 1 ? 'comment' : 'comments'}`,
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <li className="flex items-center">
      <button
        type="button"
        data-change-file={f.path}
        aria-current={current || undefined}
        aria-label={label}
        title={f.path}
        className={cn(rowClass, 'min-h-8 flex-1 pointer-coarse:min-h-11')}
        onClick={onOpen}
      >
        <StatusLetter status={f.status} />
        <span className={cn('min-w-0 truncate', viewed === 'viewed' ? 'text-muted' : 'font-medium text-ink')}>
          {splitPath(f.path).name}
        </span>
        {risk && (
          <span className="inline-flex shrink-0 items-center gap-1 text-meta text-error" title={risk.detail}>
            <ShieldAlert aria-hidden="true" className="size-3" />
            {risk.label}
          </span>
        )}
        {/* The notes give way before the name does. */}
        <span className="min-w-0 flex-1 shrink-[99] truncate text-meta text-muted">{notes.join(' · ')}</span>
        {comments > 0 && (
          <span className="inline-flex shrink-0 items-center gap-1 text-meta font-medium text-file-link tabular-nums">
            <MessageSquare aria-hidden="true" className="size-3" />
            {comments}
          </span>
        )}
        <Counts file={f} />
      </button>
      <span className="flex size-8 shrink-0 items-center justify-center pointer-coarse:size-11">
        <Checkbox aria-label={`Viewed ${f.path}`} checked={viewed === 'viewed'} onCheckedChange={onViewed} />
      </span>
    </li>
  );
}

/** A group's head: what it holds and its line counts, and for committed files the Thread's commits holding them. */
function GroupHead({
  group,
  files,
  commits,
}: Readonly<{
  group: 'open' | 'committed';
  files: ChangeFile[];
  commits?: { hash: string; subject: string; files: number }[];
}>) {
  const known = files.every((f) => !f.counts_unknown);
  const adds = files.reduce((n, f) => n + f.additions, 0),
    dels = files.reduce((n, f) => n + f.deletions, 0);
  return (
    <div className="flex flex-col gap-1 px-2 pt-1">
      <h3 className="flex items-baseline gap-1.5 text-caption">
        <span className="text-meta font-medium tracking-wide text-muted uppercase">
          {group === 'open' ? 'Not committed' : 'Committed'}
        </span>
        <span className="text-muted tabular-nums">
          {files.length} {files.length === 1 ? 'file' : 'files'}
          {commits?.length ? ` · ${commits.length} ${commits.length === 1 ? 'commit' : 'commits'}` : ''}
          {known && (
            <>
              {' '}
              · <LineCounts additions={adds} deletions={dels} />
            </>
          )}
        </span>
      </h3>
      {commits && commits.length > 0 && (
        <ul className="flex flex-col">
          {commits.map((c) => (
            <li key={c.hash} className="flex items-baseline gap-2 text-caption">
              <code className="shrink-0 font-mono text-code-sm text-muted">{c.hash}</code>
              <span className="min-w-0 flex-1 truncate text-ink" title={c.subject}>
                {c.subject}
              </span>
              <span className="shrink-0 text-muted tabular-nums">
                {c.files} {c.files === 1 ? 'file' : 'files'}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The open file: its path and what to know about it, Viewed and its actions, and its diff with Revert and Comment on each change. */
function OpenFile({
  sessionId,
  file: f,
  viewed,
  onViewed,
  onOpenFile,
  comments,
  onComment,
  onRemoveComment,
  onRevert,
  onRevertFile,
  draftLine,
}: Readonly<{
  sessionId: string;
  file: ChangeFile;
  viewed: 'viewed' | 'changed' | 'unviewed';
  onViewed: (viewed: boolean) => void;
  /** Opens the file in the viewer; unset for a file outside the Thread's folder. */
  onOpenFile?: (opener: HTMLElement) => void;
  comments: ReviewComment[];
  onComment?: (comment: Omit<ReviewComment, 'id'>) => void;
  onRemoveComment: (id: string) => void;
  onRevert?: (hunk: string) => Promise<void>;
  onRevertFile?: () => void;
  draftLine?: number;
}>) {
  const api = useApi();
  const viewedId = useId();
  const [diff, setDiff] = useState<{ key: string; file: FileDiffData | null; error: string | null } | null>(null);
  const key = `${f.path}\n${fileDigest(f)}`;
  // Read again only when the file's digest moves; the last diff stays on screen meanwhile.
  useEffect(() => {
    if (diff?.key === key) return;
    const controller = new AbortController();
    api.changeFile(sessionId, 'task', f.path, controller.signal).then(
      (file) => setDiff({ key, file, error: null }),
      (e: unknown) => {
        if (!controller.signal.aborted) setDiff({ key, file: diff?.file ?? null, error: describeError(e) });
      },
    );
    return () => controller.abort();
  }, [api, sessionId, f.path, key, diff?.key, diff?.file]);
  const [, copy] = useCopied();
  const items: ActionItem[] = [
    { key: 'copy', label: 'Copy path', icon: <Copy />, onSelect: () => copy(f.path) },
    ...(onRevertFile ? [{ key: 'revert', label: 'Revert file…', icon: <Undo2 />, onSelect: onRevertFile }] : []),
    ...(f.session_tracked
      ? [
          {
            key: 'revert',
            label: 'Revert file…',
            icon: <Undo2 />,
            onSelect: () => {},
            disabled: true,
            reason: 'Recorded by session tracking; revert is only offered for edit-tool changes',
          },
        ]
      : f.no_revert
        ? [
            {
              key: 'revert',
              label: 'Revert file…',
              icon: <Undo2 />,
              onSelect: () => {},
              disabled: true,
              reason: 'In no commit and not created by this thread; reverting would remove content it did not write',
            },
          ]
        : []),
  ];
  const risk = riskOf(f.path);
  const { dir, name } = splitPath(f.path);
  const fileComments = useMemo(() => comments.filter((c) => c.path === f.path), [comments, f.path]);
  return (
    <section data-change-file={f.path} aria-label={f.path} className="flex min-h-40 min-w-0 flex-1 flex-col">
      <div className="shrink-0 px-3 py-1.5">
        {/* The list beside it holds the status letter: the head is the name, its counts and what is exceptional. */}
        <div className="flex min-h-8 flex-wrap items-center gap-x-2 text-caption text-muted">
          <p className="min-w-0 text-ui break-all text-muted" translate="no">
            {dir}
            <span className="font-semibold text-ink">{name}</span>
          </p>
          <Counts file={f} />
          {f.old_path && <span className="min-w-0 break-all">{`${f.status} from ${f.old_path}`}</span>}
          {risk && (
            <span className="inline-flex shrink-0 items-center gap-1 text-meta text-error" title={risk.detail}>
              <ShieldAlert aria-hidden="true" className="size-3" />
              {risk.label}
            </span>
          )}
          {viewed === 'changed' && <span className="shrink-0 text-meta text-warning">Changed since viewed</span>}
          {f.committed && (
            <Tip
              label={
                f.committed === 'committed'
                  ? 'All of this change is in commits.'
                  : 'Part of this change is in commits; the rest is not committed yet.'
              }
            >
              <span className="inline-flex shrink-0 items-center gap-1 text-meta text-muted">
                <GitCommitHorizontal aria-hidden="true" className="size-3" />
                {f.committed === 'committed' ? 'Committed' : 'Partly committed'}
              </span>
            </Tip>
          )}
          {f.session_tracked && (
            <Tip label="The provider's session tracking lists this file, so this thread's session saw it change (a shell command, say). No edit tool touched it.">
              <span className="shrink-0 text-meta text-muted">Session tracking</span>
            </Tip>
          )}
          {/* Viewed, Open and the menu wrap as one group, so "⋯" never lands on a line alone. */}
          <div className="ml-auto flex shrink-0 items-center gap-2 pointer-coarse:gap-5">
            <div className="flex shrink-0 items-center gap-1.5 rounded-sm px-1.5 py-1 hover:bg-fill-hover pointer-coarse:min-h-11">
              <Checkbox
                id={viewedId}
                aria-label={`Viewed ${f.path}`}
                checked={viewed === 'viewed'}
                onCheckedChange={onViewed}
              />
              <label htmlFor={viewedId} className="cursor-pointer" aria-hidden="true">
                Viewed
              </label>
            </div>
            {onOpenFile && (
              <Tip label="Open file">
                <Button
                  size="icon-sm"
                  aria-label={`Open ${f.path}`}
                  className="text-muted"
                  disabled={f.status === 'deleted'}
                  onClick={(e) => onOpenFile(e.currentTarget)}
                >
                  <Eye />
                </Button>
              </Tip>
            )}
            <Menu.Root modal={false}>
              <Menu.Trigger
                render={<Button size="icon-sm" aria-label={`Actions for ${f.path}`} className="text-muted" />}
              >
                <Ellipsis />
              </Menu.Trigger>
              <Menu.Content align="end">
                <Menu.Actions items={items} />
              </Menu.Content>
            </Menu.Root>
          </div>
        </div>
      </div>
      <div data-diff-scroller="" className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-3 pb-3">
        <div className="overflow-hidden rounded-md bg-raised shadow-raised">
          <FileView
            path={f.path}
            file={diff?.file ?? null}
            error={diff?.error ?? null}
            bare
            comments={fileComments}
            onComment={onComment}
            onRemoveComment={onRemoveComment}
            onRevert={onRevert}
            draftLine={draftLine}
          />
        </div>
      </div>
    </section>
  );
}

/** The collected line comments and the one action that sends them to the Task as a single message. */
function CommentBatch({
  comments,
  working,
  sending,
  note,
  onOpen,
  onRemove,
  onSend,
}: Readonly<{
  comments: ReviewComment[];
  working: boolean;
  sending: boolean;
  note: { tone: 'error' | 'info'; text: string } | null;
  onOpen: (path: string) => void;
  onRemove: (id: string) => void;
  onSend: () => void;
}>) {
  const n = comments.length;
  return (
    <section aria-label="Review comments" className="shrink-0">
      <div className="fade-rule mx-3" aria-hidden="true" />
      {n > 0 && (
        <ul className="max-h-32 overflow-y-auto overflow-x-hidden px-1 pt-1">
          {comments.map((c) => (
            <li key={c.id} className="flex items-center gap-1 text-caption">
              <button
                type="button"
                className={cn(rowClass, 'block w-auto flex-1 truncate text-caption pointer-coarse:min-h-11')}
                title={c.body}
                onClick={() => onOpen(c.path)}
              >
                <span className="font-mono text-code-sm text-ink">
                  {c.path.split('/').at(-1)}:{c.line}
                </span>{' '}
                {c.body}
              </button>
              <Button
                size="icon-sm"
                aria-label={`Remove comment on ${c.path} line ${c.line}`}
                className="text-muted"
                onClick={() => onRemove(c.id)}
              >
                <X />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2">
        {n > 0 && (
          <span className="min-w-0 flex-1 text-caption text-muted">
            {working ? 'Goes out after this turn, as one message.' : 'Goes to the thread as one message.'}
          </span>
        )}
        {note && (
          <Note tone={note.tone} role={note.tone === 'error' ? 'alert' : 'status'} className="min-w-0 flex-1">
            {note.text}
          </Note>
        )}
        {n > 0 && (
          <Button variant="primary" size="md" loading={sending} onClick={onSend}>
            Send {n} {n === 1 ? 'comment' : 'comments'} to the thread
          </Button>
        )}
      </div>
    </section>
  );
}

/** Where a comment goes: one line on one side of the diff, with its text when the comment was started. */
type Anchor = Pick<ReviewComment, 'line' | 'side' | 'code'>;

/** One file's diff; the file panel's Diff view shows it without review marks or comments. */
export function FileView({
  path,
  file,
  error,
  viewed,
  onViewed,
  comments = [],
  onComment,
  onRemoveComment,
  onRevert,
  bare = false,
  draftLine,
}: Readonly<{
  path: string;
  file: FileDiffData | null;
  error: string | null;
  viewed?: boolean;
  onViewed?: (viewed: boolean) => void;
  comments?: ReviewComment[];
  /** Absent where comments cannot be sent (a settled or archived Task). */
  onComment?: (comment: Omit<ReviewComment, 'id'>) => void;
  onRemoveComment?: (id: string) => void;
  /** Reverts one hunk (its patch text); absent where the Thread cannot change files. */
  onRevert?: (hunk: string) => Promise<void>;
  /** Without its own head: the file card above says which file it is. */
  bare?: boolean;
  /** A new-side line whose comment box opens once the diff is in. */
  draftLine?: number;
}>) {
  const patch = useMemo<StructuredPatch | null | Error>(() => {
    if (!file || file.binary || file.truncated || file.counts_unknown) return null;
    try {
      if (file.patch) return parsePatch(file.patch)[0] ?? null;
      return structuredPatch(file.path, file.path, file.before ?? '', file.after ?? '');
    } catch (e) {
      return e instanceof Error ? e : new Error(String(e));
    }
  }, [file]);
  const [draft, setDraft] = useState<Anchor | null>(null);
  const [asked, setAsked] = useState<number | undefined>(undefined);
  if (draftLine !== asked && patch && !(patch instanceof Error)) {
    setAsked(draftLine);
    const at =
      draftLine === undefined
        ? undefined
        : patch.hunks.flatMap((h) => numberedLines(h)).find((l) => l.side === 'new' && l.line === draftLine);
    if (at) setDraft({ side: at.side, line: at.line, code: at.code });
  }
  const [reverting, setReverting] = useState<number | null>(null);
  // The comment glyph is drawn once (below) and referenced from every line: thousands of inline icons are what makes a long diff slow to mount.
  const glyph = useId();
  // One object per change, so the mounted slices of a long diff are left alone until a comment moves.
  const lines = useMemo<LineNotes>(
    () => ({
      glyph,
      comments,
      draft,
      open: onComment
        ? (anchor) => {
            // A click that ends a text selection is for copying, not commenting.
            if (globalThis.getSelection?.()?.toString()) return;
            setDraft(anchor);
          }
        : undefined,
      save: (body) => {
        if (draft && onComment) onComment({ path, ...draft, body });
        setDraft(null);
      },
      cancel: () => setDraft(null),
      remove: onRemoveComment,
      reverting,
      revert: onRevert
        ? (hi, text) => {
            setReverting(hi);
            onRevert(text)
              .catch(() => {})
              .finally(() => setReverting(null));
          }
        : undefined,
    }),
    [comments, draft, glyph, onComment, onRemoveComment, path, onRevert, reverting],
  );

  const warning = error ? (
    <Note tone="error" role="alert" className="p-3">
      {error}
    </Note>
  ) : null;
  if (!file) return warning ?? <Skeleton label="Loading the diff…" rows={6} className="gap-2 p-3" />;
  if (file.truncated)
    return (
      <>
        {warning}
        <Note className="p-3">The diff exceeded its size limit and is unavailable.</Note>
      </>
    );
  if (file.binary)
    return (
      <>
        {warning}
        <Note className="p-3">Binary file: no textual diff is available.</Note>
      </>
    );
  if (file.counts_unknown)
    return (
      <>
        {warning}
        <Note className="p-3">Line counts and a textual diff are unavailable for this change.</Note>
      </>
    );
  if (patch instanceof Error)
    return (
      <>
        {warning}
        <Note tone="error" className="p-3">
          Could not parse diff: {patch.message}
        </Note>
      </>
    );
  if (!patch || patch.hunks.length === 0) {
    return (
      <>
        {warning}
        <Note className="p-3">
          {file.old_path ? `Renamed from ${file.old_path}: no textual changes.` : `No textual changes in ${path}.`}
        </Note>
      </>
    );
  }

  // The gutter is as wide as the longest line number, so its columns can stay put while a long line scrolls (index.css .diff).
  const digits = Math.max(
    2,
    ...patch.hunks.map((h) => String(Math.max(h.oldStart + h.oldLines, h.newStart + h.newLines)).length),
  );
  return (
    <>
      {warning}
      <div className="diff animate-fade-in" translate="no" style={{ '--num': `${digits}ch` } as CSSProperties}>
        {!bare && (
          <div className="head">
            <span className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate">
                {file.old_path ? `${file.old_path} → ${file.path}` : file.path}
              </span>
              {onViewed && (
                <label
                  htmlFor={`${glyph}-viewed`}
                  className="flex shrink-0 cursor-pointer items-center gap-1.5 font-sans text-caption pointer-coarse:min-h-11"
                >
                  <Checkbox id={`${glyph}-viewed`} checked={!!viewed} onCheckedChange={onViewed} />
                  Viewed
                </label>
              )}
            </span>
            {onComment && <span className="block font-sans text-meta">Select a line to comment on it.</span>}
          </div>
        )}
        {onComment && (
          <svg width="0" height="0" aria-hidden="true" className="absolute">
            <symbol id={glyph} viewBox="0 0 24 24">
              <MessageSquarePlus />
            </symbol>
          </svg>
        )}
        <DiffRows hunks={patch.hunks} notes={lines} />
      </div>
    </>
  );
}

/** Lines per slice: few enough that a slow machine draws one within a frame. */
const SLICE = 50;
/** A row's height, so the scrollbar is about right before a slice is laid out. */
const LINE_PX = 21.25;

/** The lines of a diff [from, to), counting across its hunks, as the part of each hunk they are in; `at` counts to the first of a part. */
function partsOf(hunks: StructuredPatch['hunks'], from: number, to: number) {
  const parts: { h: DiffHunk; hi: number; from: number; to: number; at: number }[] = [];
  let start = 0;
  for (const [hi, h] of hunks.entries()) {
    const end = start + h.lines.length;
    if (end > from && start < to)
      parts.push({
        h,
        hi,
        from: Math.max(from, start) - start,
        to: Math.min(to, end) - start,
        at: Math.max(from, start),
      });
    start = end;
    if (start >= to) break;
  }
  return parts;
}

/** Where the line of a comment is in the diff, counting lines across its hunks; -1 when it is not there. */
function lineIndex(hunks: StructuredPatch['hunks'], at: Pick<Anchor, 'side' | 'line'>): number {
  let start = 0;
  for (const h of hunks) {
    const [first, count] = at.side === 'old' ? [h.oldStart, h.oldLines] : [h.newStart, h.newLines];
    if (at.line >= first && at.line < first + count) {
      // An unchanged line is commented by its new number, so the old side has removed lines alone.
      const [counted, own] = at.side === 'old' ? [' -', '-'] : [' +', ' +'];
      let no = first;
      for (const [i, line] of h.lines.entries()) {
        const sign = line[0] ?? ' ';
        if (!counted.includes(sign)) continue;
        if (no++ === at.line) return own.includes(sign) ? start + i : -1;
      }
    }
    start += h.lines.length;
  }
  return -1;
}

/** An end of the selection, and where it is in the text of a slice not drawn: its line and column there. */
interface SelectionEnd {
  node: Node;
  offset: number;
  text?: { slice: Element; line: number; column: number };
}

/** The selection's anchor and focus, when one of them is in a slice of `box` not drawn: drawing it takes that text away. */
function selectionEnds(box: HTMLElement): SelectionEnd[] | null {
  const s = document.getSelection();
  if (!s?.anchorNode || !s.focusNode) return null;
  const end = (node: Node, offset: number): SelectionEnd => {
    const pre = box.contains(node) && (node instanceof Element ? node : node.parentElement)?.closest('pre');
    if (!pre) return { node, offset };
    const before = document.createRange();
    before.setStart(pre, 0);
    before.setEnd(node, offset);
    const lines = before.toString().split('\n');
    return { node, offset, text: { slice: pre.parentElement!, line: lines.length - 1, column: lines.at(-1)!.length } };
  };
  const ends = [end(s.anchorNode, s.anchorOffset), end(s.focusNode, s.focusOffset)];
  return ends.some((e) => e.text) ? ends : null;
}

/** How far down the window the selection starts. */
const selectionTop = () => document.getSelection()!.getRangeAt(0).getBoundingClientRect().top;

/** Selects the same text again where rows took its place, and holds it where it was in the window: a row is not as high as its text. */
function selectAgain(ends: SelectionEnd[], top: number, scroller: Element | null) {
  if (ends.every((e) => e.node.isConnected)) return;
  const [anchor, focus] = ends.map(({ node, offset, text }): [Node, number] => {
    const cell = !node.isConnected && text?.slice.querySelectorAll('tr > td:last-child')[text.line];
    if (!cell) return [node, offset];
    let left = text.column;
    const texts = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    for (let n = texts.nextNode(); n; n = texts.nextNode()) {
      const { length } = n.textContent!;
      if (left <= length) return [n, left];
      left -= length;
    }
    return [cell, cell.childNodes.length];
  });
  document.getSelection()!.setBaseAndExtent(...anchor, ...focus);
  if (scroller) scroller.scrollTop += selectionTop() - top;
}

/** A slice in use keeps its rows out of view: the selection starts or ends in it, or it has focus. */
const inUse = (slice: Element) => {
  const s = document.getSelection();
  return [document.activeElement, s?.anchorNode, s?.focusNode].some((n) => n && slice.contains(n));
};

/** A scroll within this many ms of a wheel turn, a press or a touch on the diff, or of the scroll before it, is the person's. */
const BY_HAND_MS = 1000;
const ACTS = ['wheel', 'pointerdown', 'touchstart'] as const;

/**
 * The rows of a diff in slices, each a box the browser skips while off screen. Only the slices near the view hold
 * rows; the others hold the same lines as one text, so the whole diff stays there for find in page, a selection, a
 * copy and a screen reader, without the dozen elements that a row takes.
 */
function DiffRows({ hunks, notes }: Readonly<{ hunks: StructuredPatch['hunks']; notes: LineNotes }>) {
  const total = hunks.reduce((n, h) => n + h.lines.length, 0);
  const count = Math.ceil(total / SLICE);
  const box = useRef<HTMLDivElement>(null);
  // The first rows show at once. Where nothing can watch the scroll, all of them are drawn.
  const [near, setNear] = useState<ReadonlySet<number>>(
    () => new Set(typeof IntersectionObserver === 'undefined' ? Array.from({ length: count }, (_, i) => i) : [0]),
  );
  const selected = useRef<{ ends: SelectionEnd[]; top: number } | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const slices = [...el.children] as HTMLElement[];
    const root = el.closest('[data-diff-scroller]');
    // The browser's search bar has the focus while it jumps to a match: rows would take the text it marks there. So in
    // a page without focus, what a jump brings into view stays text, until the focus is back or the person scrolls.
    let byHand = -Infinity;
    let jumped = false;
    const watch = new IntersectionObserver(
      (entries) => {
        const ends = selectionEnds(el);
        selected.current = ends && { ends, top: selectionTop() };
        const view = root?.getBoundingClientRect();
        const came: number[] = [],
          left: number[] = [];
        for (const { target, isIntersecting, boundingClientRect: at } of entries) {
          const slice = target as HTMLElement;
          const index = slices.indexOf(slice);
          if (isIntersecting) {
            slice.style.minHeight = '';
            const found = jumped && !document.hasFocus() && !!view && at.bottom > view.top && at.top < view.bottom;
            if (!found) came.push(index);
          } else if (!inUse(slice)) {
            // Out of view, a slice keeps the height its rows had, so the lines in view stay where they are.
            if (slice.querySelector('table')) slice.style.minHeight = `${at.height}px`;
            left.push(index);
          }
        }
        setNear((old) => new Set([...old, ...came].filter((i) => i < count && !left.includes(i))));
      },
      // One view ahead on both sides, so rows are there before they scroll in.
      { root, rootMargin: '100% 0px' },
    );
    const look = () => {
      jumped = false;
      watch.disconnect();
      for (const slice of slices) watch.observe(slice);
    };
    const act = () => {
      byHand = performance.now();
      if (jumped) look();
    };
    const scroll = () => {
      const now = performance.now();
      if (now - byHand < BY_HAND_MS) byHand = now;
      else jumped = true;
    };
    // The heights kept are of this diff at this width.
    const forget = () => {
      for (const slice of slices) slice.style.minHeight = '';
    };
    let width: number | undefined;
    const sized =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(([{ contentRect }]) => {
            if (width !== undefined && width !== contentRect.width) forget();
            width = contentRect.width;
          });
    look();
    sized?.observe(root ?? el);
    window.addEventListener('focus', look);
    root?.addEventListener('scroll', scroll, { passive: true });
    for (const event of ACTS) root?.addEventListener(event, act, { passive: true });
    return () => {
      watch.disconnect();
      sized?.disconnect();
      forget();
      window.removeEventListener('focus', look);
      root?.removeEventListener('scroll', scroll);
      for (const event of ACTS) root?.removeEventListener(event, act);
    };
  }, [hunks, count]);
  useLayoutEffect(() => {
    if (selected.current)
      selectAgain(selected.current.ends, selected.current.top, box.current!.closest('[data-diff-scroller]'));
    selected.current = null;
  }, [near]);
  const { comments, draft } = notes;
  const written = useMemo(() => (draft ? lineIndex(hunks, draft) : -1), [hunks, draft]);
  const posted = useMemo(() => {
    const at = new Map<number, string[]>();
    for (const c of comments) {
      const i = lineIndex(hunks, c);
      at.set(i, [...(at.get(i) ?? []), c.body]);
    }
    return at;
  }, [hunks, comments]);
  return (
    <div ref={box}>
      {Array.from({ length: count }, (_, i) => (
        <DiffSlice
          key={i}
          hunks={hunks}
          from={i * SLICE}
          to={Math.min((i + 1) * SLICE, total)}
          notes={notes}
          posted={posted}
          // A comment being written keeps its box, and so its slice's rows, wherever the diff is scrolled to.
          drawn={near.has(i) || Math.floor(written / SLICE) === i}
        />
      ))}
    </div>
  );
}

/** The lines [from, to) of the diff: rows when drawn, else their text. A hunk's bar comes with its first line. */
const DiffSlice = memo(function DiffSlice({
  hunks,
  from,
  to,
  notes,
  posted,
  drawn,
}: Readonly<{
  hunks: StructuredPatch['hunks'];
  from: number;
  to: number;
  notes: LineNotes;
  /** The text of the comments on each line, by its place in the diff. */
  posted: ReadonlyMap<number, string[]>;
  drawn: boolean;
}>) {
  const parts = partsOf(hunks, from, to);
  return (
    <div className="slice" style={{ containIntrinsicSize: `auto ${(to - from) * LINE_PX}px` }}>
      {drawn ? (
        <table>
          <tbody>{parts.flatMap((p) => renderHunk(p.h, p.hi, notes, p.from, p.to, false, hunks[p.hi - 1]))}</tbody>
        </table>
      ) : (
        // A line for each row, its comments' too, so find in page and a copy have them, drawn or not.
        <pre>
          {parts
            .flatMap((p) => [
              ...(p.from === 0 ? [hunkTitle(p.h, notes, hunks[p.hi - 1])] : []),
              ...p.h.lines
                .slice(p.from, p.to)
                .flatMap((line, i) => [
                  line,
                  ...(posted.get(p.at + i) ?? []).map((body) => body.replaceAll('\n', ' ')),
                ]),
            ])
            .join('\n')}
        </pre>
      )}
    </div>
  );
});

/** The same diff renderer as Changes, mounted only for an open native edit. */
export function InlinePatch({ path, text }: Readonly<{ path: string; text: string }>) {
  const patch = useMemo(() => {
    try {
      return parsePatch(text)[0] ?? null;
    } catch {
      return null;
    }
  }, [text]);
  const [all, setAll] = useState(false);
  if (!patch || !patch.hunks.length)
    return <p className="text-caption text-muted">This recorded diff has no supported textual hunks.</p>;
  const total = patch.hunks.reduce((n, h) => n + h.lines.length + 1, 0);
  let remaining = all ? Infinity : 400;
  const rows: ReactNode[] = [];
  for (const [index, h] of patch.hunks.entries()) {
    if (remaining <= 0) break;
    const shown = Math.max(0, Math.min(h.lines.length, remaining - 1));
    remaining -= shown + 1;
    rows.push(...renderHunk(h, index, undefined, 0, shown, true));
  }
  const digits = Math.max(
    2,
    ...patch.hunks.map((h) => String(Math.max(h.oldStart + h.oldLines, h.newStart + h.newLines)).length),
  );
  return (
    <div style={{ contentVisibility: 'auto' }}>
      <table className="diff" translate="no" style={{ '--num': `${digits}ch` } as CSSProperties}>
        <caption>{path}</caption>
        <tbody>{rows}</tbody>
      </table>
      {!all && total > 400 && (
        <Button size="sm" variant="subtle" onClick={() => setAll(true)}>
          Show all {total} lines
        </Button>
      )}
    </div>
  );
}

interface LineNotes {
  /** The id of the comment glyph drawn once above the rows. */
  glyph: string;
  comments: ReviewComment[];
  draft: Anchor | null;
  open?: (anchor: Anchor) => void;
  save: (body: string) => void;
  cancel: () => void;
  remove?: (id: string) => void;
  /** Reverts hunk `hi` from its patch text. */
  revert?: (hi: number, text: string) => void;
  /** The hunk whose revert is under way. */
  reverting?: number | null;
}

type DiffHunk = StructuredPatch['hunks'][number];

/** Each line's comment anchor: its new-side number, or its old-side one for a removed line; `changed` for added and removed lines. */
function numberedLines(h: DiffHunk): (Anchor & { changed: boolean })[] {
  let oldNo = h.oldStart,
    newNo = h.newStart;
  return h.lines.flatMap((line): (Anchor & { changed: boolean })[] => {
    const sign = line[0] ?? ' ';
    if (sign === '\\') return [];
    if (sign === '-') return [{ side: 'old', line: oldNo++, code: line.slice(1), changed: true }];
    if (sign === '+') return [{ side: 'new', line: newNo++, code: line.slice(1), changed: true }];
    oldNo++;
    return [{ side: 'new', line: newNo++, code: line.slice(1), changed: false }];
  });
}

/** What a hunk's bar says: the unchanged lines before it, or the lines it covers when there are none; its header where the bar has no actions. */
function hunkTitle(h: DiffHunk, notes?: LineNotes, prev?: DiffHunk): string {
  if (!notes?.revert && !notes?.open) return `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`;
  const skipped = h.oldStart - (prev ? prev.oldStart + prev.oldLines : 1);
  if (skipped > 0) return `${skipped} unchanged ${skipped === 1 ? 'line' : 'lines'}`;
  const [start, count] = h.newLines === 0 ? [h.oldStart, h.oldLines] : [h.newStart, h.newLines];
  return `Lines ${start}–${start + Math.max(0, count - 1)}`;
}

/** Lines longer than this, or runs longer than this many lines, are not compared word by word. */
const WORD_LINE = 400;
const WORD_RUN = 40;

/**
 * The changed words of a hunk's lines [from, to): each run of removed lines is paired line by line with the added lines after it,
 * and each pair compared word by word. Index → the line's text in parts, the changed parts marked.
 */
function changedWords(h: DiffHunk, from: number, to: number): Map<number, { text: string; changed: boolean }[]> {
  const out = new Map<number, { text: string; changed: boolean }[]>();
  for (let i = 0; i < h.lines.length;) {
    if (h.lines[i][0] !== '-') {
      i++;
      continue;
    }
    const dels: number[] = [],
      adds: number[] = [];
    while (i < h.lines.length && h.lines[i][0] === '-') dels.push(i++);
    while (i < h.lines.length && h.lines[i][0] === '+') adds.push(i++);
    if (dels.length > WORD_RUN || adds.length > WORD_RUN) continue;
    if (i <= from) continue;
    if (dels[0] >= to) break;
    for (let k = 0; k < Math.min(dels.length, adds.length); k++) {
      if (![dels[k], adds[k]].some((n) => n >= from && n < to)) continue;
      const before = h.lines[dels[k]].slice(1),
        after = h.lines[adds[k]].slice(1);
      if (before.length > WORD_LINE || after.length > WORD_LINE) continue;
      const parts = diffWordsWithSpace(before, after);
      out.set(
        dels[k],
        parts.filter((p) => !p.added).map((p) => ({ text: p.value, changed: !!p.removed })),
      );
      out.set(
        adds[k],
        parts.filter((p) => !p.removed).map((p) => ({ text: p.value, changed: !!p.added })),
      );
    }
  }
  return out;
}

/** The rows of hunk h's lines [from, to), with the hunk's bar when from is 0: the unchanged lines before it, Comment and Revert. */
function renderHunk(
  h: DiffHunk,
  hi: number,
  notes?: LineNotes,
  from = 0,
  to = h.lines.length,
  highlight = false,
  prev?: DiffHunk,
) {
  let oldNo = h.oldStart;
  let newNo = h.newStart;
  // The numbers the first shown line has, counted over the lines before it.
  for (const line of h.lines.slice(0, from)) {
    const sign = line[0] ?? ' ';
    if (sign === '+') newNo++;
    else if (sign === '-') oldNo++;
    else if (sign !== '\\') {
      oldNo++;
      newNo++;
    }
  }
  const rows: ReactNode[] = [];
  if (from === 0) {
    const first = notes?.open && numberedLines(h).find((l) => l.changed);
    rows.push(
      <tr key={`h${hi}`} className="hunk">
        <td colSpan={3}>
          {notes?.revert || notes?.open ? (
            <span className="sticky left-3 z-[1] flex items-center gap-2 pr-3 font-sans pointer-coarse:py-2">
              <span className="w-0 min-w-0 flex-1 truncate">{hunkTitle(h, notes, prev)}</span>
              {first && (
                <Button
                  size="xs"
                  variant="subtle"
                  onClick={() => notes.open?.({ side: first.side, line: first.line, code: first.code })}
                >
                  <MessageSquarePlus />
                  Comment
                </Button>
              )}
              {notes.revert && (
                <Button
                  size="xs"
                  variant="subtle"
                  loading={notes.reverting === hi}
                  disabled={notes.reverting != null}
                  onClick={() => notes.revert?.(hi, hunkText(h))}
                >
                  <Undo2 />
                  Revert
                </Button>
              )}
            </span>
          ) : (
            <span className="sticky left-3 inline-block">{hunkTitle(h, notes)}</span>
          )}
        </td>
      </tr>,
    );
  }
  const words = highlight || h.lines.length > 2000 ? null : changedWords(h, from, to);
  h.lines.slice(from, to).forEach((line, offset) => {
    const li = from + offset;
    const sign = line[0] ?? ' ';
    const text = line.slice(1);
    let cls = 'ctx';
    let left: number | '' = '';
    let right: number | '' = '';
    if (sign === '+') {
      cls = 'add';
      right = newNo++;
    } else if (sign === '-') {
      cls = 'del';
      left = oldNo++;
    } else if (sign === '\\') {
      cls = 'meta';
    } else {
      left = oldNo++;
      right = newNo++;
    }
    const anchor: Anchor | null =
      right !== ''
        ? { side: 'new', line: right, code: text }
        : left !== ''
          ? { side: 'old', line: left, code: text }
          : null;
    const open = anchor && notes?.open;
    // A phone has room for one number column: the new number, and on a removed line its old one.
    const number = right === '' && left !== '' ? <span className="sm:hidden">{left}</span> : right;
    const label = anchor && `Comment on ${anchor.side === 'old' ? 'removed line' : 'line'} ${anchor.line}`;
    rows.push(
      <tr
        key={`${hi}-${li}`}
        className={cn(cls, open && 'group/row cursor-pointer')}
        onClick={open ? () => open(anchor) : undefined}
      >
        <td className="num max-sm:hidden">{left}</td>
        <td className="num">
          {open ? (
            <button
              type="button"
              aria-label={label ?? undefined}
              className="group/line relative inline-flex min-h-[1lh] w-full items-center justify-end gap-1.5 text-inherit after:absolute after:inset-x-0 after:-inset-y-[3px] after:content-[''] focus-visible:-outline-offset-2"
              onClick={(e) => {
                e.stopPropagation();
                open(anchor);
              }}
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className="size-3 text-file-link opacity-0 max-sm:hidden group-hover/row:opacity-100 group-focus-visible/line:opacity-100"
              >
                <use href={`#${notes.glyph}`} />
              </svg>
              {number}
            </button>
          ) : (
            number
          )}
        </td>
        <td className="code-cell">
          <span className="sign">{highlight ? '' : sign}</span>
          {highlight ? (
            <Highlighted language="diff" code={line} />
          ) : (
            (words?.get(li)?.map((p, i) =>
              p.changed ? (
                // As strong as the line's text allows while keeping 4.5:1 on the mark (theme.test.ts checks both). The
                // tint alone is faint against its line, so an underline in the line's colour marks the word too.
                <mark
                  key={i}
                  className={cn(
                    'rounded-xs text-inherit underline decoration-2 underline-offset-3',
                    sign === '+' ? 'bg-success/6 dark:bg-success/18' : 'bg-error/9 dark:bg-error/21',
                  )}
                >
                  {p.text}
                </mark>
              ) : (
                p.text
              ),
            ) ?? text)
          )}
        </td>
      </tr>,
    );
    if (!anchor || !notes) return;
    for (const c of notes.comments) {
      if (c.side !== anchor.side || c.line !== anchor.line) continue;
      rows.push(
        <tr key={`c-${c.id}`} className="note">
          <td colSpan={3} className="px-2 py-1 font-sans whitespace-normal">
            <div className="ml-6 mr-2 rounded-md bg-raised px-3 py-2 text-caption shadow-raised">
              <p className="whitespace-pre-wrap text-ink">{c.body}</p>
              <p className="mt-1 flex items-center gap-2 text-meta text-muted">
                <span className="flex-1">Your comment · goes out with the batch</span>
                {notes.remove && (
                  <Button size="sm" variant="subtle" onClick={() => notes.remove?.(c.id)}>
                    Remove
                  </Button>
                )}
              </p>
            </div>
          </td>
        </tr>,
      );
    }
    if (notes.draft?.side === anchor.side && notes.draft.line === anchor.line) {
      rows.push(
        <tr key={`d-${hi}-${li}`} className="note">
          <td colSpan={3} className="px-2 py-1 font-sans whitespace-normal">
            <CommentBox label={label ?? 'Comment'} onSave={notes.save} onCancel={notes.cancel} />
          </td>
        </tr>,
      );
    }
  });
  return rows;
}

function CommentBox({
  label,
  onSave,
  onCancel,
}: Readonly<{ label: string; onSave: (body: string) => void; onCancel: () => void }>) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
  }, []);
  const save = () => {
    const body = ref.current?.value.trim() ?? '';
    if (body) onSave(body);
  };
  return (
    <form
      className="ml-6 mr-2 flex flex-col gap-1.5 rounded-md bg-raised p-2 shadow-raised"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <Textarea
        ref={ref}
        rows={3}
        aria-label={label}
        placeholder="What should the agent change here?"
        className="min-h-0 px-2 py-1.5"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            save();
          }
          if (e.key === 'Escape') {
            e.stopPropagation();
            onCancel();
          }
        }}
      />
      <span className="flex items-center justify-end gap-1.5">
        <Button size="sm" variant="subtle" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" type="submit">
          Add comment
        </Button>
      </span>
    </form>
  );
}
