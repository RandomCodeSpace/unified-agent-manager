import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  useEffectEvent,
} from 'react';
import { useApi } from '../../ApiContext';
import {
  describeError,
  readOnly,
  type Changes as ChangesData,
  type Item,
  type Project,
  type SessionDetail,
} from '../../api';
import { registerRealWorkdir } from '../../lib/filePaths';
import { completedChanges } from '../../lib/transcript';
import { useFilePreview } from '../../lib/useFilePreview';
import { specRow } from '../../lib/spec';
import type { ChangesPlace, ChangesTurn } from '../changes/useShownFile';
import { CommandOutputPanel, type CommandOutput } from '../CommandOutput';
import { markNextFeature, useSpec, type SpecControl } from '../spec/useSpec';
import { useTaskActions } from '../taskActions';
import { Contained } from '../VisualBoundary';
import { usePresence } from '../ui/collapse';

// Go to file and the file panel load apart from the Thread: with their first opening, or once an open
// Thread is idle. The module, once here, is rendered directly: it never suspends, so an open never
// waits for React's fallback throttle (about 300 ms) the lazy wrappers incur on their first render.
/** The lazy side panels that have rendered once: a lazy wrapper's first render suspends, to an empty fallback. */
const lazyShown = new Set<'changes' | 'charts' | 'artifacts' | 'spec'>();
/** The Changes sheet brings the diff library: it loads with the first sheet opened, or in the idle time after a Task renders. */
const ChangesSheet = lazy(() =>
  import('../Changes').then((m) => {
    lazyShown.add('changes');
    return { default: m.ChangesSheet };
  }),
);
/** The pinned charts load with their first opening, never with the Task. */
const PinnedChartsPanel = lazy(() =>
  import('../Chart').then((m) => {
    lazyShown.add('charts');
    return { default: m.PinnedChartsPanel };
  }),
);
const ArtifactsPanel = lazy(() =>
  import('../Artifacts').then((m) => {
    lazyShown.add('artifacts');
    return { default: m.ArtifactsPanel };
  }),
);
/** A spec tool's Feature panel loads with its first opening, never with the Task. */
const FeaturePanel = lazy(() =>
  import('../spec/FeaturePanel').then((m) => {
    lazyShown.add('spec');
    return { default: m.FeaturePanel };
  }),
);
const FilePreview = lazy(() => import('../FilePreview').then((m) => ({ default: m.FilePreview })));

export function useTaskSidePanels({
  session,
  project,
  live,
  liveItems,
  historyGeneration,
  active,
  sheetOpen,
  sidePanelInline,
  onSheet,
  changesRequest,
  scrollerRef,
}: {
  session: SessionDetail;
  project: Project | undefined;
  live: boolean;
  liveItems: Item[];
  historyGeneration: number;
  active: boolean;
  sheetOpen: boolean;
  sidePanelInline: boolean;
  onSheet: (open: boolean, restoreFocus?: boolean) => void;
  changesRequest?: { id: string; at: number } | null;
  scrollerRef: RefObject<HTMLElement | null>;
}) {
  const api = useApi();
  const [changes, setChanges] = useState<ChangesData | null>(null);
  const [changesError, setChangesError] = useState<string | null>(null);
  const [changesTick, setChangesTick] = useState(0);
  /** The Project's pinned charts beside the conversation, a right panel like Files. */
  const [chartsOpen, setChartsOpen] = useState(false);
  /** The Thread's published pages beside the conversation, a right panel like the pinned charts. */
  const [artifactsOpen, setArtifactsOpen] = useState(false);
  /** A command's output in its side panel; like the other right panels, it replaces them. */
  const [output, setOutput] = useState<CommandOutput | null>(null);
  /** The spec tool's Feature panel (Spec Kit, OpenSpec), a right panel like the pinned charts. */
  const [specOpen, setSpecOpen] = useState(false);

  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const previewOpened = useCallback(() => {
    setChartsOpen(false);
    setArtifactsOpen(false);
    setSpecOpen(false);
    setOutput(null);
    onSheet(false);
  }, [onSheet]);
  // Paths written through the folder's real path (symbolic links resolved) name the same files.
  registerRealWorkdir(session.workdir, session.real_workdir);
  const preview = useFilePreview(
    session.id,
    `${session.workdir}:${session.epoch}:${historyGeneration}`,
    active,
    previewOpened,
    scrollerRef,
  );
  const closePreview = preview.close;
  useLayoutEffect(() => {
    if (sheetOpen || chartsOpen || artifactsOpen || specOpen || output) closePreview(false);
  }, [sheetOpen, chartsOpen, artifactsOpen, specOpen, output, closePreview]);
  // The Changes sheet can open from outside the header (a settle guard); it replaces the other panels.
  if (sheetOpen && chartsOpen) setChartsOpen(false);
  if (sheetOpen && artifactsOpen) setArtifactsOpen(false);
  if (sheetOpen && output) setOutput(null);
  if (sheetOpen && specOpen) setSpecOpen(false);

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

  // A closing panel stays mounted until its exit has run.
  const sheetPresence = usePresence(sheetOpen);
  const chartsPresence = usePresence(chartsOpen);
  const artifactsPresence = usePresence(artifactsOpen);
  const specPresence = usePresence(specOpen);
  const outputPresence = usePresence(!!output);
  const [lastOutput, setLastOutput] = useState<CommandOutput | null>(null);
  if (output && output !== lastOutput) setLastOutput(output);
  const outputView = output ?? lastOutput;
  // The preview holds its last file through its exit and lets go of it after; the Changes sheet or leaving the Thread ends it at once.
  const previewPresence = usePresence(!!preview.selection);
  const [lastPreview, setLastPreview] = useState(preview.selection);
  if (preview.selection && preview.selection !== lastPreview) setLastPreview(preview.selection);
  const previewView = preview.selection ?? lastPreview;
  const previewClosed = () => {
    previewPresence.onClosed();
    setLastPreview(null);
  };
  if (!preview.selection && lastPreview && (!active || sheetOpen)) previewClosed();
  // Inline, a panel replaced by another leaves at once (no slide-out), so the column takes one width step; not while the incoming one's first render suspends, which would widen the column to full.
  // A closed panel that is still sliding out leaves at once.
  const dropClosed = () => {
    for (const [presence, open] of [
      [sheetPresence, sheetOpen],
      [chartsPresence, chartsOpen],
      [artifactsPresence, artifactsOpen],
      [specPresence, specOpen],
      [outputPresence, !!output],
      [{ mounted: previewPresence.mounted, onClosed: previewClosed }, !!preview.selection],
    ] as const)
      if (presence.mounted && !open) presence.onClosed();
  };
  if (
    sidePanelInline &&
    ((sheetOpen && lazyShown.has('changes')) ||
      (chartsOpen && lazyShown.has('charts')) ||
      (artifactsOpen && lazyShown.has('artifacts')) ||
      (specOpen && lazyShown.has('spec')) ||
      output ||
      preview.selection)
  )
    dropClosed();

  // A turn's "View changes" opens Changes on that turn's edits; the header's button opens it where this Thread left it.
  const [changesTurn, setChangesTurn] = useState<ChangesTurn | null>(null);
  const changesPlace = useRef<ChangesPlace | null>(null);
  const openChanges = useCallback(() => {
    setChangesTurn(null);
    closePreview(false);
    setChartsOpen(false);
    setArtifactsOpen(false);
    setSpecOpen(false);
    setOutput(null);
    onSheet(true);
  }, [onSheet, closePreview]);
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
      openChanges();
      setChangesTurn({ ...turn, at: Date.now() });
    },
    [openChanges],
  );
  // The work column opens Changes on one of its files, or (no file) on the first.
  const openChangesAt = useCallback(
    (path?: string) => (path ? openTurnChanges({ files: [path], latest: true }) : openChanges()),
    [openChanges, openTurnChanges],
  );
  // A changed file opens whole in the file viewer, its changes marked (Lens); it replaces Changes. A file of the
  // Project's specs repo (`specs`, its folder's label) opens from there, named as outside the Thread's folder, with no
  // Lens: Changes does not track it.
  const openChangedFile = useCallback(
    (path: string, opener: HTMLElement, specs?: string) => {
      const name = path.slice(path.lastIndexOf('/') + 1);
      preview.open(
        specs
          ? {
              url: api.viewFileUrl(session.id, path, { specs: true }),
              name,
              description: `${specs}/${path}`,
              badge: 'specs repo',
            }
          : { url: api.viewFileUrl(session.id, path), name, description: path, path, frameable: true },
        opener,
      );
    },
    [preview, api, session.id],
  );

  const toggleCharts = useCallback(() => {
    closePreview(false);
    setOutput(null);
    onSheet(false);
    setArtifactsOpen(false);
    setSpecOpen(false);
    setChartsOpen((open) => !open);
  }, [onSheet, closePreview]);
  const closeCharts = useCallback(() => setChartsOpen(false), []);
  const toggleArtifacts = useCallback(() => {
    closePreview(false);
    setOutput(null);
    onSheet(false);
    setChartsOpen(false);
    setSpecOpen(false);
    setArtifactsOpen((open) => !open);
  }, [onSheet, closePreview]);
  const closeArtifacts = useCallback(() => setArtifactsOpen(false), []);
  const openArtifacts = useCallback(() => {
    if (!artifactsOpen) toggleArtifacts();
  }, [artifactsOpen, toggleArtifacts]);
  const showOutput = useCallback(
    (next: CommandOutput) => {
      // A reply that lands after this Task was left must not close the next Task's Changes (App state).
      if (!alive.current) return;
      closePreview(false);
      setChartsOpen(false);
      setArtifactsOpen(false);
      setSpecOpen(false);
      onSheet(false, false);
      setOutput(next);
    },
    [closePreview, onSheet],
  );
  const closeOutput = useCallback(() => {
    // Esc from the composer leaves focus there; a close from inside the panel lands on the conversation.
    const inside = !!document.activeElement?.closest('[data-command-output]');
    setOutput(null);
    if (inside) scrollerRef.current?.focus({ preventScroll: true });
  }, [scrollerRef]);

  // Closes every right side panel without returning focus to its opener.
  const closeSidePanels = useCallback(() => {
    closePreview(false);
    setChartsOpen(false);
    setArtifactsOpen(false);
    setSpecOpen(false);
    setOutput(null);
    onSheet(false, false);
  }, [closePreview, onSheet]);
  // A primary press on the conversation's empty canvas, outside any popup (a hover tooltip does not count),
  // closes the inline side panels; a control in it, the dock and a press that selects text leave them open.
  // It is judged on pointerdown, before the press can open a popup, and applied on
  // click (capture): closing mid-press would widen the column under the pointer and lose the click, and
  // a click that opens a panel batches after it.
  const conversationPress = useRef(false);
  const onConversationPointerDown = (e: PointerEvent) => {
    conversationPress.current =
      sidePanelInline &&
      e.button === 0 &&
      e.currentTarget.contains(e.target as Node) &&
      !(e.target as Element).closest('button, a, input, textarea, select, label, [role=button], [aria-expanded]') &&
      !document.querySelector('[data-popup]:not([data-popup="tooltip"])');
  };
  const onConversationClick = (e: MouseEvent) => {
    if (!conversationPress.current || e.detail === 0) return;
    conversationPress.current = false;
    if (!getSelection()?.toString()) closeSidePanels();
  };

  // Stable, so the memoized header can take it (Set up git here reads Changes again).
  const refreshChanges = useCallback(() => setChangesTick((t) => t + 1), []);

  // The spec tool's state is read on the Changes badge's events, when a skill loads (a step starts running), when the
  // workdir or the history changes, and when a subagent or background task ends: it may tick tasks after the turn.
  const skillCalls = liveItems.flatMap((item) => (item.tool?.name === 'skill' ? [item.id] : [])).join('\n');
  const background = `${session.subagents_running}:${session.background_tasks_running ?? 0}`;
  const specBase = useSpec({
    sessionId: session.id,
    projectId: session.project_id,
    projectName: project?.name ?? '',
    refresh: `${live}:${changesTick}:${skillCalls}:${session.workdir}:${session.epoch}:${historyGeneration}:${background}:${session.spec_rev ?? 0}`,
  });
  const toggleSpec = useCallback(() => {
    closePreview(false);
    setOutput(null);
    onSheet(false);
    setChartsOpen(false);
    setArtifactsOpen(false);
    setSpecOpen((open) => !open);
  }, [onSheet, closePreview]);
  const closeSpec = useCallback(() => setSpecOpen(false), []);
  const { continueFrom } = useTaskActions();
  const projectId = session.project_id;
  const startNext = useMemo(
    () =>
      continueFrom &&
      (() => {
        markNextFeature(projectId);
        continueFrom(projectId, '');
      }),
    [continueFrom, projectId],
  );
  const permission = session.mode_unknown ? undefined : session.mode;
  const spec: SpecControl = useMemo(
    () => ({
      ...specBase,
      permission,
      panelOpen: specOpen,
      togglePanel: toggleSpec,
      reviewChanges: openChanges,
      startNext,
    }),
    [specBase, permission, specOpen, toggleSpec, openChanges, startNext],
  );
  // The header's button and the panel: a Thread that took the tool and has a feature (or change) on disk, or one on a
  // version UAM does not read, for its files.
  const shownSpec = specRow(specBase.state, {});
  const specShown =
    shownSpec?.kind === 'step' || shownSpec?.kind === 'done'
      ? { tool: shownSpec.tool, feature: shownSpec.feature }
      : shownSpec?.kind === 'warning' && shownSpec.feature
        ? { tool: shownSpec.tool.tool, feature: shownSpec.feature }
        : null;
  const specFeature = specShown?.feature ?? null;
  const specTool = specShown?.tool ?? null;
  const specHeader = useMemo(
    () => (specFeature && specTool ? { tool: specTool, feature: specFeature } : null),
    [specFeature, specTool],
  );
  if (specOpen && !specHeader) setSpecOpen(false);

  // Warm the Changes sheet's code once the Task is on screen, so the first View changes opens at once.
  useEffect(() => {
    const timer = window.setTimeout(() => void import('../Changes'), 2000);
    return () => window.clearTimeout(timer);
  }, []);

  // A panel open at the conversation's right holds the work column's place.
  const anyOpen = sheetOpen || chartsOpen || artifactsOpen || specOpen || !!output || !!preview.selection;
  const anyMounted =
    sheetPresence.mounted ||
    chartsPresence.mounted ||
    artifactsPresence.mounted ||
    specPresence.mounted ||
    outputPresence.mounted ||
    previewPresence.mounted;

  return {
    anyOpen,
    anyMounted,
    dropClosed,
    closeSidePanels,
    openChangesAt,
    changes,
    setChanges,
    changesError,
    setChangesError,
    refreshChanges,
    isDefaultPending: () => fetching.current,
    chartsOpen,
    artifactsOpen,
    output,
    outputView,
    spec,
    specHeader,
    specOpen,
    specPresence,
    toggleSpec,
    closeSpec,
    preview,
    previewView,
    closePreview,
    previewClosed,
    sheetPresence,
    chartsPresence,
    artifactsPresence,
    outputPresence,
    previewPresence,
    changesTurn,
    changesPlace,
    openChanges,
    openTurnChanges,
    openChangedFile,
    toggleCharts,
    closeCharts,
    toggleArtifacts,
    closeArtifacts,
    openArtifacts,
    showOutput,
    closeOutput,
    onConversationPointerDown,
    onConversationClick,
  };
}

export function TaskSidePanels({
  session,
  project,
  active,
  sheetOpen,
  expanded,
  onExpand,
  sidePanelInline,
  onSheet,
  evidence,
  panels,
}: Readonly<{
  session: SessionDetail;
  project: Project | undefined;
  active: boolean;
  sheetOpen: boolean;
  expanded: boolean;
  onExpand?: (expanded: boolean) => void;
  sidePanelInline: boolean;
  onSheet: (open: boolean, restoreFocus?: boolean) => void;
  evidence: ReactNode;
  panels: ReturnType<typeof useTaskSidePanels>;
}>) {
  return (
    <>
      <Contained
        what="This panel"
        of={sheetOpen}
        close={{
          label: 'Close changes',
          onClose: () => {
            onSheet(false);
            panels.sheetPresence.onClosed();
          },
        }}
      >
        {panels.sheetPresence.mounted && (
          <Suspense fallback={null}>
            <ChangesSheet
              turn={panels.changesTurn}
              evidence={evidence}
              session={session}
              changes={panels.changes}
              changesError={panels.changesError}
              isDefaultPending={panels.isDefaultPending}
              inline={sidePanelInline}
              expanded={expanded}
              onExpand={onExpand}
              open={sheetOpen}
              active={active}
              onChanges={(next) => {
                panels.setChanges(next);
                panels.setChangesError(null);
              }}
              onClose={() => onSheet(false)}
              onClosed={panels.sheetPresence.onClosed}
              onOpenFile={panels.openChangedFile}
              memory={panels.changesPlace}
            />
          </Suspense>
        )}
      </Contained>
      <Contained what="This panel" of={panels.chartsOpen}>
        {panels.chartsPresence.mounted && project && (
          <Suspense fallback={null}>
            <PinnedChartsPanel
              project={project}
              inline={sidePanelInline}
              open={panels.chartsOpen}
              onClose={panels.closeCharts}
              onClosed={panels.chartsPresence.onClosed}
            />
          </Suspense>
        )}
      </Contained>
      <Contained what="This panel" of={panels.artifactsOpen}>
        {panels.artifactsPresence.mounted && (
          <Suspense fallback={null}>
            <ArtifactsPanel
              sessionId={session.id}
              revision={session.artifacts_revision ?? 0}
              inline={sidePanelInline}
              open={panels.artifactsOpen}
              onClose={panels.closeArtifacts}
              onClosed={panels.artifactsPresence.onClosed}
              onOpen={panels.preview.open}
            />
          </Suspense>
        )}
      </Contained>
      <Contained what="This panel" of={panels.specOpen}>
        {panels.specPresence.mounted && panels.specHeader && (
          <Suspense fallback={null}>
            <FeaturePanel
              tool={panels.specHeader.tool}
              feature={panels.specHeader.feature}
              control={panels.spec}
              inline={sidePanelInline}
              open={panels.specOpen}
              onClose={panels.closeSpec}
              onClosed={panels.specPresence.onClosed}
              onOpenFile={panels.openChangedFile}
            />
          </Suspense>
        )}
      </Contained>
      <Contained what="This panel" of={!!panels.output}>
        {panels.outputPresence.mounted && panels.outputView && (
          <CommandOutputPanel
            output={panels.outputView}
            inline={sidePanelInline}
            open={!!panels.output}
            onClose={panels.closeOutput}
            onClosed={panels.outputPresence.onClosed}
          />
        )}
      </Contained>
      <Contained what="This panel" of={!!panels.preview.selection}>
        {panels.previewPresence.mounted && panels.previewView && !sheetOpen && (
          <Suspense fallback={null}>
            <FilePreview
              selection={panels.previewView}
              open={!!panels.preview.selection}
              sessionId={session.id}
              workdir={session.workdir}
              inline={sidePanelInline}
              onClose={() => panels.closePreview()}
              onClosed={panels.previewClosed}
              onReload={panels.preview.reload}
              changes={panels.changes}
              readOnly={readOnly(session)}
              onChanges={panels.openChanges}
              onComment={(path, line) => panels.openTurnChanges({ files: [path], latest: false, line })}
              onReverted={panels.refreshChanges}
            />
          </Suspense>
        )}
      </Contained>
    </>
  );
}
