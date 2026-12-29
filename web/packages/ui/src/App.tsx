import { useCallback, useMemo, useReducer, useRef, useState } from 'react';
import { useApi } from './ApiContext';
import { FloatingNotices } from './components/app/FloatingNotices';
import { HomePane } from './components/app/HomePane';
import { MainPane } from './components/app/MainPane';
import { NewPalette } from './components/app/NewPalette';
import { PageBars, useProviderBars } from './components/app/PageBars';
import { ProjectDialogs, useProjectDialog } from './components/app/ProjectDialogs';
import { RoutinesOver, SettingsOver } from './components/app/SettingsAndRoutines';
import {
  SidebarColumn,
  pageColumns,
  useDrawerToggle,
  useOpenUsage,
  useSidebarColumn,
} from './components/app/SidebarColumn';
import { ThreadDialogs, useThreadDialogs } from './components/app/ThreadDialogs';
import { ThreadPane } from './components/app/ThreadPane';
import { AppProvider, type AppContextValue } from './components/common/primitives';
import { Login } from './components/Login';
import { ModelCallsContext } from './components/ModelPhase';
import { DockedTerminal, LoadingVeil, usePaneLoad, useTerminalDock } from './components/Panes';
import type { WorkspaceActions } from './components/sidebar/controls';
import {
  TaskActionsContext,
  TaskList,
  type Renaming,
  type TaskActions,
  type TaskListValue,
} from './components/taskActions';
import { TooltipProvider } from './components/ui/tooltip';
import { UamMark } from './components/ui/uam';
import { cn } from './lib/cn';
import { shownPane } from './lib/shownPane';
import { needsYouCount, threadActivity } from './lib/tasks';
import { useExpandedChanges } from './lib/useChangesSheet';
import { useChosenFocus } from './lib/useChosenFocus';
import { hashSelection, restoreLastView } from './lib/useHashRoute';
import { useLiveThreads } from './lib/useLiveThreads';
import { useCatalog } from './lib/useMeta';
import { COARSE, useNewTask } from './lib/useNewTask';
import { useNoticeLine } from './lib/useNoticeLine';
import { useNotifications } from './lib/useNotifications';
import { usePageCode } from './lib/usePageCode';
import { usePageSize } from './lib/usePageSize';
import { paneName, usePageTitle } from './lib/usePageTitle';
import { useOpenPalette, usePalettes } from './lib/usePalettes';
import { useProjectFilter } from './lib/useProjectFilter';
import { usePutAway } from './lib/usePutAway';
import { useRunAgain } from './lib/useRunAgain';
import { useRunTask } from './lib/useRunTask';
import { useDrawer } from './lib/useSidebar';
import { useSignIn, useSignOut } from './lib/useSignIn';
import { useSubagentPane } from './lib/useSubagentPane';
import { useThreadKeys } from './lib/useThreadKeys';
import { forgetProject, forgetThread, useThreadMemory } from './lib/useThreadMemory';
import { suggestSettle, useThreadRequests } from './lib/useThreadRequests';
import { useThreadTitle } from './lib/useThreadTitle';
import { useTypeToCompose } from './lib/useTypeToCompose';
import { conversation } from './lib/useViewFocus';
import { useViewHistory } from './lib/useViewHistory';
import { useViewOpeners } from './lib/useViewOpeners';
import { useViewState } from './lib/useViewState';
import { initialState, reducer, type State } from './state';

export { keysTaken, popupOpen, sessionsUpdate, threadCovered } from './lib/overlays';

/** The shell fills the viewport and keeps clear of the notch, rounded corners and home indicator of an installed app (`viewport-fit=cover`). */
// With the on-screen keyboard open the shell covers only what is visible above it (lib/viewport).
const SHELL =
  'relative grid h-[var(--app-height,100dvh)] mt-[var(--app-top,0px)] overflow-x-clip pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] in-data-keyboard:pb-0';

/** Opened at the start address, the app comes back to the view last shown; every view below reads the fragment. */
const atLastView = (s: State): State => {
  restoreLastView();
  return { ...s, selectedId: hashSelection() };
};

/**
 * The page: its state from the service, one hook for each subject, `select` (the move to a Thread or Home, where the
 * subjects meet), and the layout. Each import above says what its file holds.
 */
export default function App() {
  const api = useApi();
  const [state, dispatch] = useReducer(reducer, initialState, atLastView);
  const { loaded, projects, sessions, selectedId, settings } = state;
  const size = usePageSize();
  const { phone, narrow } = size;
  const noticeLine = useNoticeLine(state.detail);
  const { setNotice } = noticeLine;
  const drawer = useDrawer(phone, loaded);
  const { setDrawerOpen } = drawer;
  const { editProject, projectActions, projectDialog } = useProjectDialog(projects, setDrawerOpen);
  const palettes = usePalettes();
  const { filter, setFilter, filterActions } = useProjectFilter();
  const view = useViewState(selectedId);
  const { settingsOpen, routinesFor, shownAgent, newTask } = view;
  const { leaveFor, setRoutinesFor } = view.set;
  const [renaming, setRenaming] = useState<Renaming | null>(null);
  const terminal = useTerminalDock({ state });

  const signIn = useSignIn(api);
  const { auth } = signIn;
  const memory = useThreadMemory(auth, state);
  const { recentTasks, confirmedDetailRef } = memory;
  const catalog = useCatalog(api, auth, state, setNotice);
  const { meta, metaError, checkVersion, refreshMeta, onCodeLost } = catalog;
  const column = useSidebarColumn({ auth, size, emptyWorkspace: loaded && sessions.length === 0, drawer });
  const { closeSidebar, sheetInline, toggleActions } = column;
  useTypeToCompose(auth);
  const changes = useExpandedChanges(narrow, size.low);
  const { cover } = changes;
  const live = useLiveThreads({ api, signIn, state, dispatch, memory, view, checkVersion, setNotice, setFilter });
  const load = usePaneLoad({ state, settingsOpen, routinesFor });

  const threadDialogs = useThreadDialogs(memory.latestSessions);
  const { unsaved, askActions } = threadDialogs;
  const code = usePageCode({ state, view, palettes, threadDialogs, onCodeLost });
  const { views } = code;
  const { focusTask, focusChosen } = useChosenFocus({ views, load, detail: state.detail, renaming });
  const { logout, onAuthLost } = useSignOut({ api, signIn, memory, dispatch, view });

  // A move between views (a Task, Settings, Routines) adds a history entry, so Back and
  // Forward retrace it; a correction the app makes on its own (a stale or unknown fragment) replaces the entry.
  const pushView = useRef(false);
  const select = useCallback(
    (id: string | null) => {
      pushView.current = true;
      // Choosing a Task is an invitation to type: its composer takes focus, except on a touch screen, where a keyboard would rise over the conversation.
      if (id && !window.matchMedia(COARSE).matches) focusChosen(id);
      // Capture only on leaving a confirmed task, not on every streamed token.
      const current = confirmedDetailRef.current;
      if (current && current.id !== id) recentTasks.remember(current);
      dispatch({ type: 'select', id, cached: id ? recentTasks.get(id) : undefined });
      setNotice(null);
      cover(false);
      closeSidebar();
      leaveFor(id);
    },
    [focusChosen, confirmedDetailRef, recentTasks, setNotice, cover, closeSidebar, leaveFor],
  );
  const openTask = useCallback((id: string) => select(id), [select]);
  const goHome = useCallback(() => select(null), [select]);
  const showAgent = useSubagentPane({ selectedId, view, pushView, aside: column.aside });
  const openers = useViewOpeners({ view, pushView, code, setDrawerOpen, sidebarOpener: palettes.sidebarOpener });
  const { closeView, openAccount, openModels, openSettingsPage, showRoutines, viewActions } = openers;
  const providers = useProviderBars(meta);
  const { mismatched } = providers;
  useNotifications(auth, selectedId, view, mismatched);
  const drafts = useNewTask({ api, state, dispatch, catalog, view, select, noticeLine, code });
  const { startTask, latestStartTask, createTask } = drafts;
  useViewHistory({ state, view, openers, pushView, select, startTask, meta });
  const { openPalette, openNewTask } = useOpenPalette({ palettes, projects, mismatched, select, startTask });
  useThreadKeys({ auth, openNewTask, projects, sessions, filter, selectedId, select });

  const tasks = useRunTask(dispatch, setNotice);
  const { busyTasks, runTask } = tasks;
  const requests = useThreadRequests({ api, runTask, select, markLooked: live.markLooked });
  const { putAwayActions, ...putAway } = usePutAway({ api, sessions, memory, runTask, select, unsaved });
  const { rerun, againActions } = useRunAgain({ api, runTask, dispatch, select, latestStartTask });
  const { titleToast, titleActions } = useThreadTitle({ api, sessions, memory, runTask, renaming, setRenaming });
  const taskActions: TaskActions = useMemo(
    () => ({
      select: openTask,
      busy: busyTasks,
      editProject,
      ...titleActions,
      ...requests,
      ...putAwayActions,
      ...againActions,
      ...askActions,
    }),
    [openTask, busyTasks, editProject, titleActions, requests, putAwayActions, againActions, askActions],
  );
  const homeOpen = !selectedId && !routinesFor && !newTask && !mismatched;
  const { searchActions } = palettes;
  const actions: WorkspaceActions = useMemo(
    () => ({
      ...searchActions,
      ...projectActions,
      ...filterActions,
      ...toggleActions,
      ...viewActions,
      onNewTask: openPalette,
      homeOpen,
      onHome: goHome,
      onSuggestSettle: () => suggestSettle(api, setNotice),
    }),
    [
      searchActions,
      projectActions,
      filterActions,
      toggleActions,
      viewActions,
      openPalette,
      homeOpen,
      goHome,
      api,
      setNotice,
    ],
  );
  const openUsage = useOpenUsage(phone, setDrawerOpen);
  const app = useMemo(
    () => ({ meta, metaError, loaded, dispatch, narrow, settings, refreshMeta, openUsage, openAccount, openModels }),
    [meta, metaError, loaded, narrow, settings, refreshMeta, openUsage, openAccount, openModels],
  );
  const taskList = useMemo(() => ({ sessions, projects, filter, openTask }), [sessions, projects, filter, openTask]);
  const activity = useMemo(() => threadActivity(projects, sessions), [projects, sessions]);
  const count = useMemo(() => needsYouCount(sessions), [sessions]);
  const leading = useDrawerToggle({ phone, drawer, count, onSuggestSettle: actions.onSuggestSettle });
  const pane = shownPane({ state, load, view, mismatched, code });
  // The sign-in screen has the plain title, also when the session ended under an open view.
  usePageTitle(count, paneName(view, !!mismatched, pane.selected), auth === 'out', activity.working.length);

  if (auth === 'checking') return <Checking />;
  if (auth === 'out') return <Login logoutError={signIn.logoutError} onLoggedIn={signIn.onLoggedIn} />;
  if (terminal.terminalId && !terminal.terminalProject) terminal.setTerminalId(null);
  if (pane.routinesLost) setRoutinesFor(null);

  return (
    <PageContexts app={app} state={state} onCodeLost={onCodeLost} taskList={taskList} taskActions={taskActions}>
      <SkipToMain />
      <div ref={column.sidebarResize.shellRef} className={cn(SHELL, pageColumns(size, column.sidebarOpen))}>
        <SidebarColumn
          size={size}
          column={column}
          drawer={drawer}
          covered={settingsOpen || (changes.expanded && sheetInline && pane.threadOpen)}
          state={state}
          inRoutines={!!routinesFor}
          actions={actions}
          activity={activity}
          count={count}
          connection={load.connection}
          catalog={catalog}
          SearchDialog={views?.SearchDialog}
        />
        <main tabIndex={-1} className="relative flex min-h-0 min-w-0 flex-col bg-canvas outline-hidden">
          <PageBars
            state={state}
            connection={load.connection}
            providers={providers}
            noticeLine={noticeLine}
            onAccount={settingsOpen ? undefined : openAccount}
            onSettingsPage={openSettingsPage}
          />
          {/* A container, so that what is in it can take a part of the height that the bars above leave (cqh). */}
          <div className="relative flex min-h-0 flex-1 flex-col [container-type:size]">
            <FloatingNotices
              state={state}
              updated={catalog.updated}
              titleToast={titleToast}
              putAway={putAway}
              covered={drawer.drawerOpen || column.laidOver}
              tasks={tasks}
              setNotice={setNotice}
              refreshing={pane.stale && state.previousCached}
            />
            <MainPane
              pane={pane}
              state={state}
              newTask={newTask}
              code={code}
              leading={leading}
              mismatched={mismatched}
              focusTask={focusTask}
              onSend={createTask}
              onNotice={setNotice}
              onAccount={openAccount}
              onHome={goHome}
              thread={
                <ThreadPane
                  pane={pane}
                  state={state}
                  views={views}
                  live={live}
                  onAuthLost={onAuthLost}
                  changes={changes}
                  changesRequest={unsaved.changesRequest}
                  sheetInline={sheetInline}
                  terminal={terminal}
                  leading={leading}
                  shownAgent={shownAgent}
                  onSubagent={showAgent}
                />
              }
              home={
                <HomePane
                  catalog={catalog}
                  nextRuns={state.nextRuns}
                  actions={actions}
                  onNewTask={openNewTask}
                  onStartScratch={startTask}
                  onRoutines={showRoutines}
                  onSelect={select}
                  onNotice={setNotice}
                />
              }
            />
            {settingsOpen && <SettingsOver at={view.settingsAt} onClose={closeView} onLogout={logout} />}
            <RoutinesOver
              pane={pane}
              view={view}
              state={state}
              leading={leading}
              onOpenTask={openTask}
              onClose={closeView}
            />
            <LoadingVeil show={load.loading && pane.streamed} />
          </div>
          <DockedTerminal terminal={terminal} views={views} sessions={sessions} hidden={!pane.threadOpen} />
        </main>
        <NewPalette
          NewTaskPalette={views?.NewTaskPalette}
          palettes={palettes}
          blocked={!!mismatched}
          state={state}
          actions={actions}
          onPick={startTask}
          showRoutines={showRoutines}
        />
        <ProjectDialogs
          {...projectDialog}
          state={state}
          dispatch={dispatch}
          onHome={goHome}
          onFilter={filterActions.onFilter}
          onRoutines={showRoutines}
          onRemoved={(id) => forgetProject(memory, id)}
        />
        <ThreadDialogs
          dialogs={threadDialogs}
          views={views}
          state={state}
          dispatch={dispatch}
          tasks={tasks}
          rerun={rerun}
          onDeleted={(id) => forgetThread(memory, id)}
        />
      </div>
    </PageContexts>
  );
}

/** While the page asks whether this browser is signed in. */
function Checking() {
  return (
    <main className="grid h-dvh place-items-center text-caption text-muted" aria-busy="true">
      <span role="img" aria-label="UAM" title="UAM">
        <UamMark className="size-9 text-ink" />
      </span>
    </main>
  );
}

/** What every part of the page can read: the catalogs and settings, the threads, and what can be done with a thread. */
function PageContexts({
  app,
  state: { usage, modelCalls, connection },
  onCodeLost,
  taskList,
  taskActions,
  children,
}: Readonly<{
  app: AppContextValue;
  state: State;
  onCodeLost: () => void;
  taskList: TaskListValue;
  taskActions: TaskActions;
  children: React.ReactNode;
}>) {
  return (
    <AppProvider value={app} usage={usage} connection={connection} onCodeLost={onCodeLost}>
      <ModelCallsContext.Provider value={modelCalls}>
        <TaskList.Provider value={taskList}>
          <TaskActionsContext.Provider value={taskActions}>
            <TooltipProvider delay={400} closeDelay={0}>
              {children}
            </TooltipProvider>
          </TaskActionsContext.Provider>
        </TaskList.Provider>
      </ModelCallsContext.Provider>
    </AppProvider>
  );
}

/** The first stop for the keyboard: past the sidebar to the conversation, else the main pane (a button, not a link: the fragment holds the view). */
function SkipToMain() {
  return (
    <button
      type="button"
      className="sr-only z-60 rounded-sm bg-raised px-3 py-2 text-ui text-ink shadow-float focus-visible:not-sr-only focus-visible:fixed focus-visible:top-2 focus-visible:left-2"
      onClick={() => conversation()?.focus()}
    >
      Skip to main content
    </button>
  );
}
