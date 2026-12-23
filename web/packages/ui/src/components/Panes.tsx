import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
  type RefObject,
} from 'react';
import type { Project, SessionDetail } from '../api';
import type { State } from '../state';
import { BAR_BOX, Loading, Skeleton, Spinner, TranscriptSkeleton, VIEW_BAR, useLate } from './common';
import { cn } from '../lib/cn';
import { NO_DRAFT, draftKey, readDraft, writeDraft } from '../lib/drafts';
import { COMPOSER_ID, EARLY_ID } from '../lib/useTypeToCompose';
import { useResizable } from '../lib/useResizable';
import { Appear } from './ui/appear';
import { EXIT_MS, usePresence } from './ui/collapse';
import { CommandRunner, type TerminalHandle } from './CommandRunner';

/** On narrow screens the sidebar toggle already shows the brand. */
/** A lost connection is the main pane's banner right above this header, so the header does not repeat it. */
export function PaneHeader({ leading }: Readonly<{ leading: React.ReactNode }>) {
  return (
    <header className={VIEW_BAR}>
      <div className={BAR_BOX}>{leading}</div>
    </header>
  );
}

export function EmptyPane({ leading, children }: Readonly<{ leading: React.ReactNode; children: React.ReactNode }>) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {leading && <PaneHeader leading={leading} />}
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 pb-16 text-center animate-rise">
        {children}
      </div>
    </div>
  );
}

/**
 * While the stream (re)opens past the quiet period: a `canvas` veil over the pane below its header
 * that takes the pointer, with a spinner at its centre. It fades both ways (Appear, without its scale); the header stays usable.
 */
/**
 * Settings → Terminal's command runner, docked under the Task view as part of the layout (DESIGN.md Terminal):
 * the Task view gives it the height, nothing is covered. Its top edge drags that height. It stays
 * across Task switches, hides (its command running) while another view fills the pane, and ends with Close, which ends the command.
 * Its content slides up over the band once mounted and back down when `open` turns false, then `onClosed` lets the owner unmount it; the edge stays put.
 */
export function TerminalDock({
  project,
  thread,
  open,
  hidden,
  panel,
  onClose,
  onClosed,
}: Readonly<{
  project: Project;
  thread?: { id: string; dir: string };
  open: boolean;
  hidden: boolean;
  panel: Ref<TerminalHandle>;
  onClose: (to: Project | null) => void;
  onClosed: () => void;
}>) {
  const { panelRef, handleProps } = useResizable('terminal-h', 320, 160, 'y');
  // The slide starts one frame after mount, so the first paint is below the band; hiding for another view never replays it.
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  const closed = useEffectEvent(onClosed);
  useEffect(() => {
    if (open) return;
    const timer = window.setTimeout(closed, EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [open]);
  // A dock that first renders closed lost its exit (the sign-in screen replaced it): it only reports closed and shows nothing.
  const [opened] = useState(open);
  if (!opened) return null;
  return (
    <section
      ref={panelRef}
      aria-label="Terminal"
      data-command-runner=""
      className={cn('relative flex h-[var(--panel-h,320px)] shrink-0 flex-col bg-canvas', hidden && 'hidden')}
    >
      <div
        {...handleProps}
        className="group/handle absolute inset-x-0 -top-1 z-10 flex h-2 cursor-row-resize items-center focus-visible:outline-2 focus-visible:outline-focus"
        title="Drag to resize · double-click to reset"
      >
        <div className="fade-rule w-full transition-[scale] duration-100 group-hover/handle:scale-y-200 group-hover/handle:bg-accent group-hover/handle:bg-none group-active/handle:bg-accent group-active/handle:bg-none" />
      </div>
      {/* Clips the slide to the band, so the page never gains a scrollable overflow below it. */}
      <div className="flex min-h-0 flex-1 flex-col overflow-clip">
        <div
          className={cn(
            'flex min-h-0 flex-1 flex-col transition-transform',
            shown && open ? 'translate-y-0 duration-160 ease-app' : 'translate-y-full duration-120 ease-exit',
          )}
          inert={!open}
        >
          <CommandRunner ref={panel} project={project} thread={thread} onClose={onClose} />
        </div>
      </div>
    </section>
  );
}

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
    const focus = document.activeElement;
    reached.current = stale && (reached.current || (el.contains(focus) && !(own && focus?.id === COMPOSER_ID)));
    el.inert = covered;
    if (reached.current) reach();
    return () => {
      for (const part of inert.current.splice(0)) part.inert = false;
    };
  }, [covered, stale, own, reach]);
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
  // Read once the composer that left with this change has written its draft (an unmount's effects run first).
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.value = readDraft(key)?.text ?? '';
    if (focusTask.current === id) el.focus({ preventScroll: true });
  }, [key, id, focusTask]);
  return (
    <textarea
      ref={box}
      id={EARLY_ID}
      aria-label="Type while the thread loads"
      className="sr-only"
      onChange={(e) => writeDraft(key, { ...NO_DRAFT, ...readDraft(key), text: e.target.value })}
      onKeyDown={(e) => {
        // Nothing is sent from here, and a key meant to send adds no line.
        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) e.preventDefault();
      }}
    />
  );
}

export function LoadingVeil({ show }: Readonly<{ show: boolean }>) {
  return (
    <Appear
      show={show}
      className="absolute inset-x-0 top-header bottom-0 z-20 scale-100 items-center justify-center bg-canvas/70"
    >
      <output className="flex items-center gap-2 rounded-full bg-canvas px-3 py-1.5 text-caption text-muted">
        <Spinner />
        Loading…
      </output>
    </Appear>
  );
}

/** While a view's code loads for its first open (Settings, Routines): the header keeps its height and its leading control over the quiet loading word. */
export function ViewLoading({ leading }: Readonly<{ leading: React.ReactNode }>) {
  return (
    <div className="flex min-h-0 flex-1 flex-col" aria-busy="true">
      <header className={VIEW_BAR}>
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
      <header className={VIEW_BAR}>
        <div className={BAR_BOX}>{leading}</div>
      </header>
      {thread ? <TranscriptSkeleton /> : <Skeleton label="Loading…" className="px-3 pt-6 sm:px-4 md:px-6" />}
    </div>
  );
}

/** A wait shorter than this shows nothing new: no loading veil or placeholder, no connection banner. */
const QUIET_MS = 600;

/** How long the first connection may fail before the banner says so: a page that never had one has lost none, and is loading. */
const FIRST_TRY_MS = 5000;

/**
 * The main pane while a Thread is on its way: the veil for a load that lasts (`loading`) and the banner for a lost
 * connection that lasts (`connection`); the Thread whose first render, a transition, is done (`mountedId`, and
 * `detailId` once its detail is the one on screen); the Thread the pane holds until then (`held`), and whether
 * the wait has lasted (`lateLoad`).
 */
export function usePaneLoad({
  state,
  settingsOpen,
  routinesFor,
}: {
  state: State;
  settingsOpen: boolean;
  routinesFor: string | null;
}) {
  // Opening a Task reopens the stream: a load that lasts veils the pane with a spinner; only a disconnect that lasts is shown as one.
  const late = useLate(state.connection !== 'connected', QUIET_MS);
  const down = state.connection === 'reconnecting' || state.connection === 'offline';
  const never = useLate(!state.loaded && state.connection !== 'connected', FIRST_TRY_MS);
  const lost = down && (state.loaded || never);
  const loading = late && !lost;
  const connection = late && lost ? state.connection : 'connected';
  // Task mounts only the bottom viewport synchronously and defers older turns in a transition, so an
  // arrived detail mounts immediately without an extra useEffect + transition round-trip.
  const arrivedId = state.detail?.id ?? null;
  const cachedId = state.previousCached && state.previous?.id === state.selectedId ? state.selectedId : null;
  const mountedId = arrivedId ?? cachedId;
  // The snapshot and the detail drop the Thread select() froze as they land; the pane keeps it until the new Thread has rendered.
  // Keyed to the selection, so one made from Home or a draft holds nothing; let go once the Thread is on screen.
  const [held, setHeld] = useState<{ id: string | null; detail: SessionDetail | null }>({ id: null, detail: null });
  if (held.id !== state.selectedId || (state.previous && state.previous !== held.detail))
    setHeld({ id: state.selectedId, detail: state.previous });
  else if (held.detail && arrivedId && arrivedId === mountedId) setHeld({ id: held.id, detail: null });

  const lateLoad = useLate(
    !!state.selectedId && (!state.detail || state.detail.id !== mountedId) && !settingsOpen && !routinesFor,
    QUIET_MS,
  );

  const detailId = arrivedId === mountedId ? arrivedId : undefined;
  return { loading, connection, mountedId, detailId, held, lateLoad };
}

/**
 * The terminal docked under the Thread view: which Project's (or worktree Thread's) folder it runs in, the header
 * button that opens, moves or closes it, and the dock kept mounted while it slides out.
 */
export function useTerminalDock({ state }: { state: State }) {
  // The terminal docked under the Task view (TerminalDock): the Project it runs in, or null.
  const [terminalId, setTerminalId] = useState<string | null>(null);
  // The worktree Thread whose folder it runs in instead of the Project's, or null.
  const [terminalTask, setTerminalTask] = useState<string | null>(null);
  const nextTerminalTask = useRef<string | null>(null);
  // Each opening is a dock of its own: one reopened while the last slides out starts over.
  const [terminalOpens, setTerminalOpens] = useState(0);
  // The header's Terminal opens a closed terminal; an open one closes, or moves to the pressed Task's Project, through the panel, which confirms while a command runs.
  const terminalPanel = useRef<TerminalHandle>(null);
  const toggleTerminal = useCallback(
    (projectId: string) => {
      // A Thread in a worktree opens the terminal in its worktree.
      const pressed = state.sessions.find((s) => s.id === state.selectedId);
      const task = pressed?.project_id === projectId && pressed.worktree ? pressed.id : null;
      const to =
        terminalId === projectId && terminalTask === task ? null : state.projects.find((p) => p.id === projectId);
      nextTerminalTask.current = task;
      // A dock not yet mounted has no command to confirm for.
      if (terminalId && terminalPanel.current && to !== undefined) terminalPanel.current.end(to);
      else {
        if (!terminalId) setTerminalOpens((n) => n + 1);
        setTerminalId(to === null ? null : projectId);
        setTerminalTask(to === null ? null : task);
      }
    },
    [terminalId, terminalTask, state.projects, state.sessions, state.selectedId],
  );
  const closeTerminal = useCallback((to: Project | null) => {
    setTerminalId(to?.id ?? null);
    setTerminalTask(to ? nextTerminalTask.current : null);
    if (!to) document.getElementById('terminal-link')?.focus();
  }, []);
  // Turning Settings → Terminal off ends every command on the service, and a removed Project takes its terminal: the dock leaves.
  const terminalProject =
    terminalId && state.settings.terminal ? state.projects.find((p) => p.id === terminalId) : undefined;
  // The dock slides out showing the log it had, then unmounts (DESIGN.md Terminal).
  const terminalDock = usePresence(!!terminalProject);
  const [docked, setDocked] = useState<{ project: Project; task: string | null }>();
  if (terminalProject && (terminalProject !== docked?.project || terminalTask !== docked.task))
    setDocked({ project: terminalProject, task: terminalTask });
  return {
    terminalId,
    setTerminalId,
    terminalProject,
    terminalOpens,
    docked,
    terminalDock,
    terminalPanel,
    toggleTerminal,
    closeTerminal,
  };
}
