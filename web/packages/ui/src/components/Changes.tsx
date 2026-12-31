import { useBackButton } from '@nodaic/ui';
import { useMemo, useState, type ReactNode } from 'react';
import { FileDiff, RefreshCw } from 'lucide-react';
import { LIVE, readOnly, type Changes as ChangesData, type SessionSummary } from '../api';
import { cn } from '../lib/cn';
import type { PanelPlace } from '../lib/panelTabs';
import { readJSON, writeJSON } from '../lib/storage';
import { CommentBatch } from './changes/comments';
import { AwayFile } from './changes/fileView';
import { FilesPane } from './changes/filesPane';
import { FileSteps, HeadCounts } from './changes/head';
import { splitPath } from './changes/fileFacts';
import { OpenFile } from './changes/openFile';
import { RevertDialog, useRevert } from './changes/revert';
import { useReview } from './changes/useReview';
import { useShownFile, type ChangesTurn } from './changes/useShownFile';
import { Note } from './common';
import { ShipButton } from './ShipDialog';
import { PanelHeader } from './ui/side-panel';
import { Button } from './ui/button';
import { Tip } from './ui/tooltip';

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Whether Changes hides the changes in white space alone, kept for this browser. */
const WHITESPACE_KEY = 'uam.changes.hideWhitespace';

/**
 * This Thread's changes as a list of files by folder, one row each; a file opens in the list's place with its diff,
 * Revert and Comment on every change, and Previous and Next to step through the rest. The list is the Thread's own
 * (useChanges), and an open file reads its diff again only when its digest moves.
 */
export function ChangesSheet({
  turn = null,
  evidence,
  session,
  changes,
  changesError,
  inline,
  expanded = false,
  open,
  onRefresh,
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
  inline: boolean;
  expanded?: boolean;
  /** Whether it is in front. */
  open: boolean;
  /** Reads the list again. */
  onRefresh: () => void;
  /** Opens the whole file in the file viewer (Lens). */
  onOpenFile: (path: string, opener: HTMLElement) => void;
  /** Where the reader left the list and which file was open; a turn's ask opens its file instead. */
  memory: PanelPlace;
}>) {
  // By folder, then name: the list reads like the tree it came from.
  const files = useMemo(
    () =>
      [...(changes?.supported ? changes.files : [])].sort(
        (a, b) => compare(splitPath(a.path).dir, splitPath(b.path).dir) || compare(a.path, b.path),
      ),
    [changes],
  );
  const review = useReview(session);
  const { viewed, comments, drafts } = review;
  const shown = useShownFile({ session, loaded: !!changes, files, turn, memory });
  const { listed, at, openFile, toList } = shown;
  // On a phone Back goes from the open file to the list, before it closes the panel.
  useBackButton(open && !inline && !!toList, () => toList?.());
  const { revertible, revert, revertError, confirm, revertFile } = useRevert(session, onRefresh);
  const editable = !readOnly(session);
  // The files of unfinished comments can leave the list.
  const away = new Set(
    editable && changes?.supported
      ? drafts.all.map((c) => c.path).filter((path) => !files.some((f) => f.path === path))
      : [],
  );
  const [hideWhitespace, setHideWhitespace] = useState(() => readJSON<boolean>(WHITESPACE_KEY, false) === true);

  return (
    <>
      <PanelHeader
        className="@container/changes gap-1"
        title={
          <>
            <FileDiff aria-hidden="true" className="size-4 shrink-0 text-muted" />
            <h2 className="shrink-0 text-title text-ink">Changes</h2>
          </>
        }
      >
        {changes?.supported ? (
          <HeadCounts
            files={files}
            committedCount={shown.committedCount}
            viewedCount={files.filter((f) => viewed(f) === 'viewed').length}
          />
        ) : (
          <span className="flex-1" />
        )}
        {openFile && listed.length > 1 && <FileSteps at={at} count={listed.length} step={shown.step} />}
        <ShipButton session={session} />
        <Tip label="Refresh">
          <Button size="icon-md" aria-label="Refresh" tone="neutral" onClick={onRefresh}>
            <RefreshCw />
          </Button>
        </Tip>
      </PanelHeader>
      {revertError && (
        <Note tone="error" role="alert" className="mx-3 mb-1 shrink-0">
          {revertError}
        </Note>
      )}
      <div className={cn('flex min-h-0 flex-1', !expanded && 'flex-col')}>
        <FilesPane
          list={{ changes, error: changesError, files, onRefresh }}
          shown={shown}
          review={review}
          expanded={expanded}
          quiet={hideWhitespace}
          // The evidence is the last turn's: an older turn's files show without it.
          evidence={(!turn || turn.latest) && evidence}
        />
        {openFile && (
          <OpenFile
            key={openFile.path}
            sessionId={session.id}
            file={openFile}
            viewed={viewed(openFile)}
            onViewed={(v) => review.toggleViewed(openFile, v)}
            // Files are repository paths; the viewer opens them in the Thread's folder, and nothing outside it.
            onOpenFile={
              openFile.path.startsWith(changes?.prefix ?? '')
                ? (opener) => onOpenFile(openFile.path.slice(changes?.prefix?.length ?? 0), opener)
                : undefined
            }
            comments={comments}
            drafts={drafts}
            onComment={editable ? review.addComment : undefined}
            onRemoveComment={review.removeComment}
            // Session tracking does not prove who wrote a file, so only edit-tool changes revert, and only those the service will.
            onRevert={revertible(openFile) ? revert : undefined}
            onRevertFile={revertible(openFile) ? () => confirm.ask(openFile) : undefined}
            draftLine={shown.draftLine}
            hideWhitespace={hideWhitespace}
            onHideWhitespace={(hide) => {
              setHideWhitespace(hide);
              writeJSON(WHITESPACE_KEY, hide);
            }}
            onAsked={shown.used}
          />
        )}
      </div>
      {away.size > 0 && (
        <div className="flex max-h-1/2 shrink-0 flex-col gap-2 overflow-y-auto px-3 pt-2">
          {[...away].map((path) => (
            <AwayFile key={path} path={path} drafts={drafts} onComment={review.addComment} />
          ))}
        </div>
      )}
      {editable && (comments.length > 0 || review.sendNote) && (
        <CommentBatch
          comments={comments}
          working={LIVE.includes(session.state)}
          sending={review.sending}
          note={review.sendNote}
          onOpen={shown.show}
          onRemove={review.removeComment}
          onSend={review.sendComments}
        />
      )}
      <RevertDialog confirm={confirm} revertFile={revertFile} />
    </>
  );
}
