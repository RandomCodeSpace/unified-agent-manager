import { useApi } from './ApiContext';
import { recentProjection } from './lib/historyState';
import { X } from 'lucide-react';
import {
  Suspense,
  lazy,
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import {
  describeError,
  newRequestId,
  onUnauthorized,
  readOnly,
  taskName,
  type CustomModel,
  type Interaction,
  type Project,
  type SessionDetail,
  type SessionSummary,
} from './api';
import { initialState, loggedIn, reducer, type Auth } from './state';
import { useMedia, AppProvider } from './components/common/primitives';
import { Dot } from './components/common/status';
import { ModelCallsContext } from './components/ModelPhase';
import { UamMark } from './components/ui/uam';
import { Login } from './components/Login';
import { Home } from './components/Home';
import { NotifyOffer } from './components/NotifyOffer';
const AddProjectDialog = lazy(() => import('./components/Projects').then((m) => ({ default: m.AddProjectDialog })));
const EditProjectDialog = lazy(() => import('./components/Projects').then((m) => ({ default: m.EditProjectDialog })));
import { Sidebar } from './components/Sidebar';
import { ConnectionWords } from './components/sidebar/connection';
import type { WorkspaceActions } from './components/sidebar/controls';
import { SidebarRail } from './components/sidebar/rail';
import { SidebarToggle } from './components/sidebar/toggle';
import { cn } from './lib/cn';
import { newTaskKey, parseDraft, serializeDraft } from './lib/drafts';
import {
  BUDGET_REACHED,
  budgetHeld,
  filteredProject,
  needsYouCount,
  putAwayWork,
  tasksOf,
  threadActivity,
} from './lib/tasks';
import { shipping } from './lib/ship';
import { setViewing, startNotifications } from './lib/notify';
import { clearArchive, forgetArchive } from './lib/historyArchive';
import { clearKept } from './lib/kept';
import { RecentTasks } from './lib/recentTasks';
import { TaskActionsContext, TaskList, type Renaming, type TaskActions } from './components/taskActions';
import { saveBlob } from './lib/assist';
import { Button, corner } from './components/ui/button';
import { AlertDialog, CommandDialog, PHONE, Sheet } from './components/ui/dialog';
import { CoveredContext } from './components/ui/reader';
import { TooltipProvider } from './components/ui/tooltip';
import { readJSON, writeJSON } from './lib/storage';
import { useChangesSheet } from './lib/useChangesSheet';
import { useEventStream, type SweptMembership } from './lib/useEventStream';
import { useMeta } from './lib/useMeta';
import { useTitleToast } from './lib/useTitleToast';
import { COARSE, useNewTask, type NewTaskDraft } from './lib/useNewTask';
import { usePageTitle } from './lib/usePageTitle';
import { useLookedMarks } from './lib/useLookedMarks';
import {
  ALL_ROUTINES,
  SETTINGS_HASH,
  hashAgent,
  hashNewTask,
  hashRoutines,
  hashSelection,
  restoreLastView,
  useHashRoute,
} from './lib/useHashRoute';
import { useDrawer, useSidebar, useSidebarWidth } from './lib/useSidebar';
import { useThreadKeys } from './lib/useThreadKeys';
import { useDropWaiting, useThreadViews } from './lib/useThreadViews';
import { COMPOSER_ID, useTypeToCompose } from './lib/useTypeToCompose';
import { conversation, useViewFocus } from './lib/useViewFocus';
import { DiskNotice } from './components/DiskNotice';
import type { SettingsPage } from './components/SettingsNav';
import { UndoLine, bringBack, useUndoLine } from './components/UndoLine';
import { RemoteNotice } from './components/RemoteNotice';
import { UnreadableNotice } from './components/UnreadableNotice';
import { Contained } from './components/VisualBoundary';
import { editing, keysTaken, sessionsUpdate } from './lib/overlays';
import {
  EarlyText,
  EmptyPane,
  LoadingPane,
  LoadingVeil,
  PaneHeader,
  ViewLoading,
  WorkspacePane,
  usePaneLoad,
  useTerminalDock,
} from './components/Panes';
import { MessageOutcomesContext, MessagePairsContext } from './lib/messageContexts';
import { useShipConfirm } from './lib/useShipConfirm';
import { useUnsavedGuard, type UnsavedTarget } from './lib/useUnsavedGuard';

export { keysTaken, popupOpen, sessionsUpdate, threadCovered } from './lib/overlays';

/** Settings and Routines are off the first paint: each loads with its first open and stays. */
const SettingsView = lazy(() => import('./components/Settings').then((m) => ({ default: m.SettingsView })));
const RoutinesView = lazy(() => import('./components/Routines').then((m) => ({ default: m.RoutinesView })));

type ProjectDialog = { kind: 'add' } | { kind: 'edit'; project: Project } | null;
type TaskDialog = { kind: 'delete' | 'close'; id: string } | null;

/** Below this the Changes sheet covers the column, and the sidebar starts collapsed to its rail. Phones use a drawer instead of the sidebar (PHONE). */
const NARROW = '(max-width: 959px)';
/** A window too low for the changed files above an open change (a 1280x600 laptop screen). */
const LOW = '(height < 700px)';
/** Below this an opened sidebar lays over the rail and the content instead of taking a column. */
const SIDEBAR_OVER = '(max-width: 759px)';

const FILTER_KEY = 'uam.projectFilter';
/** When the owner last had each Task on screen, by this browser's clock: "Since you left" counts from it. */
const LOOKED_KEY = 'uam.looked';

/** The shell fills the viewport and keeps clear of the notch, rounded corners and home indicator of an installed app (`viewport-fit=cover`). */

// With the on-screen keyboard open the shell covers only what is visible above it (lib/viewport).
// iOS paints the status bar in the colour of a full-width fixed element at the page's top edge, so
// the drawer's dim (grey there) starts at the drawer's edge, which covers the rest; the bar keeps the page's colour.
const DRAWER_BACKDROP = 'supports-[-webkit-touch-callout:none]:left-[min(360px,calc(100vw-44px))]';
const SHELL =
  'relative grid h-[var(--app-height,100dvh)] mt-[var(--app-top,0px)] overflow-x-clip pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] in-data-keyboard:pb-0';

export default function App() {
  const api = useApi();
  const [auth, setAuth] = useState<Auth>('checking');
  const [authRequired, setAuthRequired] = useState(true);
  // Opened at the start address, the app comes back to the view last shown; every view below reads the fragment.
  const [state, dispatch] = useReducer(reducer, initialState, (s) => {
    restoreLastView();
    return { ...s, selectedId: hashSelection() };
  });
  const latestSessions = useRef(state.sessions);
  useLayoutEffect(() => {
    latestSessions.current = state.sessions;
  }, [state.sessions]);
  const [recentTasks] = useState(() => new RecentTasks());
  // Each reopened stream starts with a snapshot; only a changed membership needs another full storage sweep.
  const sweptMembership = useRef<SweptMembership>(null);
  const confirmedDetail = useRef<SessionDetail | null>(null);
  useLayoutEffect(() => {
    confirmedDetail.current =
      auth === 'in' && state.connection === 'connected' ? state.detail && recentProjection(state.detail) : null;
  }, [auth, state.connection, state.detail]);
  const narrow = useMedia(NARROW);
  const low = useMedia(LOW);
  const phone = useMedia(PHONE);
  const over = useMedia(SIDEBAR_OVER) && !phone;
  const [notice, setNotice] = useState<string | null>(null);
  // The notice that a new Thread's first message was not sent: a later message that Thread takes clears it, and only it.
  // `rest` is what the notice said besides, such as the fall back to Safe, which stays.
  const [firstSendNotice, setFirstSendNotice] = useState<{ task: string; text: string; rest: string | null } | null>(
    null,
  );
  const taken = state.detail?.last_submission?.status;
  if (firstSendNotice && state.detail?.id === firstSendNotice.task && (taken === 'accepted' || taken === 'queued')) {
    setFirstSendNotice(null);
    setNotice((n) => (n === firstSendNotice.text ? firstSendNotice.rest : n));
  }
  const { drawerOpen, setDrawerOpen, drawerKept, drawer } = useDrawer(phone, state.loaded);
  const [dialog, setDialog] = useState<ProjectDialog>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [taskDialog, setTaskDialog] = useState<TaskDialog>(null);
  const [taskDialogOpen, setTaskDialogOpen] = useState(false);
  const [renaming, setRenaming] = useState<Renaming | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const sidebarOpener = useRef<Element | null>(null);
  const [busyTasks, setBusyTasks] = useState<Readonly<Record<string, boolean>>>({});
  const emptyWorkspace = state.loaded && state.sessions.length === 0;
  const [filter, setFilter] = useState<string | null>(() => readJSON<string | null>(FILTER_KEY, null));
  const applyFilter = useCallback((id: string | null) => {
    setFilter(id);
    writeJSON(FILTER_KEY, id);
  }, []);
  const [settingsOpen, setSettingsOpen] = useState(() => window.location.hash === SETTINGS_HASH);
  // The subagent open in the selected Thread's Conversation pane; it belongs to that Thread, so selecting another leaves it.
  const [agentView, setAgentView] = useState(() => hashAgent());
  const shownAgent = agentView?.task === state.selectedId ? agentView.agent : null;
  const [tokenPricesRequest, setTokenPricesRequest] = useState(0);
  // The provider whose account Settings opens on (the blocked app's Open Settings), or null.
  const [accountFocus, setAccountFocus] = useState<string | null>(null);
  // Settings opens on Models (the model menu's Manage), else on its usual page.
  const [modelsFocus, setModelsFocus] = useState(false);
  // Settings opens on SDD with this Project's extensions (Manage in the Feature panel and Project settings), or null.
  const [sddFocus, setSddFocus] = useState<string | null>(null);
  // Settings opens on this page (the full disk line's link), at a setting the search found, or null.
  const [pageFocus, setPageFocus] = useState<{ page: SettingsPage; setting?: string } | null>(null);
  // Extension installs and removes in Settings → SDD send no event: open spec states read again on each.
  const [specChanges, setSpecChanges] = useState(0);
  const specChanged = useCallback(() => setSpecChanges((n) => n + 1), []);
  const [routinesFor, setRoutinesFor] = useState<string | null>(() => hashRoutines());
  const [newRoutineRequest, setNewRoutineRequest] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [tryModel, setTryModel] = useState<string | null>(null);
  // New task opens a draft for a Project on its defaults; nothing exists on the service until its first Send.
  // `tick` refocuses its composer when New task is chosen again.
  const [newTask, setNewTask] = useState<NewTaskDraft | null>(null);
  // Task whose composer takes focus once its detail arrives (a Task just created, or one chosen
  // from the list on a fine pointer); `selectTick` re-runs the focus when the open Task is chosen again.
  const focusTask = useRef<string | null>(null);
  const [selectTick, setSelectTick] = useState(0);

  const {
    terminalId,
    setTerminalId,
    terminalProject,
    terminalOpens,
    docked,
    terminalDock,
    terminalPanel,
    toggleTerminal,
    closeTerminal,
  } = useTerminalDock({ state });

  useEffect(() => {
    api
      .auth()
      .then((r) => {
        setAuthRequired(r.required !== false);
        setAuth(loggedIn(r) ? 'in' : 'out');
      })
      .catch(() => setAuth('out'));
  }, [api]);

  useEffect(() => {
    if (auth !== 'in') recentTasks.clear();
  }, [auth, recentTasks]);
  // Signed out for any reason (sign-out, a 401, sign-in required): no transcript stays in this browser, nor what the page remembers of one.
  useEffect(() => {
    if (auth === 'out') {
      sweptMembership.current = null;
      clearArchive();
      clearKept();
    }
  }, [auth]);

  // Any settings frame replaces the settings object: the custom models keep one array while their JSON is unchanged.
  const customModelsJSON = JSON.stringify(state.settings.custom_models ?? []);
  const customModels = useMemo<readonly CustomModel[]>(() => JSON.parse(customModelsJSON), [customModelsJSON]);
  const { meta, metaError, checkVersion, refreshMeta, updated, replacePage } = useMeta({
    api,
    auth,
    customModels: state.loaded ? customModelsJSON : null,
  });

  const { sidebarOpen, toggleSidebar, closeOver, aside } = useSidebar({
    auth,
    phone,
    band: narrow,
    over,
    emptyWorkspace,
    setDrawerOpen,
    drawer,
  });
  const sidebarResize = useSidebarWidth({ enabled: !phone && !over && sidebarOpen, aside });

  // An unusually wide sidebar still leaves room for the 480px chat and 288px details.
  const inlineAt = sidebarOpen ? Math.max(1280, sidebarResize.width + 768) : 1280;
  const sheetInline = useMedia(`(min-width: ${inlineAt}px)`);

  useTypeToCompose(auth);

  const { sheetOpen, setSheetOpen, onSheet, expanded, expand } = useChangesSheet(narrow, low);

  // Settings or Routines over the selected Task: the owner is not looking at it, as if the page were hidden.
  const viewOpen = settingsOpen || !!routinesFor;
  const viewShown = useRef(false);
  const { markLooked, opened } = useLookedMarks({ selectedId: state.selectedId, viewOpen, viewShown, LOOKED_KEY });
  const listed = useRef(state.sessions);
  useLayoutEffect(() => {
    listed.current = state.sessions;
  }, [state.sessions]);
  const setStreamKey = useEventStream({
    api,
    auth,
    selectedId: state.selectedId,
    listed,
    dispatch,
    recentTasks,
    sweptMembership,
    confirmedDetail,
    checkVersion,
    markLooked,
    setAuth,
    setNotice,
    setFilter,
    FILTER_KEY,
    LOOKED_KEY,
  });

  const { loading, connection, mountedId, detailId, held, lateLoad } = usePaneLoad({
    state,
    settingsOpen,
    routinesFor,
  });

  const openUsage = useCallback(() => {
    if (phone) setDrawerOpen(true);
    // The drawer's portal mounts before the next frame.
    requestAnimationFrame(() => {
      const buttons = document.querySelectorAll<HTMLElement>('[data-account-usage]');
      Array.from(buttons)
        .find((button) => !button.closest('[inert], [aria-hidden="true"]'))
        ?.click();
    });
  }, [phone, setDrawerOpen]);

  const { guard, askUnsaved, askPutAway, changesRequest, setChangesRequest, setUnsavedOpen, dropUnsaved } =
    useUnsavedGuard();
  const { askShip, shipConfirm } = useShipConfirm();
  const dialogWaits = paletteOpen || searchOpen || !!tryModel || guard.open || shipConfirm.open;
  const viewWaits = state.selectedId ?? (newTask ? `new ${newTask.tick}` : hashNewTask());
  const setShipOpen = shipConfirm.onOpenChange;
  const dropDialogs = useCallback(() => {
    setPaletteOpen(false);
    setSearchOpen(false);
    setTryModel(null);
    dropUnsaved();
    setShipOpen(false);
  }, [dropUnsaved, setShipOpen]);
  const onCodeLost = useCallback(() => {
    replacePage().catch((e: unknown) => setNotice(`Could not open this: ${describeError(e)}`));
  }, [replacePage]);
  // A dialog that waits for the code closes unseen, so that the next press asks for it again.
  const onViewsLost = useCallback(() => {
    dropDialogs();
    onCodeLost();
  }, [dropDialogs, onCodeLost]);
  const {
    views,
    failed: viewsFailed,
    retry: retryViews,
  } = useThreadViews({
    wanted: viewWaits,
    dialog: dialogWaits,
    loaded: state.loaded,
    connected: state.connection === 'connected',
    onLost: onViewsLost,
  });
  useDropWaiting({
    waits: dialogWaits,
    here: !!views,
    place: `${state.selectedId ?? newTask?.projectId ?? hashNewTask()} ${shownAgent} ${settingsOpen} ${routinesFor}`,
    drop: dropDialogs,
  });

  // Focus the composer of a Task that was just created or chosen, once it is on screen; a read-only Task has nothing to type into,
  // and a rename the choosing double-click started keeps its input.
  const detailLocked = !!state.detail && readOnly(state.detail);
  useEffect(() => {
    if (!views || !mountedId || mountedId !== focusTask.current) return;
    const box = document.getElementById(COMPOSER_ID);
    if (!detailLocked && !renaming) box?.focus();
    // A copy from before takes the focus too, and keeps it as the detail lands; one without a box leaves it to the detail.
    if (detailId || (box && document.activeElement === box)) focusTask.current = null;
  }, [views, mountedId, detailId, detailLocked, selectTick, renaming]);

  const { logout, onAuthLost } = useMemo(() => {
    const reset = () => {
      recentTasks.clear();
      confirmedDetail.current = null;
      dispatch({ type: 'reset' });
      setRoutinesFor(null);
      setSettingsOpen(false);
      setAuth('out');
    };
    return { logout: () => void api.logout().finally(reset), onAuthLost: reset };
  }, [api, recentTasks]);
  useEffect(() => {
    onUnauthorized(() => {
      setAuthRequired(true);
      onAuthLost();
    });
  }, [onAuthLost]);
  const resetHistory = useCallback(
    (id: string) => {
      recentTasks.remove(id);
      confirmedDetail.current = null;
      setStreamKey((k) => k + 1);
    },
    [recentTasks, setStreamKey],
  );
  const onSessionUpdate = useCallback((s: SessionSummary) => dispatch({ type: 'upsert_session', session: s }), []);
  const onInteractionUpdate = useCallback(
    (sessionId: string, interaction: Interaction) => dispatch({ type: 'upsert_interaction', sessionId, interaction }),
    [],
  );

  // The drawer closes first: a dialog's backdrop sits under the drawer's own layer.
  const openDialog = useCallback(
    (d: Exclude<ProjectDialog, null>) => {
      setDrawerOpen(false);
      setDialog(d);
      setDialogOpen(true);
    },
    [setDrawerOpen],
  );
  const openTaskDialog = useCallback((d: Exclude<TaskDialog, null>) => {
    setTaskDialog(d);
    setTaskDialogOpen(true);
  }, []);

  // A move between views (a Task, Settings, Routines) adds a history entry, so Back and
  // Forward retrace it; a correction the app makes on its own (a stale or unknown fragment) replaces the entry.
  const pushView = useRef(false);
  useLayoutEffect(() => {
    viewShown.current = viewOpen;
  });

  const select = useCallback(
    (id: string | null) => {
      pushView.current = true;
      // Choosing a Task is an invitation to type: its composer takes focus, except on a touch screen, where a keyboard would rise over the conversation.
      if (id && !window.matchMedia(COARSE).matches) {
        focusTask.current = id;
        setSelectTick((t) => t + 1);
      }
      // Capture only on leaving a confirmed task, not on every streamed token.
      const current = confirmedDetail.current;
      if (current && current.id !== id) recentTasks.remember(current);
      dispatch({ type: 'select', id, cached: id ? recentTasks.get(id) : undefined });
      // Another Thread leaves the subagent for good: coming back shows the Thread. A click on its own row keeps it.
      setAgentView((view) => (view?.task === id ? view : null));
      setNotice(null);
      setSheetOpen(false);
      setDrawerOpen(false);
      closeOver();
      setSettingsOpen(false);
      setRoutinesFor(null);
      setNewTask(null);
    },
    [recentTasks, setSheetOpen, setDrawerOpen, closeOver],
  );

  const openTask = useCallback((id: string) => select(id), [select]);
  const goHome = useCallback(() => select(null), [select]);
  /** Opens one of the selected Thread's subagents in its Conversation pane, or (null) goes back to the Thread: a move between views. */
  const showAgent = useCallback(
    (agent: string | null) => {
      pushView.current = true;
      setAgentView(agent && state.selectedId ? { task: state.selectedId, agent } : null);
    },
    [state.selectedId],
  );
  // Esc goes back from a subagent to its Thread, as ← does; not while typing, in the terminal, in a side panel or with a popup open.
  useEffect(() => {
    if (!shownAgent || viewOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || keysTaken() || editing()) return;
      // The sidebar is an aside too, but not a side panel: Esc there still goes back.
      const owner = e.target instanceof Element ? e.target.closest('[data-command-runner], aside') : null;
      if (owner && owner !== aside.current) return;
      showAgent(null);
    };
    // On the window, so a side panel's own Esc (on the document) goes first.
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [shownAgent, viewOpen, showAgent, aside]);
  const { noteOpener: noteView, closeView } = useViewFocus({
    viewOpen,
    viewShown,
    pushView,
    setSettingsOpen,
    setRoutinesFor,
  });
  // The view itself may come later, with its own code: a dialog that waits is dropped at the press.
  const noteOpener = useCallback(
    (el?: Element | null) => {
      if (!views) dropDialogs();
      noteView(el);
    },
    [views, dropDialogs, noteView],
  );
  const taskList = useMemo(
    () => ({ sessions: state.sessions, projects: state.projects, filter, openTask }),
    [state.sessions, state.projects, filter, openTask],
  );
  /** Open Settings over the workspace, keeping the selected Thread or new Thread draft mounted. */
  const showSettings = useCallback(() => {
    noteOpener();
    setDrawerOpen(false);
    // In a transition, like a Thread switch: what is on screen stays until the view (and its code, on the first open) is ready.
    startTransition(() => {
      setTokenPricesRequest(0);
      setAccountFocus(null);
      setModelsFocus(false);
      setSddFocus(null);
      setPageFocus(null);
      setSettingsOpen(true);
      setRoutinesFor(null);
    });
  }, [noteOpener, setDrawerOpen]);
  // Providers that cannot work (signed out, or a CLI that is missing or too old): a banner over the pane says why until they can.
  const unavailable = useMemo(
    () =>
      (meta?.providers ?? []).filter(
        (p) => p.signed_out || (!p.available && !p.starting && !p.account_mismatch && p.reason),
      ),
    [meta],
  );
  // One whose CLI has not answered yet: the service asks it again by itself.
  const slowToStart = useMemo(() => (meta?.providers ?? []).filter((p) => p.starting), [meta]);
  // A provider signed in as another account than the one this server is linked to blocks the app: only Settings stays open.
  const mismatched = useMemo(() => (meta?.providers ?? []).find((p) => p.account_mismatch) ?? null, [meta]);
  /** Settings on the provider's account section, its title focused. */
  const openAccount = useCallback(
    (name: string) => {
      noteOpener();
      setDrawerOpen(false);
      startTransition(() => {
        setTokenPricesRequest(0);
        setAccountFocus(name);
        setModelsFocus(false);
        setSddFocus(null);
        setPageFocus(null);
        setSettingsOpen(true);
        setRoutinesFor(null);
      });
    },
    [noteOpener, setDrawerOpen],
  );
  /** Settings on Models, where the menus' models are shown or hidden. */
  const openModels = useCallback(() => {
    noteOpener();
    setDrawerOpen(false);
    startTransition(() => {
      setTokenPricesRequest(0);
      setAccountFocus(null);
      setModelsFocus(true);
      setSddFocus(null);
      setPageFocus(null);
      setSettingsOpen(true);
      setRoutinesFor(null);
    });
  }, [noteOpener, setDrawerOpen]);
  /** Settings on SDD, its extensions list on `projectId`. */
  const openSdd = useCallback(
    (projectId: string) => {
      noteOpener();
      setDrawerOpen(false);
      startTransition(() => {
        setTokenPricesRequest(0);
        setAccountFocus(null);
        setModelsFocus(false);
        setSddFocus(projectId);
        setPageFocus(null);
        setSettingsOpen(true);
        setRoutinesFor(null);
      });
    },
    [noteOpener, setDrawerOpen],
  );
  /** Settings on `page`, at `setting` when it is given. */
  const openSettingsPage = (page: SettingsPage, setting?: string) => {
    noteOpener();
    setDrawerOpen(false);
    startTransition(() => {
      setTokenPricesRequest(0);
      setAccountFocus(null);
      setModelsFocus(false);
      setSddFocus(null);
      setPageFocus({ page, setting });
      setSettingsOpen(true);
      setRoutinesFor(null);
    });
  };
  const app = useMemo(
    () => ({
      meta,
      metaError,
      loaded: state.loaded,
      dispatch,
      narrow,
      settings: state.settings,
      refreshMeta,
      openUsage,
      openAccount,
      openModels,
      openSdd,
      specChanges,
      specChanged,
    }),
    [
      meta,
      metaError,
      state.loaded,
      narrow,
      state.settings,
      refreshMeta,
      openUsage,
      openAccount,
      openModels,
      openSdd,
      specChanges,
      specChanged,
    ],
  );
  /** Routines in the main pane, one Project's or `all` (like Settings, it keeps the selected Task behind it). */
  const showRoutines = useCallback(
    (projectId: string, create = false, opener = document.activeElement) => {
      noteOpener(opener);
      setDrawerOpen(false);
      startTransition(() => {
        setRoutinesFor(projectId);
        setNewRoutineRequest((request) => (create ? request + 1 : 0));
        setSettingsOpen(false);
        setNewTask(null);
      });
    },
    [noteOpener, setDrawerOpen],
  );

  useEffect(() => {
    if (auth === 'in') return startNotifications();
  }, [auth]);
  // The Task on screen is not announced while this page is visible; Settings and Routines cover it. It changes together
  // with the screen: a notice in between would count as seen, and no tab would tell it.
  useLayoutEffect(() => {
    if (auth === 'in') setViewing(settingsOpen || routinesFor || mismatched ? null : state.selectedId);
  }, [auth, state.selectedId, settingsOpen, routinesFor, mismatched]);

  const { startTask, latestStartTask, createTask } = useNewTask({
    api,
    meta,
    metaError,
    away: !!state.selectedId || settingsOpen || !!routinesFor,
    projects: state.projects,
    settings: state.settings,
    select,
    setNotice,
    setFirstSendNotice,
    newTask,
    paneReady: !!views,
    setNewTask,
    refreshMeta,
    dispatch,
  });

  useHashRoute({
    pushView,
    selectedId: state.selectedId,
    shownAgent,
    settingsOpen,
    routinesFor,
    newTaskFor: newTask?.projectId ?? null,
    select,
    showSettings,
    showRoutines,
    startTask,
    setAgentView,
  });
  // A reload on a new Thread draft opens it again once the providers and Projects are known, in the same history entry.
  const draftOnLoad = useRef(hashNewTask());
  useEffect(() => {
    const projectId = draftOnLoad.current;
    if (!projectId || !meta || !state.loaded) return;
    draftOnLoad.current = null;
    if (!state.projects.some((p) => p.id === projectId)) return;
    startTask(projectId);
    pushView.current = false;
  }, [meta, state.loaded, state.projects, startTask]);

  const openPalette = useCallback(() => {
    // Blocked: no draft, no palette; leaving Settings shows the block.
    if (mismatched) select(null);
    else {
      sidebarOpener.current = document.activeElement;
      setPaletteOpen(true);
    }
  }, [mismatched, select]);
  // Alt+N and Home skip the picker for a single Project. Sidebar New always offers the other actions.
  const onlyProject = state.projects.length === 1 ? state.projects[0] : null;
  const openNewTask = useCallback(() => {
    if (onlyProject && !mismatched) startTask(onlyProject.id);
    else if (state.projects.length || mismatched) openPalette();
  }, [onlyProject, mismatched, startTask, state.projects.length, openPalette]);
  useThreadKeys({
    auth,
    openNewTask,
    projects: state.projects,
    sessions: state.sessions,
    filter,
    selectedId: state.selectedId,
    select,
  });

  /** Runs one lifecycle request; the result is dispatched, a failure becomes the notice line. */
  const runTask = useCallback(async (id: string, op: () => Promise<SessionSummary | void>, verb: string) => {
    setBusyTasks((b) => ({ ...b, [id]: true }));
    setNotice(null);
    try {
      const s = await op();
      if (s) dispatch({ type: 'upsert_session', session: s });
    } catch (e) {
      setNotice(`Could not ${verb}: ${describeError(e)}`);
      throw e;
    } finally {
      setBusyTasks(({ [id]: _, ...rest }) => rest);
    }
  }, []);

  const shipsNow = useCallback((id: string) => latestSessions.current.some((s) => s.id === id && shipping(s)), []);
  /** This machine's Thread in the confirmation: its forced request, and Open Changes. */
  const localTarget = useCallback(
    (id: string, kind: UnsavedTarget['kind']) =>
      (refused: Pick<UnsavedTarget, 'pending' | 'paths' | 'anchor'>): UnsavedTarget => ({
        id,
        kind,
        ...refused,
        ships: shipsNow(id),
        force: () => runTask(id, () => api.stage(id, kind, { force: true }), `${kind} the thread`),
        openChanges: () => {
          setUnsavedOpen(false);
          select(id);
          setChangesRequest({ id, at: Date.now() });
        },
      }),
    [runTask, api, select, shipsNow, setUnsavedOpen, setChangesRequest],
  );
  const { last: lastPutAway, show: offerUndo, close: closeUndo } = useUndoLine(api, state.sessions);
  const putAway = useCallback(
    async (id: string, kind: UnsavedTarget['kind'], anchor?: Element | null) => {
      const was = latestSessions.current.find((s) => s.id === id);
      let done = false;
      await runTask(
        id,
        async () => {
          const s = await askUnsaved(
            putAwayWork(was),
            () => api.stage(id, kind),
            localTarget(id, kind),
            () => api.changes(id, 'workspace'),
            anchor,
          );
          done = !!s;
          return s;
        },
        `${kind} the thread`,
      );
      // It ended a Ship, which was asked about: Undo would not start that again.
      if (done && was && !shipping(was)) offerUndo(kind, was);
    },
    [runTask, askUnsaved, api, localTarget, offerUndo],
  );
  /** Asks first where the dry run finds unsaved work, and where the Thread ships by then. */
  const checkedPutAway = useCallback(
    (id: string, kind: UnsavedTarget['kind']) =>
      askPutAway(
        id,
        () => api.archiveCheck(id),
        localTarget(id, kind),
        (anchor) => putAway(id, kind, anchor),
        () => shipsNow(id),
      ),
    [askPutAway, api, localTarget, putAway, shipsNow],
  );

  /** Run again, with the same model or with another: the new Task opens; a refusal becomes the notice line. */
  const rerun = useCallback(
    (id: string, model?: string) =>
      runTask(
        id,
        async () => {
          const s = await api.rerun(id, { model, request_id: newRequestId() });
          dispatch({ type: 'upsert_session', session: s });
          select(s.id);
        },
        'run the thread again',
      ),
    [api, runTask, select],
  );
  const titleToast = useTitleToast(api, state.sessions);
  const { start: watchTitle, watched: titleWatched } = titleToast;

  const taskActions: TaskActions = useMemo(
    () => ({
      select: (id) => select(id),
      startRename: (id, place) => setRenaming({ id, place }),
      renaming,
      cancelRename: () => setRenaming(null),
      rename: async (id, name) => {
        setRenaming(null);
        const current = latestSessions.current.find((s) => s.id === id);
        // The input opens with the shown name, so saving a generated title unchanged does not pin it as a name.
        if (!current || taskName(current) === name) return;
        await runTask(id, () => api.rename(id, name), 'rename the thread').catch(() => {});
      },
      regenerateTitle: (id) => {
        // The title is made in the background and the toast says how it ended. The reply is not upserted: the stream
        // alone carries title_pending, as the reply's could land after the frame that ended the job and undo it.
        const watch = watchTitle(id, latestSessions.current.find((s) => s.id === id) ?? {});
        runTask(id, () => api.regenerateTitle(id).then(watch.accepted), 'regenerate the title').catch(watch.rejected);
      },
      titling: titleWatched,
      checkSettle: (id) => void runTask(id, () => api.checkSettle(id), 'check the thread').catch(() => {}),
      settleSuggestions: (id, on) =>
        void runTask(
          id,
          () => api.settleSuggestions(id, on),
          on ? 'turn settle suggestions on' : 'turn settle suggestions off',
        ).catch(() => {}),
      editProject: (projectId) => {
        const project = state.projects.find((p) => p.id === projectId);
        if (project) openDialog({ kind: 'edit', project });
      },
      // Known unsaved work goes straight to its confirmation, which says too that it ends the Ship.
      settle: (id) => {
        const s = latestSessions.current.find((x) => x.id === id);
        if (s && shipping(s) && !putAwayWork(s)) checkedPutAway(id, 'settle');
        else void putAway(id, 'settle').catch(() => {});
      },
      reopen: (id) => void runTask(id, () => api.stage(id, 'reopen'), 'reopen the thread').catch(() => {}),
      ship: (id) => {
        const session = latestSessions.current.find((s) => s.id === id);
        if (session) askShip(session);
      },
      stopShip: (id) => void runTask(id, () => api.stopShip(id), 'stop shipping').catch(() => {}),
      pin: (id, pinned) =>
        void runTask(id, () => api.stage(id, pinned ? 'pin' : 'unpin'), `${pinned ? 'pin' : 'unpin'} the thread`).catch(
          () => {},
        ),
      unarchive: (id) =>
        void runTask(
          id,
          async () => {
            const s = await api.stage(id, 'unarchive');
            markLooked(id);
            select(id);
            return s;
          },
          'unarchive the thread',
        ).catch(() => {}),
      archive: (id) => {
        const s = latestSessions.current.find((x) => x.id === id);
        if (s && putAwayWork(s)) void putAway(id, 'archive').catch(() => {});
        else checkedPutAway(id, 'archive');
      },
      remove: (id) => openTaskDialog({ kind: 'delete', id }),
      close: (id) => openTaskDialog({ kind: 'close', id }),
      busy: busyTasks,
      runAgain: (id) => void rerun(id).catch(() => {}),
      tryModel: setTryModel,
      exportMarkdown: (id) =>
        void runTask(
          id,
          async () => {
            const f = await api.exportMarkdown(id);
            saveBlob(f.blob, f.name);
          },
          'export the thread',
        ).catch(() => {}),
      // A handoff's Continue: the Project's new-Thread draft gets the handoff (after any text already in it), then opens.
      continueFrom: (projectId, text, first = false) => {
        const key = newTaskKey(projectId);
        try {
          const old = parseDraft(localStorage.getItem(key));
          const raw = serializeDraft({
            ...old,
            text: !old?.text.trim() ? text : first ? `${text} ${old.text.trimStart()}` : `${old.text}\n\n${text}`,
            files: old?.files ?? [],
            attachments: old?.attachments ?? [],
          });
          if (raw) localStorage.setItem(key, raw);
        } catch {
          /* Without storage the draft opens empty. */
        }
        latestStartTask.current(projectId);
      },
    }),
    [
      renaming,
      askShip,
      busyTasks,
      select,
      runTask,
      api,
      openTaskDialog,
      rerun,
      markLooked,
      putAway,
      checkedPutAway,
      latestStartTask,
      state.projects,
      openDialog,
      watchTitle,
      titleWatched,
    ],
  );

  const homeOpen = !state.selectedId && !routinesFor && !newTask && !mismatched;

  const actions: WorkspaceActions = useMemo(
    () => ({
      searchOpen,
      onSearchChange: (open) => {
        if (open) sidebarOpener.current = document.activeElement;
        setSearchOpen(open);
      },
      onNewTask: openPalette,
      onAddProject: () => openDialog({ kind: 'add' }),
      onEditProject: (project) => openDialog({ kind: 'edit', project }),
      onRoutines: (project) => showRoutines(project.id, false, sidebarOpener.current),
      filter,
      onFilter: applyFilter,
      sidebarOpen: phone ? drawerOpen : sidebarOpen,
      onToggleSidebar: () => (phone ? setDrawerOpen((o) => !o) : toggleSidebar()),
      homeOpen,
      onHome: () => select(null),
      onSuggestSettle: () =>
        api.suggestSettle().then(
          (r) => r.threads,
          (e: unknown) => {
            setNotice(`Could not suggest auto settle: ${describeError(e)}`);
            throw e;
          },
        ),
      settingsOpen,
      onSettings: (target) => {
        noteOpener();
        setDrawerOpen(false);
        startTransition(() => {
          setTokenPricesRequest((request) => (target === 'token-prices' ? request + 1 : 0));
          setAccountFocus(null);
          setModelsFocus(false);
          setSddFocus(null);
          setPageFocus(typeof target === 'object' ? target : null);
          setSettingsOpen((o) => (target ? true : !o));
          setRoutinesFor(null);
        });
      },
    }),
    [
      searchOpen,
      filter,
      phone,
      drawerOpen,
      sidebarOpen,
      homeOpen,
      settingsOpen,
      openPalette,
      openDialog,
      toggleSidebar,
      select,
      showRoutines,
      noteOpener,
      applyFilter,
      setDrawerOpen,
      api,
    ],
  );

  const selected = state.sessions.find((s) => s.id === state.selectedId) ?? null;

  const activity = useMemo(() => threadActivity(state.projects, state.sessions), [state.projects, state.sessions]);
  const needsYouTasks = useMemo(() => needsYouCount(state.sessions), [state.sessions]);
  // On a phone the main pane's header starts with the drawer toggle; a collapsed sidebar keeps its toggle on the rail.
  // Held across renders, so the memoised Task header holds while the Task streams.
  const leading = useMemo(
    () =>
      phone ? (
        <SidebarToggle
          id="sidebar-show"
          size="icon-md"
          open={drawerOpen}
          count={needsYouTasks}
          onToggle={() => setDrawerOpen((o) => !o)}
          className="-ml-1 pointer-coarse:-ml-2.5"
          onSuggestSettle={actions.onSuggestSettle}
        />
      ) : null,
    [phone, drawerOpen, needsYouTasks, setDrawerOpen, actions.onSuggestSettle],
  );
  const attention = needsYouTasks;
  // The title names what the pane shows, in the pane's own order; a new or untitled Task shows as "New task". Only real Tasks count as needing you.
  let shownName: string | null = null;
  if (settingsOpen) shownName = 'Settings';
  else if (mismatched) shownName = null;
  else if (routinesFor) shownName = 'Routines';
  else if (newTask) shownName = '';
  else if (selected)
    shownName = budgetHeld(selected) ? `${taskName(selected)} · ${BUDGET_REACHED}` : taskName(selected);
  // The sign-in screen has the plain title, also when the session ended under an open view.
  const loggedOut = auth === 'out';
  usePageTitle(attention, shownName, loggedOut, activity.working.length);

  if (auth === 'checking') {
    return (
      <main className="grid h-dvh place-items-center text-caption text-muted" aria-busy="true">
        <span role="img" aria-label="UAM" title="UAM">
          <UamMark className="size-9 text-ink" />
        </span>
      </main>
    );
  }
  if (auth === 'out') return <Login onLoggedIn={() => setAuth('in')} />;

  // A cached selected task stays visible through a slow refresh. An unrelated previous task yields to the skeleton after the quiet period.
  let shown: SessionDetail | null = null;
  if (state.detail && selected && state.detail.id === mountedId) shown = state.detail;
  else if (state.selectedId && selected && (state.previousCached || !lateLoad)) shown = state.previous ?? held.detail;
  const stale = !settingsOpen && !mismatched && !routinesFor && !newTask && !!shown && shown !== state.detail;
  // A question that is not on screen yet may ask for a password: nothing typed before it shows is taken, or kept.
  const asks = selected?.state === 'awaiting_answer';
  const own = shown?.id === state.selectedId && (!asks || shown?.state === 'awaiting_answer');
  const project = shown ? state.projects.find((p) => p.id === shown.project_id) : undefined;
  const spawner = shown?.spawned_by ? state.sessions.find((s) => s.id === shown.spawned_by) : undefined;
  if (terminalId && !terminalProject) setTerminalId(null);
  const dialogTask = taskDialog ? state.sessions.find((s) => s.id === taskDialog.id) : undefined;
  const dialogBusy = !!taskDialog && !!busyTasks[taskDialog.id];
  const dialogTaskName = dialogTask ? `“${dialogTask.name || dialogTask.title || 'this thread'}”` : 'this thread';
  const dialogScratch = state.projects.some((p) => p.scratch && p.id === dialogTask?.project_id);
  const newTaskProject = newTask ? state.projects.find((p) => p.id === newTask.projectId) : undefined;
  // A removed Project, or a `#routines=` link to none, lands on the usual view.
  const routinesKnown = routinesFor === ALL_ROUTINES || state.projects.some((p) => p.id === routinesFor);
  const routinesShown = !!routinesFor && !settingsOpen && state.loaded && routinesKnown;
  if (routinesFor && state.loaded && !routinesKnown) setRoutinesFor(null);

  function showProject(id: string) {
    applyFilter(id);
    select(null);
  }

  async function confirmTaskDialog() {
    if (!taskDialog) return;
    const { kind, id } = taskDialog;
    try {
      if (kind === 'close') await runTask(id, () => api.close(id), 'close the conversation');
      else {
        await runTask(id, () => api.deleteSession(id), 'delete the thread');
        sweptMembership.current = null;
        recentTasks.remove(id);
        forgetArchive(id);
        if (confirmedDetail.current?.id === id) confirmedDetail.current = null;
        sessionsUpdate(() => dispatch({ type: 'remove_session', id }));
      }
    } catch {
      // Reported on the notice line.
    }
    setTaskDialogOpen(false);
  }

  const sidebar = (
    <Sidebar
      activity={activity}
      loaded={state.loaded}
      projects={state.projects}
      sessions={state.sessions}
      selectedId={state.selectedId}
      actions={actions}
      connection={connection}
      version={meta?.version}
      count={needsYouTasks}
      progressive
      SearchDialog={views?.SearchDialog}
      customModels={customModels}
      providerIcons={!!state.settings.provider_icons}
    />
  );

  // The sidebar's column steps between its user-chosen width and the collapsed rail's; the track never animates.
  // Below 760px the column keeps the rail's width and the opened sidebar lays over the content.
  const laidOver = over && sidebarOpen;
  const columns =
    sidebarOpen && !over
      ? 'grid-cols-[var(--sidebar-w,var(--spacing-rail))_minmax(0,1fr)]'
      : 'grid-cols-[var(--spacing-rail-collapsed)_minmax(0,1fr)]';

  // Keep the workspace mounted behind the Settings dialog or the Routines pane.
  let view: React.ReactNode = null;
  if (settingsOpen) {
    view = (
      <CommandDialog
        open
        centered
        routed
        label="Settings"
        onOpenChange={(open) => !open && closeView()}
        finalFocus={false}
        className="h-[min(94dvh,58rem)] max-w-[min(92vw,70rem)] overflow-hidden bg-canvas max-sm:h-full max-sm:pb-0 dark:[--color-canvas:var(--color-float)]"
      >
        <div data-view="" className="flex min-h-0 flex-1 flex-col">
          <Contained what="Settings" of="settings">
            <Suspense fallback={<ViewLoading leading={null} />}>
              <SettingsView
                onClose={closeView}
                onLogout={authRequired ? logout : undefined}
                tokenPricesRequest={tokenPricesRequest}
                focusAccount={accountFocus ?? undefined}
                focusModels={modelsFocus}
                focusSdd={sddFocus ?? undefined}
                focusPage={pageFocus?.page}
                focusSetting={pageFocus?.setting}
              />
            </Suspense>
          </Contained>
        </div>
      </CommandDialog>
    );
  } else if (routinesShown && !mismatched) {
    view = (
      <RoutinesView
        leading={leading}
        newRoutineRequest={newRoutineRequest}
        projects={state.projects}
        scope={routinesFor === ALL_ROUTINES ? null : routinesFor}
        onScope={(id) => setRoutinesFor(id ?? ALL_ROUTINES)}
        sessions={state.sessions}
        onOpenTask={openTask}
        onClose={closeView}
      />
    );
  }
  let pane: React.ReactNode;
  const { Task, NewTaskPane, DetailsProvider, TerminalDock, TryModelDialog, NewTaskPalette, SettleGuard, ShipDialog } =
    views ?? {};
  // The terminal dock shows under a Task only; elsewhere (and under a view) it is hidden, its shell kept.
  let taskPane = false;
  let skeletonPane = false;
  if (mismatched) {
    // Every view but Settings lands here until the account is fixed there; the next meta read lifts it.
    pane = (
      <EmptyPane leading={leading}>
        <h1 className="text-display-md">Copilot is signed in to another account</h1>
        <p className="text-ui text-muted [overflow-wrap:anywhere]">{mismatched.reason}</p>
        <Button variant="primary" onClick={() => openAccount(mismatched.name)}>
          Open Settings
        </Button>
      </EmptyPane>
    );
  } else if (newTask && newTaskProject && NewTaskPane) {
    pane = (
      <NewTaskPane
        key={newTask.projectId}
        project={newTaskProject}
        defaults={newTask.defaults}
        onSend={createTask}
        onNotice={setNotice}
        onLeave={goHome}
        leading={leading}
      />
    );
  } else if (shown && Task && DetailsProvider) {
    taskPane = !view;
    pane = (
      <DetailsProvider
        key={shown.id}
        session={shown}
        active={!stale && state.connection === 'connected'}
        connectionLost={state.connection === 'reconnecting' || state.connection === 'offline'}
        generation={state.detailGeneration}
        versions={state.bodyVersions}
        onAuthLost={onAuthLost}
      >
        <Task
          key={shown.id}
          session={shown}
          project={project}
          agents={state.agents}
          agentSteps={state.agentSteps}
          snapshotSeq={state.snapshotSeq}
          historyGeneration={state.detailGeneration}
          active={!stale}
          connected={state.connection === 'connected'}
          historyRequest={state.historyRequest}
          historyItemSeq={state.historyItemSeq}
          itemSeq={state.itemSeq}
          onHistoryReset={resetHistory}
          sheetOpen={sheetOpen}
          expanded={expanded}
          onExpand={narrow ? undefined : expand}
          sidePanelInline={sheetInline}
          onSheet={onSheet}
          changesRequest={changesRequest}
          terminalOpen={!!terminalProject}
          onTerminal={toggleTerminal}
          onSessionUpdate={onSessionUpdate}
          onInteractionUpdate={onInteractionUpdate}
          leading={leading}
          spawnerName={spawner && taskName(spawner)}
          spawnerBadge={spawner && state.projects.find((p) => p.id === spawner.project_id)?.badge}
          since={opened.id === shown.id ? opened.mark : undefined}
          rerunOf={taskName(state.sessions.find((s) => s.id === shown.rerun_of) ?? { name: '', title: '' })}
          forkSourceLive={state.sessions.some((s) => s.id === shown.fork_of)}
          subagent={shown.id === state.selectedId ? shownAgent : null}
          onSubagent={showAgent}
          leaving={shown.id !== state.selectedId}
        />
      </DetailsProvider>
    );
  } else if (state.selectedId && state.snapshotSeq >= 0 && !selected) {
    pane = (
      <EmptyPane leading={leading}>
        <h1 className="text-display-md">This thread no longer exists.</h1>
        <p className="text-ui text-muted">It was deleted, or its project was removed.</p>
        <Button variant="secondary" onClick={() => select(null)}>
          Back to projects
        </Button>
      </EmptyPane>
    );
  } else if (viewsFailed && (state.selectedId || newTaskProject)) {
    skeletonPane = true;
    pane = (
      <EmptyPane leading={leading}>
        <h1 className="text-display-md">The page could not load this thread.</h1>
        {state.connection !== 'connected' && (
          <p className="text-ui text-muted">It is tried again when the connection is back.</p>
        )}
        <Button variant="secondary" onClick={retryViews}>
          Try again
        </Button>
      </EmptyPane>
    );
  } else if (state.selectedId || newTaskProject || !state.loaded) {
    // The Task's detail, its code or the first snapshot is on its way: a skeleton, never the placeholder that says there is nothing.
    skeletonPane = true;
    pane = <LoadingPane leading={leading} thread={!!state.selectedId} />;
  } else {
    pane = (
      <div className="flex min-h-0 flex-1 flex-col">
        {leading && <PaneHeader leading={leading} />}
        <Home
          projects={state.projects}
          sessions={state.sessions}
          filter={filter}
          onShowAll={() => applyFilter(null)}
          newTaskReady={meta !== null}
          onNewTask={openNewTask}
          onAddProject={actions.onAddProject}
          onStartScratch={startTask}
          nextRuns={state.nextRuns}
          onRoutines={showRoutines}
          onSelect={select}
          onMarkRead={(ids) =>
            void api.markRead(ids).catch((e: unknown) => setNotice(`Could not mark as read: ${describeError(e)}`))
          }
          customModels={customModels}
        />
      </div>
    );
  }

  return (
    <AppProvider value={app} usage={state.usage} onCodeLost={onCodeLost}>
      <ModelCallsContext.Provider value={state.modelCalls}>
        <MessagePairsContext.Provider value={state.messagePairs}>
          <MessageOutcomesContext.Provider value={state.messageOutcomes}>
            <TaskList.Provider value={taskList}>
              <TaskActionsContext.Provider value={taskActions}>
                <TooltipProvider delay={400} closeDelay={0}>
                  {/* The first stop for the keyboard: past the sidebar to the conversation, else the main pane (a button, not a link: the fragment holds the view). */}
                  <button
                    type="button"
                    className="sr-only z-60 rounded-sm bg-raised px-3 py-2 text-ui text-ink shadow-float focus-visible:not-sr-only focus-visible:fixed focus-visible:top-2 focus-visible:left-2"
                    onClick={() => conversation()?.focus()}
                  >
                    Skip to main content
                  </button>
                  <div ref={sidebarResize.shellRef} className={cn(SHELL, phone ? 'grid-cols-1' : columns)}>
                    {/* The column steps to the collapsed rail's width at once (its width never animates); the sidebar keeps its width inside, fades in when it opens, and is inert once collapsed, under the rail that fades in. */}
                    {!phone && (
                      <aside
                        ref={aside}
                        inert={settingsOpen || (expanded && sheetInline && taskPane)}
                        data-over={laidOver ? '' : undefined}
                        className={cn('relative min-h-0', laidOver ? 'z-30' : 'rail-edge overflow-clip')}
                      >
                        <div
                          className={cn(
                            'h-full transition-opacity duration-150 ease-app',
                            over
                              ? 'absolute inset-y-0 left-0 box-content w-rail border-r border-hairline shadow-float'
                              : 'w-[var(--sidebar-w,var(--spacing-rail))]',
                            !sidebarOpen && 'opacity-0',
                          )}
                          inert={!sidebarOpen}
                          aria-hidden={!sidebarOpen}
                        >
                          {sidebar}
                        </div>
                        {sidebarOpen && !over && (
                          <div
                            {...sidebarResize.handleProps}
                            className="group/handle absolute inset-y-0 right-0 z-20 flex w-2 cursor-col-resize items-center justify-end focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus"
                            title="Drag to resize sidebar · double-click to reset"
                          >
                            <span
                              aria-hidden="true"
                              className="h-full w-px flex-none bg-transparent transition-[background-color,scale] duration-100 group-hover/handle:scale-x-200 group-hover/handle:bg-accent group-active/handle:scale-x-200 group-active/handle:bg-accent"
                            />
                          </div>
                        )}
                        {!sidebarOpen && (
                          <div className="absolute inset-y-0 left-0 animate-fade-in">
                            <SidebarRail
                              activity={activity}
                              selectedId={routinesFor ? null : state.selectedId}
                              actions={actions}
                              connection={connection}
                              count={needsYouTasks}
                            />
                          </div>
                        )}
                      </aside>
                    )}
                    {!phone && (
                      <div
                        ref={sidebarResize.previewRef}
                        aria-hidden="true"
                        data-sidebar-resize-preview=""
                        className="pointer-events-none absolute inset-y-0 left-0 z-40 hidden w-0.5 translate-x-(--sidebar-preview-x) bg-accent"
                      />
                    )}
                    {phone && (
                      <Sheet
                        open={drawerOpen}
                        onOpenChange={setDrawerOpen}
                        side="left"
                        label="Threads"
                        className="w-rail"
                        backdropClassName={DRAWER_BACKDROP}
                        keepMounted
                        ref={drawer}
                        initialFocus={drawer}
                      >
                        {drawerKept && sidebar}
                      </Sheet>
                    )}
                    <main tabIndex={-1} className="relative flex min-h-0 min-w-0 flex-col bg-canvas outline-hidden">
                      {connection !== 'connected' && (
                        <output
                          className={cn(
                            'flex items-center gap-2 px-4 py-1.5 text-caption animate-fade-in',
                            connection === 'offline' ? 'bg-error-wash text-error' : 'bg-warning-wash text-warning',
                          )}
                        >
                          <Dot tone={connection === 'offline' ? 'error' : 'warning'} />
                          <ConnectionWords connection={connection} />
                        </output>
                      )}
                      {slowToStart.map((p) => (
                        <output
                          key={p.name}
                          className="flex items-center gap-2 bg-warning-wash px-4 py-1 text-caption text-warning animate-fade-in"
                        >
                          <Dot tone="warning" />
                          {p.reason}
                        </output>
                      ))}
                      {unavailable.map((p) => (
                        <output
                          key={p.name}
                          className="flex items-center gap-2 bg-warning-wash px-4 py-1 text-caption text-warning animate-fade-in"
                        >
                          <Dot tone="warning" />
                          <span className="flex-1">
                            {p.reason || `${p.display_name} is signed out. Sign in in Settings.`}
                          </span>
                          {!settingsOpen && (
                            <Button size="sm" variant="secondary" onClick={() => openAccount(p.name)}>
                              Open Settings
                            </Button>
                          )}
                        </output>
                      ))}
                      {state.saveError && (
                        <output className="flex items-center gap-2 bg-error-wash px-4 py-1 text-caption text-error animate-fade-in">
                          <Dot tone="error" />
                          {/* shortcut: matches the store's ErrSetAside text, whose message says what to do instead; a typed field if more kinds need their own advice */}
                          <span className="flex-1">
                            Threads could not be saved: {state.saveError}.
                            {state.saveError.includes('was set aside') ? '' : ' UAM tries again every 30 seconds.'}
                          </span>
                        </output>
                      )}
                      <DiskNotice disk={state.loaded ? state.diskLow : undefined} onOpen={openSettingsPage} />
                      <UnreadableNotice entries={state.unreadable} />
                      <RemoteNotice
                        due={state.loaded && !!state.settings.remote_notice}
                        onOpen={() => openSettingsPage('worktrees', 'delete-remote-branches')}
                      />
                      {notice && (
                        <p
                          className="flex items-center gap-2 bg-error-wash px-4 py-1.5 text-caption text-error animate-fade-in"
                          role="alert"
                        >
                          <span className="flex-1">{notice}</span>
                          <Button
                            size="icon"
                            variant="ghost"
                            aria-label="Dismiss"
                            className="text-error hover:bg-error-wash hover:text-error"
                            onClick={() => setNotice(null)}
                          >
                            <X />
                          </Button>
                        </p>
                      )}
                      <div className="relative flex min-h-0 flex-1 flex-col">
                        {/* Notices float over the pane under the header bar, so nothing above them moves. */}
                        <div className="pointer-events-none absolute top-14 left-1/2 z-30 flex w-max max-w-[calc(100%-2rem)] -translate-x-1/2 flex-col items-center gap-2 *:pointer-events-auto">
                          {updated && (
                            <output
                              className={cn(
                                'flex items-center gap-3 bg-raised py-1 pr-1 pl-3 text-caption text-body shadow-float animate-fade-in',
                                corner.md,
                              )}
                            >
                              <Dot tone="accent" />
                              UAM was updated.
                              <Button size="sm" variant="primary" onClick={() => window.location.reload()}>
                                Reload
                              </Button>
                            </output>
                          )}
                          <NotifyOffer
                            sessions={state.sessions}
                            connected={state.connection === 'connected'}
                            onError={setNotice}
                          />
                          {/* One polite live region stays mounted; a Regenerate title toast changes its text in place. */}
                          <p
                            data-title-toast=""
                            role="status"
                            aria-live="polite"
                            aria-atomic="true"
                            className={cn(
                              titleToast.toast
                                ? 'flex min-w-0 items-center gap-2 rounded-full bg-raised px-3 py-1 text-caption text-body shadow-float animate-fade-in'
                                : 'sr-only',
                            )}
                          >
                            {titleToast.toast && (
                              <>
                                <Dot tone={titleToast.toast.kept ? 'muted' : 'success'} />
                                <span className="truncate">
                                  {titleToast.toast.kept ? 'Title kept' : 'Title updated'}
                                  {titleToast.toast.title && `: ${titleToast.toast.title}`}
                                </span>
                              </>
                            )}
                          </p>
                          <UndoLine
                            last={lastPutAway}
                            covered={drawerOpen || laidOver}
                            busy={!!lastPutAway && !!busyTasks[lastPutAway.was.id]}
                            onClose={closeUndo}
                            onUndo={(last) => {
                              let missed: string | undefined;
                              const undo = async () => {
                                const done = await bringBack(last);
                                missed = done.missed;
                                return done.back;
                              };
                              void runTask(last.was.id, undo, 'bring the thread back').then(
                                () => missed && setNotice(missed),
                                () => {},
                              );
                            }}
                          />
                          {stale && state.previousCached && (
                            <output className="flex items-center gap-2 rounded-full bg-raised px-3 py-1 text-caption text-muted shadow-float animate-fade-in">
                              <Dot tone="accent" /> Refreshing thread…
                            </output>
                          )}
                        </div>
                        {selected &&
                          !view &&
                          !newTask &&
                          !mismatched &&
                          !asks &&
                          !(taskPane && own) &&
                          !readOnly(selected) && <EarlyText key={selected.id} id={selected.id} focusTask={focusTask} />}
                        {/* Settings dims the workspace. Only Routines fully covers it and can skip its paint. */}
                        <WorkspacePane
                          className={cn('flex min-h-0 flex-1 flex-col', routinesShown && '[content-visibility:hidden]')}
                          stale={stale}
                          own={own}
                          covered={!!view}
                        >
                          <CoveredContext.Provider value={!!view}>
                            <Contained what="This view" of={shown?.id ?? newTask?.projectId ?? mismatched}>
                              <Suspense fallback={<ViewLoading leading={leading} />}>{pane}</Suspense>
                            </Contained>
                          </CoveredContext.Provider>
                        </WorkspacePane>
                        {settingsOpen && view}
                        <Suspense
                          fallback={
                            <div className="absolute inset-0 flex flex-col bg-canvas">
                              <ViewLoading leading={leading} />
                            </div>
                          }
                        >
                          {!settingsOpen && view && (
                            <div data-view="" className="absolute inset-0 flex flex-col bg-canvas">
                              <Contained what="This view" of={routinesFor}>
                                {view}
                              </Contained>
                            </div>
                          )}
                        </Suspense>
                        {/* Settings, routines and a new Task do not wait on the stream; the skeleton's own loading line is its one ring. */}
                        <LoadingVeil
                          show={loading && !skeletonPane && !settingsOpen && !mismatched && !routinesShown && !newTask}
                        />
                      </div>
                      {TerminalDock && terminalDock.mounted && docked && (
                        <TerminalDock
                          key={`${terminalOpens}:${docked.project.id}:${docked.task ?? ''}`}
                          project={docked.project}
                          thread={
                            docked.task
                              ? {
                                  id: docked.task,
                                  dir: state.sessions.find((s) => s.id === docked.task)?.workdir ?? docked.project.dir,
                                }
                              : undefined
                          }
                          open={!!terminalProject}
                          hidden={!taskPane}
                          panel={terminalPanel}
                          onClose={closeTerminal}
                          onClosed={terminalDock.onClosed}
                        />
                      )}
                    </main>

                    {NewTaskPalette && (
                      <NewTaskPalette
                        open={paletteOpen && !mismatched}
                        onOpenChange={setPaletteOpen}
                        projects={state.projects}
                        sessions={state.sessions}
                        selectedId={state.selectedId}
                        filter={filter}
                        onPick={startTask}
                        onAddProject={actions.onAddProject}
                        onNewRoutine={() =>
                          showRoutines(
                            filteredProject(state.projects, filter)?.id ?? ALL_ROUTINES,
                            true,
                            sidebarOpener.current,
                          )
                        }
                        onAllRoutines={() => showRoutines(ALL_ROUTINES, false, sidebarOpener.current)}
                      />
                    )}
                    {dialog?.kind === 'add' && (
                      <Suspense fallback={null}>
                        <AddProjectDialog
                          open={dialogOpen}
                          onClose={() => setDialogOpen(false)}
                          onClosed={() => setDialog(null)}
                          onAdded={(p) => {
                            dispatch({ type: 'upsert_project', project: p });
                            select(null);
                          }}
                          onExisting={showProject}
                        />
                      </Suspense>
                    )}
                    {dialog?.kind === 'edit' && (
                      <Suspense fallback={null}>
                        <EditProjectDialog
                          open={dialogOpen}
                          onClose={() => setDialogOpen(false)}
                          onClosed={() => setDialog(null)}
                          project={dialog.project}
                          liveBadge={state.projects.find((p) => p.id === dialog.project.id)?.badge}
                          tasks={tasksOf(state.sessions, dialog.project.id)}
                          onRoutines={() => showRoutines(dialog.project.id)}
                          onUpdated={(p) => dispatch({ type: 'upsert_project', project: p })}
                          onRemoved={(id) => {
                            sweptMembership.current = null;
                            recentTasks.removeProject(id);
                            if (confirmedDetail.current?.project_id === id) confirmedDetail.current = null;
                            dispatch({ type: 'remove_project', id });
                          }}
                        />
                      </Suspense>
                    )}

                    <AlertDialog
                      open={taskDialogOpen && taskDialog?.kind === 'delete'}
                      onOpenChange={(o) => !o && setTaskDialogOpen(false)}
                      onClosed={() => setTaskDialog(null)}
                      title={`Delete ${dialogTaskName}?`}
                      description={
                        dialogScratch
                          ? 'This removes the thread from UAM, with its folder unless another thread works there, and cannot be undone; the provider conversation on the host is untouched.'
                          : 'This removes the thread from UAM and cannot be undone; the provider conversation on the host is untouched.'
                      }
                      confirmLabel="Delete thread"
                      busy={dialogBusy}
                      onConfirm={() => void confirmTaskDialog()}
                    />
                    <AlertDialog
                      open={taskDialogOpen && taskDialog?.kind === 'close'}
                      onOpenChange={(o) => !o && setTaskDialogOpen(false)}
                      onClosed={() => setTaskDialog(null)}
                      title="Close this conversation?"
                      description="Closing disconnects the provider conversation. The thread and its conversation ID are kept, so nothing is deleted; sending another prompt reopens the same conversation. To interrupt the current turn without closing, use Stop instead."
                      confirmLabel="Close conversation"
                      danger={false}
                      busy={dialogBusy}
                      onConfirm={() => void confirmTaskDialog()}
                    />
                    {SettleGuard && <SettleGuard {...guard} />}
                    {ShipDialog && (
                      <ShipDialog
                        {...shipConfirm}
                        onShip={(id, merge, accept) =>
                          void runTask(id, () => api.ship(id, merge, accept), 'ship the thread').catch(async () => {
                            if (!accept) return;
                            // The question was older than the Ship: it is asked again as things are now.
                            const now = await api.session(id).catch(() => null);
                            if (now && now.ship?.accept_review !== accept) askShip(now);
                          })
                        }
                      />
                    )}
                    {TryModelDialog && (
                      <TryModelDialog
                        session={state.sessions.find((s) => s.id === tryModel) ?? null}
                        onClose={() => setTryModel(null)}
                        onRun={(model) => rerun(tryModel ?? '', model)}
                      />
                    )}
                  </div>
                </TooltipProvider>
              </TaskActionsContext.Provider>
            </TaskList.Provider>
          </MessageOutcomesContext.Provider>
        </MessagePairsContext.Provider>
      </ModelCallsContext.Provider>
    </AppProvider>
  );
}
