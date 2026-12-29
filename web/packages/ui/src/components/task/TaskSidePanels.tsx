import {
  Activity,
  Suspense,
  memo,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { useApi } from '../../ApiContext';
import { describeError, readOnly, type Changes as ChangesData, type Item, type SessionDetail } from '../../api';
import { registerRealWorkdir } from '../../lib/filePaths';
import {
  NO_PANELS,
  PlaceContext,
  bringBack,
  closeTab,
  closeTabs,
  fileKey,
  forgetTab,
  isClosed,
  joinTabs,
  markPlace,
  onlyFront,
  openTab,
  recallTabs,
  rememberTabs,
  setAside,
  showTab,
  type PanelPlace,
  type PanelTab,
} from '../../lib/panelTabs';
import type { OpenPreview, PreviewTarget } from '../../lib/previewContext';
import { sameFacts, sameProps } from '../../lib/sameProps';
import { completedChanges } from '../../lib/transcript';
import { inPanels } from '../../lib/overlays';
import { useChangesSheet } from '../../lib/useChangesSheet';
import type { ChangesTurn } from '../changes/useShownFile';
import { CommandOutputPanel, outputHeading, type CommandOutput } from '../CommandOutput';
import { sameOutsideTranscript } from '../../state/same';
import { IMAGE_FILE, Skeleton } from '../common';
import { Contained } from '../VisualBoundary';
import { PANEL_CLOSE, PanelClose, PanelHeader, SidePanel, TabRow, TakesFocus, focusLost } from '../ui/side-panel';
import { TabStrip, type WorkTab } from './TabStrip';
import { lazyAgain } from '../../lib/lazyAgain';

// The panels load apart from the Thread, each with its first opening.
/** The Changes sheet brings the diff library: it loads with the first sheet opened, or in the idle time after a Task renders. */
const ChangesSheet = lazyAgain(() => import('../Changes').then((m) => ({ default: m.ChangesSheet })));
const ArtifactsPanel = lazyAgain(() => import('../Artifacts').then((m) => ({ default: m.ArtifactsPanel })));
const FilePreview = lazyAgain(() => import('../FilePreview').then((m) => ({ default: m.FilePreview })));

/** The kinds of panel whose code is here: such a one is drawn at once. */
const loaded = new Set<PanelTab['kind']>();

export function useTaskSidePanels({
  session,
  live,
  liveItems,
  active,
  expanded,
  onCover,
  sidePanelInline,
  changesRequest,
  scrollerRef,
}: {
  session: SessionDetail;
  live: boolean;
  liveItems: Item[];
  active: boolean;
  expanded: boolean;
  /** Changes covers the page, or not; as it opens (no value) the window decides. */
  onCover: (cover?: boolean) => void;
  sidePanelInline: boolean;
  changesRequest?: { id: string; at: number } | null;
  scrollerRef: RefObject<HTMLElement | null>;
}) {
  const api = useApi();
  const id = useId();
  const [changes, setChanges] = useState<ChangesData | null>(null);
  const [changesError, setChangesError] = useState<string | null>(null);
  const [changesTick, setChangesTick] = useState(0);
  // A sheet never comes back by itself: it would cover the Thread.
  const [panels, setPanels] = useState(() => (sidePanelInline ? recallTabs(session.id) : NO_PANELS));
  // A window that turns narrow keeps the tab in front as its sheet; one that grows wide has the others again.
  const [wasInline, setWasInline] = useState(sidePanelInline);
  if (wasInline !== sidePanelInline) {
    setWasInline(sidePanelInline);
    setPanels((p) => (sidePanelInline ? joinTabs(p, recallTabs(session.id)) : onlyFront(p)));
  }
  useEffect(() => {
    if (sidePanelInline) rememberTabs(session.id, panels);
    else if (isClosed(panels)) forgetTab(session.id, panels);
  }, [session.id, panels, sidePanelInline]);
  // What is open is drawn anew as the window turns narrow or wide, at the place where the reader is.
  const hold = useEffectEvent(() => {
    for (const { place } of panels.tabs) markPlace(place, { held: place.top > 0 });
  });
  useLayoutEffect(() => hold(), [sidePanelInline]);
  const front = panels.tabs.find((t) => t.key === panels.active);
  const sheetOpen = front?.kind === 'changes';
  const artifactsOpen = front?.kind === 'pages';
  /** An image over the page: it is no panel, so the panels under it stay. */
  const [image, setImage] = useState<{ target: PreviewTarget; opener: HTMLElement | null; open: boolean } | null>(null);
  // Paths written through the folder's real path (symbolic links resolved) name the same files.
  registerRealWorkdir(session.workdir, session.real_workdir);

  const refocus = useCallback(
    (opener: HTMLElement | null) => {
      if (opener?.isConnected) opener.focus({ preventScroll: true });
      else scrollerRef.current?.focus({ preventScroll: true });
    },
    [scrollerRef],
  );
  const openFile = useCallback<OpenPreview>(
    (target, opener) => {
      if (!active) return;
      if (target.image || (target.folder === undefined && IMAGE_FILE.test(target.name)))
        // One known by its name alone is a file, which is asked for as well.
        setImage({
          target: { ...target, image: true, file: target.file ?? !target.image },
          opener: opener ?? null,
          open: true,
        });
      else
        setPanels((p) =>
          openTab(p, { kind: 'file', key: fileKey(target), target, opener: opener ?? null, place: { top: 0 } }),
        );
    },
    [active],
  );
  const closeImage = useCallback(() => {
    setImage((i) => i && { ...i, open: false });
    if (image) refocus(image.opener);
  }, [image, refocus]);
  const dropImage = useCallback(() => setImage(null), []);
  const showPanel = useCallback((key: string) => setPanels((p) => showTab(p, key)), []);
  // A sheet shows alone, so none of the others comes in its place.
  const shut: typeof closeTab = sidePanelInline ? closeTab : closeTabs;
  const closePanel = useCallback((key: string) => setPanels((p) => shut(p, key)), [shut]);
  // Closes the panel, every tab of it, without returning focus to what opened it.
  const closeSidePanels = useCallback(() => setPanels(closeTabs), []);
  // The work column's turn: its tab is in front of theirs.
  const setPanelsAside = useCallback(() => setPanels(setAside), []);
  const bringPanelsBack = useCallback(() => setPanels(bringBack), []);
  /** The tab in front takes the focus, which went with what had it. */
  const focusTab = useCallback(() => setPanels((p) => (p.active === null ? p : { ...p, focus: 'tab' })), []);
  const { remember, giveBack } = useChangesSheet({ open: sheetOpen, by: panels.focus, expanded, onCover });
  const close = useCallback(() => {
    closeSidePanels();
    if (front?.kind === 'changes') giveBack();
    else if (front?.kind === 'file') refocus(inPanels(front.opener) ? null : front.opener);
    // A close from inside the panel lands on the conversation.
    else if (front?.kind === 'output' && document.activeElement?.closest('[data-command-output]')) refocus(null);
  }, [closeSidePanels, giveBack, refocus, front]);

  // The badge count follows turn boundaries, completed file-changing tools and captured turn changes. The open sheet
  // also reports its refreshed default list; a tool completion during a badge read queues another.
  const fetching = useRef(false);
  const again = useRef(false);
  const readFailed = useEffectEvent((e: unknown) => {
    // The open sheet keeps the list it shows, under the error.
    if (!sheetOpen) setChanges(null);
    setChangesError(describeError(e));
  });
  useEffect(() => {
    let mounted = true;
    fetching.current = true;
    api
      .changes(session.id, 'task')
      .then((c) => {
        if (!mounted) return;
        setChanges(c);
        setChangesError(null);
      })
      .catch((e: unknown) => {
        if (mounted) readFailed(e);
      })
      .finally(() => {
        if (!mounted) return;
        fetching.current = false;
        if (again.current) {
          again.current = false;
          setChangesTick((t) => t + 1);
        }
      });
    return () => {
      mounted = false;
    };
  }, [session.id, live, changesTick, api]);
  // A turn's captured changes can land after the read at its boundary, and a shell command changes files with no file tool.
  const captured = (session.turn_timings ?? []).flatMap((timing) => timing.changes?.event_id ?? []);
  const edits = [...liveItems.filter((item) => completedChanges([item]) > 0).map((item) => item.id), ...captured].join(
    '\n',
  );
  const seenEdits = useRef(new Set(edits.split('\n')));
  useEffect(() => {
    const current = new Set(edits.split('\n'));
    const changed = [...current].some((id) => id && !seenEdits.current.has(id));
    seenEdits.current = current;
    if (!changed) return;
    const timer = window.setTimeout(() => {
      if (fetching.current) again.current = true;
      else setChangesTick((t) => t + 1);
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [edits]);

  // The panel before the one in front: inline the last that was drawn stays while the code of that one loads, so that the
  // column keeps its width and the row its tabs, and a sheet until its exit has run. A file gives way to the Changes
  // sheet at once, and every panel to the work column.
  const [shown, setShown] = useState<{ now: string | null; before: string | null; drawn: boolean }>({
    now: panels.active,
    before: null,
    drawn: false,
  });
  if (shown.now !== panels.active) {
    const drawn = !!front && loaded.has(front.kind);
    const atOnce = sidePanelInline ? panels.aside || drawn : sheetOpen && shown.now?.startsWith('file');
    const last = sidePanelInline && !shown.drawn ? shown.before : shown.now;
    setShown({ now: panels.active, before: atOnce ? null : last, drawn });
  }
  const dropBefore = useCallback(
    () => setShown((s) => (s.before === null && s.drawn ? s : { ...s, before: null, drawn: true })),
    [],
  );
  // Once its exit has run, a closed panel lets go of its tabs.
  const dropClosed = useCallback(() => setPanels((p) => (isClosed(p) ? NO_PANELS : p)), []);

  // A turn's "View changes" opens Changes on that turn's edits; the header's button opens it where this Thread left it.
  const [changesTurn, setChangesTurn] = useState<ChangesTurn | null>(null);
  const changesPlace = useRef<PanelPlace>({ top: 0 });
  const place = panels.tabs.find((t) => t.kind === 'changes')?.place;
  useEffect(() => {
    if (place) changesPlace.current = place;
  }, [place]);
  const showChanges = useCallback(
    (turn: ChangesTurn | null) => {
      remember();
      setChangesTurn(turn);
      const place = turn ? { top: 0 } : { ...changesPlace.current };
      setPanels((p) => openTab(p, { kind: 'changes', key: 'changes', place }));
    },
    [remember],
  );
  const openChanges = useCallback(() => showChanges(null), [showChanges]);
  // A fresh request for this Thread (a settle guard's) opens Changes once, also when it arrives as the Thread opens.
  const handledChanges = useRef(0);
  useEffect(() => {
    if (
      !changesRequest ||
      changesRequest.id !== session.id ||
      changesRequest.at === handledChanges.current ||
      Date.now() - changesRequest.at > 5000
    )
      return;
    handledChanges.current = changesRequest.at;
    openChanges();
  }, [changesRequest, session.id, openChanges]);
  const openTurnChanges = useCallback(
    (turn: { files: string[]; latest: boolean; line?: number }) => {
      showChanges({ ...turn, at: Date.now() });
    },
    [showChanges],
  );
  // The work column opens Changes on one of its files, or (no file) on the first.
  const openChangesAt = useCallback(
    (path?: string) => (path ? openTurnChanges({ files: [path], latest: true }) : openChanges()),
    [openChanges, openTurnChanges],
  );
  // A changed file opens whole in the file viewer, its changes marked (Lens).
  const openChangedFile = useCallback(
    (path: string, opener: HTMLElement) => {
      const name = path.slice(path.lastIndexOf('/') + 1);
      openFile({ url: api.viewFileUrl(session.id, path), name, description: path, path, frameable: true }, opener);
    },
    [openFile, api, session.id],
  );

  // Again on what is in front closes it.
  const toggleArtifacts = useCallback(
    () =>
      setPanels((p) =>
        p.active === 'pages' ? shut(p, 'pages') : openTab(p, { kind: 'pages', key: 'pages', place: { top: 0 } }),
      ),
    [shut],
  );
  const showOutput = useCallback(
    (output: CommandOutput) =>
      setPanels((p) =>
        openTab(p, { kind: 'output', key: `output:${outputHeading(output)}`, output, place: { top: 0 } }),
      ),
    [],
  );
  // A primary press on the conversation's empty canvas, outside any popup (a hover tooltip does not count),
  // closes the inline side panels; a control in it, the dock and a press that selects text leave them open.
  // It is judged on pointerdown, before the press can open a popup, and applied on
  // click (capture): closing mid-press would widen the column under the pointer and lose the click, and
  // a click that opens a panel batches after it.
  const conversationPress = useRef(false);
  const onConversationPointerDown = useCallback(
    (e: PointerEvent) => {
      conversationPress.current =
        sidePanelInline &&
        e.button === 0 &&
        e.currentTarget.contains(e.target as Node) &&
        !(e.target as Element).closest('button, a, input, textarea, select, label, [role=button], [aria-expanded]') &&
        !document.querySelector('[data-popup]:not([data-popup="tooltip"]), [data-message-rail][data-pointed]');
    },
    [sidePanelInline],
  );
  const onConversationClick = useCallback(
    (e: MouseEvent) => {
      if (!conversationPress.current || e.detail === 0) return;
      conversationPress.current = false;
      if (!getSelection()?.toString()) closeSidePanels();
    },
    [closeSidePanels],
  );

  // Stable, so the memoized header can take it (Set up git here reads Changes again).
  const refreshChanges = useCallback(() => setChangesTick((t) => t + 1), []);
  const isDefaultPending = useCallback(() => fetching.current, []);

  // Warm the Changes sheet's code once the Task is on screen, so the first View changes opens at once. One that does not
  // come is asked for by that press.
  useEffect(() => {
    const timer = window.setTimeout(() => void import('../Changes').catch(() => {}), 2000);
    return () => window.clearTimeout(timer);
  }, []);

  // A panel open at the conversation's right holds the work column's place.
  const anyOpen = panels.active !== null;
  const anyMounted = panels.tabs.length > 0 && !panels.aside;

  return {
    /** The start of the ids of its panels and tabs. */
    id,
    anyOpen,
    anyMounted,
    dropClosed,
    /** How many wait behind the tab of the work column. */
    waiting: panels.aside ? panels.tabs.length : 0,
    setPanelsAside,
    bringPanelsBack,
    focusTab,
    openChangesAt,
    changes,
    setChanges,
    changesError,
    setChangesError,
    refreshChanges,
    isDefaultPending,
    panels,
    /** The panel that gives way to the one in front, and whether that one is drawn. */
    before: panels.tabs.some((t) => t.key === shown.before) ? shown.before : null,
    drawn: shown.drawn,
    dropBefore,
    showPanel,
    closePanel,
    close,
    openFile,
    image,
    closeImage,
    dropImage,
    artifactsOpen,
    changesTurn,
    openChanges,
    openTurnChanges,
    openChangedFile,
    toggleArtifacts,
    showOutput,
    onConversationPointerDown,
    onConversationClick,
  };
}

export type TaskPanels = ReturnType<typeof useTaskSidePanels>;

/** The id of a panel, which its tab names. */
export const panelId = (id: string, key: string) => `${id}-${encodeURIComponent(key)}`;

/** One open thing. Behind another it keeps what it last drew, at its place, and does nothing: the conversation's steps do not reach it. */
const Panel = memo(
  function Panel({ shown, children }: Readonly<{ shown: boolean; children: ReactNode }>) {
    return <Activity mode={shown ? 'visible' : 'hidden'}>{children}</Activity>;
  },
  (was, is) => !was.shown && !is.shown,
);

/** Beside a panel whose code loads: says that it is drawn. */
function Drawn({ kind, onDrawn }: Readonly<{ kind: PanelTab['kind']; onDrawn: () => void }>) {
  useLayoutEffect(() => {
    loaded.add(kind);
    onDrawn();
  }, [kind, onDrawn]);
  return null;
}

/** In a panel's place while its code loads, when no other panel holds it: the row of tabs and a way to close. */
function LoadingPanel({ onClose }: Readonly<{ onClose: () => void }>) {
  return (
    <SidePanel inline open onClose={onClose} onClosed={() => {}} label="Loading">
      <PanelHeader title={<span className="flex-1" />} end={<PanelClose label="Close panel" onClick={onClose} />} />
      <Skeleton label="Loading the panel…" rows={6} className="gap-2 p-3" />
    </SidePanel>
  );
}

interface TaskSidePanelsProps {
  session: SessionDetail;
  active: boolean;
  expanded: boolean;
  onExpand?: (expanded: boolean) => void;
  sidePanelInline: boolean;
  evidence: ReactNode;
  panels: TaskPanels;
  /** The work column's tab, while it has something to show. */
  work?: WorkTab;
}

/** What is open at the right of a Thread. A streamed step of the conversation does not draw it again. */
export const TaskSidePanels = memo(OpenPanels, (a: Readonly<TaskSidePanelsProps>, b: Readonly<TaskSidePanelsProps>) =>
  sameProps(a, b, { session: sameOutsideTranscript, panels: sameFacts }),
);

function OpenPanels({
  session,
  active,
  expanded,
  onExpand,
  sidePanelInline: inline,
  evidence,
  panels: p,
  work,
}: Readonly<TaskSidePanelsProps>) {
  const { tabs, active: front, aside, seen, focus } = p.panels;
  const { id, before, drawn } = p;
  const root = useRef<HTMLDivElement>(null);
  const tab = useRef<HTMLButtonElement>(null);
  // A closed panel shows until its exit has run.
  const last = front ?? (aside ? undefined : seen.at(-1));
  const hasRow = inline && (tabs.length > 1 || !!work);
  // After the panels' own: the focus is the tab's, or the panel's when the row of tabs has gone. It moves once the
  // panel in front is drawn, unless the reader took it out of the panels meanwhile.
  useEffect(() => {
    if (focus !== 'tab' || !front || before) return;
    const here = document.activeElement;
    if (!focusLost(here) && !root.current?.contains(here)) return;
    const at = tab.current ?? root.current?.querySelector<HTMLElement>(PANEL_CLOSE);
    at?.focus({ preventScroll: true });
  }, [p.panels, focus, front, before, drawn, hasRow]);
  /** A tab's place among the others. Two panels show for a moment, each with its own row. */
  const inRow = (key: string, i: number) => {
    if (!hasRow || !last) return null;
    const rowId = `${id}-${key === last ? 'row' : 'before'}`;
    const row = (key === last || key === before) && (
      <TabStrip
        id={rowId}
        panelId={panelId(id, last)}
        tabs={tabs}
        work={work}
        front={last}
        frontRef={key === last ? tab : undefined}
        changes={p.changes}
        onShow={p.showPanel}
        onClose={p.closePanel}
      />
    );
    return { row, many: tabs.length > 1, panel: panelId(id, key), tab: rowId + (work ? i + 1 : i) };
  };
  const draw = (tab: PanelTab) => {
    // Inline, the one before is still open while the one in front loads.
    const open = tab.key === front || (inline && (front !== null || !!aside));
    const own = { inline, open, onClose: p.close, onClosed: front === null ? p.dropClosed : p.dropBefore };
    switch (tab.kind) {
      case 'changes':
        return (
          <ChangesSheet
            {...own}
            turn={p.changesTurn}
            evidence={evidence}
            session={session}
            changes={p.changes}
            changesError={p.changesError}
            isDefaultPending={p.isDefaultPending}
            expanded={expanded}
            onExpand={onExpand}
            active={active}
            onChanges={(next) => {
              p.setChanges(next);
              p.setChangesError(null);
            }}
            onOpenFile={p.openChangedFile}
            memory={tab.place}
          />
        );
      case 'pages':
        return (
          <ArtifactsPanel
            {...own}
            sessionId={session.id}
            revision={session.artifacts_revision ?? 0}
            onOpen={p.openFile}
          />
        );
      case 'output':
        return <CommandOutputPanel {...own} output={tab.output} />;
      case 'file':
        return (
          <FilePreview
            {...own}
            target={tab.target}
            active={active}
            onCloseImage={() => p.closePanel(tab.key)}
            sessionId={session.id}
            workdir={session.workdir}
            changes={p.changes}
            readOnly={readOnly(session)}
            onChanges={p.openChanges}
            onComment={(path, line) => p.openTurnChanges({ files: [path], latest: false, line })}
            onReverted={p.refreshChanges}
          />
        );
    }
  };
  if (!tabs.length && !p.image) return null;
  return (
    <>
      <div ref={root} data-panels="" className="contents">
        {tabs.map((tab, i) => {
          const shown = tab.key === last || tab.key === before;
          if (!inline && !shown) return null;
          const row = inRow(tab.key, i);
          // What opens first slides in, once it is there.
          const waits = inline && tab.key === front && !before && (row?.many || focus !== 'panel');
          return (
            <Panel key={tab.key} shown={shown}>
              <TabRow value={row}>
                <TakesFocus value={tab.key === front && focus === 'panel'}>
                  <PlaceContext value={tab.place}>
                    <Contained
                      what="This panel"
                      of={tab.key === front}
                      onFail={p.dropBefore}
                      close={{
                        label: tab.kind === 'changes' ? 'Close changes' : 'Close panel',
                        // It has no exit to run.
                        onClose: () => {
                          p.closePanel(tab.key);
                          p.dropClosed();
                        },
                      }}
                    >
                      <Suspense fallback={waits ? <LoadingPanel onClose={p.close} /> : null}>
                        {draw(tab)}
                        {inline && tab.key === front && <Drawn kind={tab.kind} onDrawn={p.dropBefore} />}
                      </Suspense>
                    </Contained>
                  </PlaceContext>
                </TakesFocus>
              </TabRow>
            </Panel>
          );
        })}
      </div>
      {p.image && (
        <Suspense fallback={null}>
          <FilePreview
            target={p.image.target}
            open={p.image.open}
            inline={inline}
            sessionId={session.id}
            workdir={session.workdir}
            onClose={p.closeImage}
            onClosed={p.dropImage}
          />
        </Suspense>
      )}
    </>
  );
}
