import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { Project } from '../api';
import { BAR_BOX, BAR_ROW } from './common/status';
import { Loading, Skeleton, TranscriptSkeleton, useLate } from './common/primitives';
import { Spinner } from './ui/spinner';
import { NO_DRAFT, draftKey, keepDraft, readDraft } from '../lib/drafts';
import { lostConnection, usePage, useStore } from '../lib/page';
import { PaneContext, usePane, type PaneView as PaneFacts } from '../lib/shownPane';
import type { PageCode } from '../lib/usePageCode';
import { COMPOSER_ID, EARLY_ID } from '../lib/useTypeToCompose';
import type { ViewState } from '../lib/useViewState';
import { Appear } from './ui/appear';
import type { TerminalHandle } from './CommandRunner';
import { Tag } from '@nodaic/ui';

/** On narrow screens the sidebar toggle already shows the brand. */
/** A lost connection is the main pane's banner right above this header, so the header does not repeat it. */
export function PaneHeader({ leading }: Readonly<{ leading: React.ReactNode }>) {
  return (
    <header className={BAR_ROW}>
      <div className={BAR_BOX}>{leading}</div>
    </header>
  );
}

export function EmptyPane({ leading, children }: Readonly<{ leading: React.ReactNode; children: React.ReactNode }>) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {leading && <PaneHeader leading={leading} />}
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 pb-16 text-center">{children}</div>
    </div>
  );
}

/**
 * While the stream (re)opens past the quiet period: a `canvas` veil over the pane below its header
 * that takes the pointer, with a spinner at its centre. It fades both ways (Appear); the header stays usable.
 */
/** What takes no input in a pane that waits: all of it, or with a message box that does, all beside the way to that box. */
function shut(pane: HTMLElement, box: Element | null): HTMLElement[] {
  if (!box) return [pane];
  const out: HTMLElement[] = [];
  for (let el = box; el !== pane; el = el.parentElement!)
    for (const beside of el.parentElement!.children)
      if (beside !== el && beside instanceof HTMLElement && !beside.inert) out.push(beside);
  return out;
}

/**
 * The workspace, under Settings and Routines. While it still shows the Thread being left (`stale`), it takes no
 * input, but it turns inert only when someone reaches for it: a press or focus inside it, or focus already there
 * when the switch starts. A press is dropped. Setting `inert` restyles every node in the pane, which cost a quick
 * switch more than the switch itself; the new Thread usually replaces the pane first.
 * With `own` the stale content is the chosen Thread's, from before: its message box takes text, as typing changes
 * nothing on the service, and what is typed there stays when the Thread has loaded.
 */
export function WorkspacePane({
  stale,
  own = false,
  covered,
  className,
  children,
}: Readonly<{ stale: boolean; own?: boolean; covered: boolean; className?: string; children: React.ReactNode }>) {
  const pane = useRef<HTMLDivElement>(null);
  const reached = useRef(false);
  const inert = useRef<HTMLElement[]>([]);
  const isBox = (el: EventTarget | null) => own && el instanceof Element && el.id === COMPOSER_ID;
  const reach = useCallback(() => {
    reached.current = true;
    const el = pane.current;
    if (!el || inert.current.length) return;
    inert.current = shut(el, own ? el.querySelector(`#${COMPOSER_ID}`) : null);
    const focus = document.activeElement;
    for (const part of inert.current) {
      part.inert = true;
      // WebKit leaves the focus in what turns inert, and the keys go on to it.
      if (focus instanceof HTMLElement && part.contains(focus)) focus.blur();
    }
  }, [own]);
  useLayoutEffect(() => {
    const el = pane.current;
    if (!el) return;
    reached.current &&= stale;
    el.inert = covered;
    if (reached.current) reach();
    return () => {
      for (const part of inert.current.splice(0)) part.inert = false;
    };
  }, [covered, stale, own, reach]);
  // After EarlyText, which comes before the pane: it takes the focus out of the Thread being left, and then nothing in
  // that has to turn inert.
  useEffect(() => {
    const focus = document.activeElement;
    if (stale && pane.current?.contains(focus) && !(own && focus?.id === COMPOSER_ID)) reach();
  }, [stale, own, reach]);
  return (
    <div
      ref={pane}
      className={className}
      inert={covered}
      aria-hidden={covered || undefined}
      aria-busy={stale || undefined}
      data-stale={stale ? (own ? 'own' : 'left') : undefined}
      onPointerDownCapture={
        stale
          ? (e) => {
              if (isBox(e.target)) return;
              e.preventDefault();
              e.stopPropagation();
              reach();
            }
          : undefined
      }
      onFocusCapture={stale ? (e) => void (isBox(e.target) || reach()) : undefined}
    >
      {children}
    </div>
  );
}

/**
 * Takes what the owner types for a Thread that has no message box on screen yet, out of sight, into that Thread's
 * draft, which its box starts from. The Thread just chosen (`focusTask`) gives it the focus, as its box does later.
 */
export function EarlyText({ id, focusTask }: Readonly<{ id: string; focusTask: RefObject<string | null> }>) {
  const box = useRef<HTMLTextAreaElement>(null);
  const key = draftKey(id);
  const draft = useRef(NO_DRAFT);
  // Read once the composer that left with this change has written its draft (an unmount's effects run first).
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    draft.current = readDraft(key) ?? NO_DRAFT;
    el.value = draft.current.text;
    if (focusTask.current === id) el.focus({ preventScroll: true });
  }, [key, id, focusTask]);
  return (
    <textarea
      ref={box}
      id={EARLY_ID}
      aria-label="Type while the thread loads"
      className="sr-only"
      onChange={(e) => {
        if (!keepDraft(key, { ...draft.current, text: e.target.value })) return;
        draft.current = readDraft(key) ?? NO_DRAFT;
        e.target.value = draft.current.text;
      }}
      onKeyDown={(e) => {
        // Nothing is sent from here, and a key meant to send adds no line.
        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) e.preventDefault();
      }}
    />
  );
}

export function LoadingVeil() {
  const { loading } = useContext(PaneContext);
  const streamed = usePane((pane) => pane.streamed);
  return (
    <Appear
      show={loading && streamed}
      className="absolute inset-x-0 top-header bottom-0 z-20 items-center justify-center bg-canvas/70"
    >
      <output>
        <Tag>
          <Spinner />
          Loading…
        </Tag>
      </output>
    </Appear>
  );
}

/** While a view's code loads for its first open (Settings, Routines): the header keeps its height and its leading control over the quiet loading word. */
export function ViewLoading({ leading }: Readonly<{ leading: React.ReactNode }>) {
  return (
    <div className="flex min-h-0 flex-1 flex-col" aria-busy="true">
      <header className={BAR_ROW}>
        <div className={BAR_BOX}>{leading}</div>
      </header>
      <Loading className="px-6" />
    </div>
  );
}

/**
 * While the selected Task's detail (or the first snapshot) is on its way and nothing was on screen before: the header
 * holds its height over a transcript-shaped skeleton, or a plain one when no Thread is selected (Home comes next).
 */
export function LoadingPane({ leading, thread }: Readonly<{ leading: React.ReactNode; thread: boolean }>) {
  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      aria-busy="true"
      aria-label={thread ? 'Loading conversation' : 'Loading'}
    >
      <header className={BAR_ROW}>
        <div className={BAR_BOX}>{leading}</div>
      </header>
      {thread ? <TranscriptSkeleton /> : <Skeleton label="Loading…" className="gap-3 px-3 pt-6 sm:px-4 md:px-6" />}
    </div>
  );
}

/** A wait shorter than this shows nothing new: no loading veil or placeholder, no connection banner. */
const QUIET_MS = 600;

/** How long the first connection may fail before the banner says so: a page that never had one has lost none, and is loading. */
const FIRST_TRY_MS = 5000;

/**
 * What the page shows besides its state (lib/shownPane.ts), with the page as `children`: a change of Thread connects for
 * a moment, and that draws only this. A load that lasts gets the veil (`loading`), a lost connection that lasts the
 * banner (`connection`), and a Thread that takes long the skeleton (`lateLoad`).
 */
export function PaneView({
  view: { settingsOpen, routinesFor, newTask },
  mismatched,
  code: { views, viewsFailed },
  children,
}: Readonly<{
  view: ViewState;
  mismatched: PaneFacts['mismatched'];
  code: PageCode;
  children: React.ReactNode;
}>) {
  const loaded = usePage((s) => s.loaded);
  const down = usePage(lostConnection);
  // Opening a Task moves the stream: a load that lasts veils the pane with a spinner; only a disconnect that lasts is shown as one.
  const connecting = usePage((s) => s.connection !== 'connected');
  const late = useLate(connecting, QUIET_MS);
  const never = useLate(!loaded && connecting, FIRST_TRY_MS);
  const lost = down && (loaded || never) ? down : null;
  const loading = late && !lost;
  const connection = (late && lost) || 'connected';
  const waits = usePage((s) => !!s.selectedId && !s.detail);
  const lateLoad = useLate(waits && !settingsOpen && !routinesFor, QUIET_MS);
  const codeHere = !!views;
  const pane = useMemo<PaneFacts>(
    () => ({
      settingsOpen,
      routinesFor,
      newTask,
      mismatched,
      codeHere,
      codeFailed: !codeHere && viewsFailed,
      lateLoad,
      loading,
      connection,
    }),
    [settingsOpen, routinesFor, newTask, mismatched, codeHere, viewsFailed, lateLoad, loading, connection],
  );
  return <PaneContext value={pane}>{children}</PaneContext>;
}

/** The terminal below the thread (app/PageFrame.tsx): the folder it runs in, a Project's or a worktree Thread's, and the button in the header that opens, moves or closes it. */
export function useTerminalDock() {
  const store = useStore();
  // The Project it runs in, or null.
  const [terminalId, setTerminalId] = useState<string | null>(null);
  // The worktree Thread whose folder it runs in instead of the Project's, or null.
  const [terminalTask, setTerminalTask] = useState<string | null>(null);
  const nextTerminalTask = useRef<string | null>(null);
  // Each opening is a terminal of its own.
  const [terminalOpens, setTerminalOpens] = useState(0);
  // The header's Terminal opens a closed terminal; an open one closes, or moves to the pressed Task's Project, through the panel, which confirms while a command runs.
  const terminalPanel = useRef<TerminalHandle>(null);
  const toggleTerminal = useCallback(
    (projectId: string) => {
      const { sessions, selectedId, projects } = store.now();
      const pressed = sessions.find((s) => s.id === selectedId);
      // A Thread in a worktree opens the terminal in its worktree.
      const task = pressed?.project_id === projectId && pressed.worktree ? pressed.id : null;
      const to = terminalId === projectId && terminalTask === task ? null : projects.find((p) => p.id === projectId);
      nextTerminalTask.current = task;
      // A dock not yet mounted has no command to confirm for.
      if (terminalId && terminalPanel.current && to !== undefined) terminalPanel.current.end(to);
      else {
        if (!terminalId) setTerminalOpens((n) => n + 1);
        setTerminalId(to === null ? null : projectId);
        setTerminalTask(to === null ? null : task);
      }
    },
    [store, terminalId, terminalTask],
  );
  const closeTerminal = useCallback((to: Project | null) => {
    setTerminalId(to?.id ?? null);
    setTerminalTask(to ? nextTerminalTask.current : null);
    if (!to) document.getElementById('terminal-link')?.focus();
  }, []);
  // A removed Project takes its terminal: the dock leaves.
  const terminalProject = usePage((s) => (terminalId ? s.projects.find((p) => p.id === terminalId) : undefined));
  return {
    terminalId,
    setTerminalId,
    terminalProject,
    terminalTask,
    terminalOpens,
    terminalPanel,
    toggleTerminal,
    closeTerminal,
  };
}
