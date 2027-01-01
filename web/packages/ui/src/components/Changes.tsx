import {
  CountFilter,
  DiffCount,
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuSeparator,
  Note,
  PaneFoot,
  Text,
  useBackButton,
  type CodeFilesControl,
} from '@nodaic/ui';
import { ChevronDown, ChevronsDownUp, ChevronsUpDown, ChevronUp, Ellipsis, RefreshCw } from 'lucide-react';
import {
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { useApi } from '../ApiContext';
import { LIVE, readOnly, type Changes as ChangesData, type SessionSummary } from '../api';
import { arrive } from '../lib/arrive';
import { cn } from '../lib/cn';
import { keptMap } from '../lib/kept';
import { markPlace, placeName, type PanelPlace } from '../lib/threadPanel';
import { plural } from '../lib/plural';
import { turnFile } from '../lib/review';
import { readJSON, writeJSON } from '../lib/storage';
import { awayFiles, ChangedLines, inOrder } from './changes/ChangedLines';
import { DiffReader, type ReadDiff } from './changes/diffReader';
import { FileList } from './changes/FileList';
import { parsedDiff } from './changes/shownFile';
import { useReview } from './changes/useReview';
import { RevertDialog, useReverts } from './changes/useReverts';
import { Skeleton, useMedia } from './common';
import { ShipButton } from './ShipDialog';
import { Button } from './ui/button';
import { PanelBar, PanelFrameContext, PanelLine } from './ui/side-panel';
import { Tip } from './ui/tooltip';

/** What Changes opens on: a turn's edited files (it goes to the first one), or one file and line to comment on (Lens). */
export interface ChangesTurn {
  files: string[];
  latest: boolean;
  at: number;
  /** A new-side line of the first file whose comment opens. */
  line?: number;
}

/** Whether Changes hides the changes in white space alone, kept for this browser. */
const WHITESPACE_KEY = 'uam.changes.hideWhitespace';
/** Whether a wide Changes shows the old lines beside the new ones, kept for this browser. */
const SIDES_KEY = 'uam.changes.sideBySide';
/** The diffs that are read as Changes opens: more than a window shows. */
const FIRST = 6;

/** The diffs that were read, for the next time Changes opens: the lines are there at once, so the reader's place is too. */
const keptDiffs = keptMap<ReadonlyMap<string, ReadDiff>>(8);

/** The diffs of the files that the reader came to, and the reader that gets them. */
function useDiffs(sessionId: string, files: ChangesData['files'], isRead: boolean) {
  const api = useApi();
  const [reader] = useState(
    () => new DiffReader((path, signal) => api.changeFile(sessionId, 'task', path, signal), keptDiffs.get(sessionId)),
  );
  const [read, setRead] = useState(reader.read);
  useEffect(() => {
    let gone = false;
    const show = () => arrive(() => gone || setRead(reader.read));
    show();
    const end = reader.subscribe(show);
    return () => {
      gone = true;
      end();
      reader.stop();
      // One that failed is read again.
      keptDiffs.set(sessionId, new Map([...reader.read].filter(([, { error }]) => !error)));
    };
  }, [reader, sessionId]);
  useEffect(() => {
    // Until the list is read, it says nothing about the diffs that are here.
    if (!isRead) return;
    reader.list(files);
    reader.need(files.slice(0, FIRST).map((f) => f.path));
  }, [reader, files, isRead]);
  return { reader, read };
}

/** Where a turn's ask, or a comment asked for in the viewer, leads: followed once, when its file is there. */
function useAsk({
  turn,
  files,
  memory,
  onFile,
}: {
  turn: ChangesTurn | null;
  files: ChangesData['files'];
  memory: PanelPlace;
  onFile: (path: string, line?: number) => void;
}) {
  const follow = useEffectEvent(() => {
    if (!turn || memory.turn === turn.at) return;
    const path = turnFile(
      files.map((f) => f.path),
      turn.files,
    );
    if (!path) return;
    markPlace(memory, { turn: turn.at });
    onFile(path, turn.line);
  });
  useEffect(() => follow(), [turn, files]);
}

/** A switch that this browser keeps. */
function useKeptSwitch(key: string, normal: boolean) {
  const [on, setOn] = useState(() => readJSON<unknown>(key, normal) === true);
  const set = (next: boolean) => {
    setOn(next);
    writeJSON(key, next);
  };
  return { on, set };
}

function ChangesMenu({
  hideWhitespace,
  sideBySide,
  lines,
  onRefresh,
}: Readonly<{
  hideWhitespace: ReturnType<typeof useKeptSwitch>;
  sideBySide: ReturnType<typeof useKeptSwitch>;
  lines: RefObject<CodeFilesControl | null>;
  onRefresh: () => void;
}>) {
  return (
    <Menu
      align="end"
      trigger={
        <Button size="icon-md" aria-label="More for Changes" tone="neutral">
          <Ellipsis />
        </Button>
      }
    >
      <MenuCheckboxItem mark="switch" checked={hideWhitespace.on} onCheckedChange={hideWhitespace.set}>
        Hide whitespace changes
      </MenuCheckboxItem>
      <MenuCheckboxItem
        mark="switch"
        checked={sideBySide.on}
        detail="When there is room"
        onCheckedChange={sideBySide.set}
      >
        Old and new side by side
      </MenuCheckboxItem>
      <MenuSeparator />
      <MenuItem icon={<ChevronsDownUp />} onClick={() => lines.current?.foldAll()}>
        Fold all files
      </MenuItem>
      <MenuItem icon={<ChevronsUpDown />} onClick={() => lines.current?.openAll()}>
        Open all files
      </MenuItem>
      <MenuItem icon={<RefreshCw />} onClick={onRefresh}>
        Read again
      </MenuItem>
    </Menu>
  );
}

/** The files that the last turn changed, read when the reader asks for them alone and after each new list; null until then. */
function useTurnFiles(sessionId: string, changes: ChangesData | null, wanted: boolean): ReadonlySet<string> | null {
  const api = useApi();
  const [paths, setPaths] = useState<ReadonlySet<string> | null>(null);
  useEffect(() => {
    if (!wanted || !changes) return;
    const controller = new AbortController();
    api.changes(sessionId, 'turn', controller.signal).then(
      (turn) => setPaths(new Set(turn.files.map((f) => f.path))),
      // All files stay on the screen.
      () => {},
    );
    return () => controller.abort();
  }, [api, sessionId, changes, wanted]);
  return wanted ? paths : null;
}

/**
 * This Thread's changes: every file in one scroll, with Revert and Comment on each part, and the list of the files a press
 * away or, in the full width, beside them. The list is the Thread's own (useChanges), and a diff is read when the reader
 * comes near it.
 */
export function ChangesSheet({
  turn = null,
  evidence,
  session,
  changes,
  changesError,
  inline,
  expanded = false,
  onRefresh,
  onOpenFile,
  memory,
}: Readonly<{
  turn?: ChangesTurn | null;
  /** The checks of the last turn. */
  evidence?: (inFoot: boolean) => ReactNode;
  session: SessionSummary;
  changes: ChangesData | null;
  /** Why the list failed to load; null while it loads or once it has. */
  changesError: string | null;
  /** Beside the conversation, with a tab that says the numbers. */
  inline: boolean;
  expanded?: boolean;
  /** Reads the list again. */
  onRefresh: () => void;
  /** Opens the whole file in the file viewer (Lens). */
  onOpenFile: (path: string, opener: HTMLElement) => void;
  /** Where the reader left the lines. */
  memory: PanelPlace;
}>) {
  const files = useMemo(() => (changes?.supported ? [...changes.files].sort(inOrder) : []), [changes]);
  const editable = !readOnly(session);
  const { reader, read } = useDiffs(session.id, files, !!changes);
  const review = useReview(session);
  const { viewed, comments, drafts } = review;
  const reverts = useReverts(session, onRefresh, files);
  const away = useMemo(
    () => (changes?.supported ? awayFiles(files, editable ? drafts.all : [], comments, reverts.reverted) : []),
    [changes, files, editable, drafts.all, comments, reverts.reverted],
  );
  const hideWhitespace = useKeptSwitch(WHITESPACE_KEY, false);
  const sideBySide = useKeptSwitch(SIDES_KEY, true);
  const [listed, setListed] = useState(false);
  const [only, setOnly] = useState<'turn' | null>(null);
  // The checks are those of the last turn: an older turn's files show without them.
  const checks = !turn || turn.latest ? evidence : undefined;
  const inTurn = changes?.counts?.turn ?? 0;
  /** The last turn changed some of the files, and not all. */
  const canChoose = inTurn > 0 && inTurn < files.length;
  const ofTurn = useTurnFiles(session.id, changes, canChoose && only === 'turn');
  const shown = useMemo(() => (ofTurn ? files.filter((f) => ofTurn.has(f.path)) : files), [files, ofTurn]);
  const [current, setCurrent] = useState<string>();
  const lines = useRef<CodeFilesControl>(null);
  const filesButton = useRef<HTMLButtonElement>(null);
  // On a phone Back goes from the list to the lines, before it closes the panel.
  useBackButton(listed && !inline, () => setListed(false));

  /** The line whose comment opens as soon as its diff is there. */
  const asked = useRef<{ path: string; line: number } | null>(null);
  const goTo = (path: string, line?: number) => {
    setListed(false);
    if (ofTurn && !ofTurn.has(path)) setOnly(null);
    reader.need([path]);
    asked.current = line === undefined ? null : { path, line };
    // The lines come back into the page first.
    requestAnimationFrame(() => lines.current?.goTo(path));
  };
  useAsk({ turn, files, memory, onFile: goTo });
  const openAsked = useEffectEvent(() => {
    const at = asked.current;
    const file = at && read.get(at.path)?.file;
    if (!at || !file) return;
    asked.current = null;
    const text = parsedDiff(file).lines.find((l) => l.side === 'new' && l.line === at.line);
    const isOpen = drafts.all.some((d) => d.path === at.path && d.side === 'new' && d.line === at.line);
    if (text && editable && !isOpen) drafts.open({ ...at, side: 'new', code: text.code });
  });
  // The diff of the file can be here already, or come later.
  useEffect(() => openAsked(), [read, turn]);

  const known = files.every((f) => !f.counts_unknown);
  const [added, removed] = [files.reduce((n, f) => n + f.additions, 0), files.reduce((n, f) => n + f.deletions, 0)];
  const seen = files.filter((f) => viewed(f) === 'viewed').length;
  const loose = files.filter((f) => f.committed !== 'committed').length;
  const narrowBar = useMedia('(max-width: 420px)');
  const total = plural(shown.length, 'file');
  const none = !!changes?.supported && !files.length && !away.length;
  // With nothing of its own the thread has no lines to show, and the other files of its folder have the room.
  const onlyOthers = none && !!changes.others?.length;
  const showList = listed || expanded || onlyOthers;
  let instead: ReactNode;
  if (!changes && !changesError) instead = <Skeleton label="Loading the changes…" rows={6} className="gap-2 p-3" />;
  else if (changes && !changes.supported) instead = <Said>{changes.reason || 'Not available for this thread.'}</Said>;
  else if (none && !onlyOthers) instead = <Said>{NO_FILES}</Said>;
  const list = showList && !instead && changes && (
    <FileList
      changes={changes}
      files={shown}
      review={review}
      current={current}
      folders={expanded}
      onOpen={(path) => goTo(path)}
    />
  );
  return (
    <div
      className="@container/changes flex min-h-0 flex-1 flex-col"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !listed || e.defaultPrevented) return;
        e.preventDefault();
        e.stopPropagation();
        setListed(false);
        filesButton.current?.focus();
      }}
      role="presentation"
    >
      <PanelBar>
        <h2 className="sr-only">Changes</h2>
        {!!files.length &&
          (expanded ? (
            <Text as="span" size="s" strong className="ml-2.5">
              {total}
            </Text>
          ) : (
            <Button
              ref={filesButton}
              size="sm"
              aria-expanded={listed}
              title={listed ? 'Show the lines' : 'Show the list of files'}
              onClick={() => setListed(!listed)}
            >
              {total}
              <ChevronDown />
            </Button>
          ))}
        <Text as="span" size="s" tone="neutral" className="flex min-w-0 flex-1 items-center gap-2 truncate">
          {!inline && known && !!files.length && <DiffCount added={added} removed={removed} />}
          {canChoose && (
            <CountFilter
              label="Show only"
              options={[{ value: 'turn', label: narrowBar ? 'last turn' : 'in the last turn', count: inTurn }]}
              value={only}
              onValueChange={setOnly}
            />
          )}
          {seen > 0 && <span className="truncate @max-[420px]/changes:sr-only">{seen} viewed</span>}
        </Text>
        {files.length > 0 && (
          <>
            <Tip label="Previous change">
              <Button size="icon-md" aria-label="Previous change" tone="neutral" onClick={() => step(-1)}>
                <ChevronUp />
              </Button>
            </Tip>
            <Tip label="Next change">
              <Button size="icon-md" aria-label="Next change" tone="neutral" onClick={() => step(1)}>
                <ChevronDown />
              </Button>
            </Tip>
          </>
        )}
        <ChangesMenu hideWhitespace={hideWhitespace} sideBySide={sideBySide} lines={lines} onRefresh={onRefresh} />
      </PanelBar>
      {changesError && (
        <Note
          role="alert"
          tone="danger"
          className="mx-3 mb-2 shrink-0"
          action={
            <Button size="sm" variant="secondary" onClick={onRefresh}>
              Try again
            </Button>
          }
        >
          {files.length
            ? `These are the changes from before. ${changesError}`
            : `Could not load the changes: ${changesError}`}
        </Note>
      )}
      {changes?.supported && changes.reason && (
        <Note tone="warning" className="mx-3 mb-2 shrink-0">
          {changes.reason.charAt(0).toUpperCase() + changes.reason.slice(1)}.
        </Note>
      )}
      {reverts.error && (
        <Note role="alert" tone="danger" className="mx-3 mb-2 shrink-0">
          {reverts.error}
        </Note>
      )}
      {onlyOthers && <PanelLine>{NO_FILES}</PanelLine>}
      {instead ?? (
        <div className="flex min-h-0 flex-1">
          {list && (
            <div className={cn('flex min-h-0', expanded && !onlyOthers ? 'w-78 shrink-0' : 'min-w-0 flex-1')}>
              {list}
            </div>
          )}
          <div
            className={cn('flex min-h-0 min-w-0 flex-1 flex-col', (onlyOthers || (listed && !expanded)) && 'hidden')}
          >
            <ChangedLines
              files={shown}
              commits={changes?.commits}
              away={ofTurn ? NONE : away}
              read={read}
              reader={reader}
              review={review}
              reverts={reverts}
              hideWhitespace={hideWhitespace.on}
              sideBySide={sideBySide.on}
              editable={editable}
              prefix={changes?.prefix ?? ''}
              onOpenFile={onOpenFile}
              onSeen={setCurrent}
              memory={placeName(memory)}
              control={lines}
            />
          </div>
        </div>
      )}
      {!files.length && checks?.(false)}
      <Foot
        session={session}
        review={review}
        editable={editable}
        loose={loose}
        checks={files.length > 0 && checks?.(true)}
        onRefresh={onRefresh}
      />
      <RevertDialog confirm={reverts.confirm} send={reverts.send} />
    </div>
  );

  function step(by: 1 | -1) {
    setListed(false);
    requestAnimationFrame(() => lines.current?.nextChange(by));
  }
}

const NONE: readonly string[] = [];
const NO_FILES = 'This thread changed no files.';
/** The one line in place of the files. The evidence can stand below it. */
const Said = ({ children }: Readonly<{ children: ReactNode }>) => (
  <div className="flex-1 px-3 py-2 has-[+section]:flex-none">
    <Text tone="neutral">{children}</Text>
  </div>
);

/** What goes out from here: the comments that wait, and the work itself. */
function Foot({
  session,
  review: { comments, sending, sendNote, sendComments },
  editable,
  loose,
  checks,
  onRefresh,
}: Readonly<{
  session: SessionSummary;
  review: ReturnType<typeof useReview>;
  editable: boolean;
  /** How many files are not committed. */
  loose: number;
  /** How the checks of the last turn went. */
  checks: ReactNode;
  onRefresh: () => void;
}>) {
  const n = editable ? comments.length : 0;
  const working = LIVE.includes(session.state);
  const { field } = useContext(PanelFrameContext);
  if (!field && !n && !sendNote && !session.ship_base && !loose && !checks) return null;
  const send = n > 0 && (
    <Tip label={working ? 'Goes out after this turn, as one message.' : 'Goes to the thread as one message.'}>
      <Button variant="secondary" loading={sending} onClick={() => sendComments()}>
        Send {plural(n, 'comment')}
      </Button>
    </Tip>
  );
  return (
    <>
      {sendNote && (
        <Note
          className="mx-3 my-2 shrink-0"
          tone={sendNote.tone === 'error' ? 'danger' : 'neutral'}
          role={sendNote.tone === 'error' ? 'alert' : 'status'}
        >
          {sendNote.text}
        </Note>
      )}
      <PaneFoot fills={!!field} start={field ?? send} note={loose > 0 && `${plural(loose, 'file')} not committed`}>
        {field && send}
        {checks}
        <ShipButton session={session} onUncommitted={(total) => total !== loose && onRefresh()} />
      </PaneFoot>
    </>
  );
}
