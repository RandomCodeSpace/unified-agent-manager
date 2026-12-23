import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { FileDiff, Maximize2, Minimize2, RefreshCw, X } from 'lucide-react';
import { LIVE, readOnly, type Changes as ChangesData, type SessionSummary } from '../api';
import { cn } from '../lib/cn';
import { useBackCloses } from '../lib/sheetHistory';
import { readJSON, writeJSON } from '../lib/storage';
import { CommentBatch } from './changes/comments';
import { FilesPane } from './changes/filesPane';
import { FileSteps, HeadCounts } from './changes/head';
import { OpenFile } from './changes/openFile';
import { RevertDialog, useRevert } from './changes/revert';
import { useChanges } from './changes/useChanges';
import { useReview } from './changes/useReview';
import { useShownFile, type ChangesPlace, type ChangesTurn } from './changes/useShownFile';
import { Note } from './common';
import { ShipButton } from './ShipDialog';
import { PanelHeader, PanelWidthButton, SidePanel } from './ui/side-panel';
import { Button } from './ui/button';
import { Tip } from './ui/tooltip';

/** Whether Changes hides the changes in white space alone, kept for this browser. */
const WHITESPACE_KEY = 'uam.changes.hideWhitespace';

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
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeRef.current?.focus({ preventScroll: true });
  }, []);

  const list = useChanges({ session, changes, changesError, isDefaultPending, open, active, onChanges });
  const { data, files, reread } = list;
  const review = useReview(session);
  const { viewed, comments } = review;
  const shown = useShownFile({ session, loaded: !!data, files, turn, memory });
  const { listed, at, openFile, toList } = shown;
  useBackCloses(open && !inline && !!toList, () => toList?.());
  const { revertible, revert, revertError, confirm, reverting, revertFile } = useRevert(session, reread);
  const editable = !readOnly(session);
  const [hideWhitespace, setHideWhitespace] = useState(() => readJSON<boolean>(WHITESPACE_KEY, false) === true);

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
        <h2 className="shrink-0 text-title text-ink">Changes</h2>
        {data?.supported ? (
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
          <Button size="icon-md" aria-label="Refresh" className="text-muted" onClick={reread}>
            <RefreshCw />
          </Button>
        </Tip>
        <PanelWidthButton />
        {onExpand && (
          <Button
            size={expanded ? 'md' : 'icon-md'}
            aria-label={expanded ? 'Show beside the thread, Esc' : 'Expand changes'}
            title={expanded ? 'Show beside the thread (Esc)' : 'Expand changes'}
            className="text-muted"
            onClick={() => onExpand(!expanded)}
          >
            {expanded ? (
              <>
                <Minimize2 /> Show beside the thread <kbd className="text-caption">Esc</kbd>
              </>
            ) : (
              <Maximize2 />
            )}
          </Button>
        )}
        <Button
          ref={closeRef}
          size="icon-md"
          aria-label="Close changes"
          title={expanded ? 'Close changes' : 'Close changes (Esc)'}
          className="text-muted"
          onClick={onClose}
        >
          <X />
        </Button>
      </PanelHeader>
      {revertError && (
        <Note tone="error" role="alert" className="shrink-0 px-3 pb-1">
          {revertError}
        </Note>
      )}
      <div className={cn('flex min-h-0 flex-1', !expanded && 'flex-col')}>
        <FilesPane
          list={list}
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
              openFile.path.startsWith(data?.prefix ?? '')
                ? (opener) => onOpenFile(openFile.path.slice(data?.prefix?.length ?? 0), opener)
                : undefined
            }
            comments={comments}
            onComment={editable ? review.addComment : undefined}
            onRemoveComment={review.removeComment}
            // Session tracking does not prove who wrote a file, so only edit-tool changes revert, and only those the service will.
            onRevert={revertible(openFile) ? (hunk) => revert(openFile.path, hunk) : undefined}
            onRevertFile={revertible(openFile) ? () => confirm.ask(openFile) : undefined}
            draftLine={shown.draftLine}
            hideWhitespace={hideWhitespace}
            onHideWhitespace={(hide) => {
              setHideWhitespace(hide);
              writeJSON(WHITESPACE_KEY, hide);
            }}
          />
        )}
      </div>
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
      <RevertDialog confirm={confirm} reverting={reverting} revertFile={revertFile} />
    </SidePanel>
  );
}
