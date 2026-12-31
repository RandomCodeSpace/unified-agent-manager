import { createTexts } from '@nodaic/ui';
import { Suspense, useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { useApi } from './ApiContext';
import { FloatingNotices } from './components/app/FloatingNotices';
import { MainPane } from './components/app/MainPane';
import { PageBars, useProviderBars } from './components/app/PageBars';
import { PageContexts } from './components/app/PageContexts';
import { PageFollowers } from './components/app/PageFollowers';
import { ProjectDialogs, useProjectDialog } from './components/app/ProjectDialogs';
import { RoutinesOver, SettingsOver } from './components/app/SettingsAndRoutines';
import { PageFrame, useLeading, useOpenUsage } from './components/app/PageFrame';
import { ThreadDialogs, useThreadDialogs } from './components/app/ThreadDialogs';
import { Home } from './components/Home';
import { LoadingVeil, PaneView } from './components/Panes';
import type { WorkspaceActions } from './components/sidebar/controls';
import type { Renaming, TaskActions } from './components/taskActions';
import { Contained } from './components/VisualBoundary';
import { TooltipProvider } from './components/ui/tooltip';
import { UamMark } from './components/ui/uam';
import { GrowingTexts } from './lib/growing';
import { Page, useStore } from './lib/page';
import { usePane } from './lib/shownPane';
import { lazyAgain } from './lib/lazyAgain';
import { hashSelection, restoreLastView } from './lib/useHashRoute';
import { useLiveThreads } from './lib/useLiveThreads';
import { lookedAt } from './lib/useLookedMarks';
import { useCatalog } from './lib/useMeta';
import { COARSE, useNewTask } from './lib/useNewTask';
import { useNoticeLine } from './lib/useNoticeLine';
import { usePageCode } from './lib/usePageCode';
import { usePageSize } from './lib/usePageSize';
import { useGoHome, useListView } from './lib/useListView';
import { useOpenNew } from './lib/useOpenNew';
import { useProjectFilter } from './lib/useProjectFilter';
import { usePutAway } from './lib/usePutAway';
import { useRunAgain } from './lib/useRunAgain';
import { useRunTask } from './lib/useRunTask';
import { useSidebar } from './lib/useSidebar';
import { useSignIn, useSignOut } from './lib/useSignIn';
import { useSubagentPane } from './lib/useSubagentPane';
import { useThreadKeys } from './lib/useThreadKeys';
import { forgetProject, forgetThread, useThreadMemory } from './lib/useThreadMemory';
import { suggestSettle, useThreadRequests } from './lib/useThreadRequests';
import { useThreadTitle } from './lib/useThreadTitle';
import { useViewOpeners } from './lib/useViewOpeners';
import { useViewState } from './lib/useViewState';
import { initialState, type State } from './state';
import { createPageStore } from './state/pageStore';

/** Only a page without a session needs it. */
const Login = lazyAgain(() => import('./components/Login').then((m) => ({ default: m.Login })));

export { keysTaken, popupOpen, sessionsUpdate } from './lib/overlays';

/** Opened at the start address, the app comes back to the view last shown; every view below reads the fragment. */
const atLastView = (): State => {
  restoreLastView();
  const selectedId = hashSelection();
  return { ...initialState, selectedId, since: lookedAt(selectedId) };
};

/** The page, with its state from the service: that is outside React, and each part reads its own fact of it (lib/page.ts). */
export default function App() {
  const [{ store, texts }] = useState(() => {
    const texts = createTexts();
    return { store: createPageStore(atLastView(), texts), texts };
  });
  return (
    <Page value={store}>
      <GrowingTexts value={texts}>
        <TooltipProvider delay={400}>
          <Views />
        </TooltipProvider>
      </GrowingTexts>
    </Page>
  );
}

/**
 * What the owner opened and what a press does: one hook for each subject, `select` (the move to a Thread or Home, where
 * the subjects meet), and the layout. Each import above says what its file holds.
 */
function Views() {
  const main = useRef<HTMLDivElement>(null);
  const api = useApi();
  const store = useStore();
  const size = usePageSize();
  const { phone, narrow } = size;
  const noticeLine = useNoticeLine();
  const { setNotice } = noticeLine;
  const { searchOpen, searchOpener, listActions, closeSearch } = useListView();
  const { filter, setFilter, filterActions } = useProjectFilter();
  const view = useViewState();
  const { settingsOpen, agentView } = view;
  const { leaveFor } = view.set;
  const [renaming, setRenaming] = useState<Renaming | null>(null);

  const signIn = useSignIn(api);
  const { auth } = signIn;
  const sidebar = useSidebar({ auth, size });
  const { closeSidebar } = sidebar;
  /** As another view opens, the list of threads gives its place back. */
  const closeList = useCallback(() => {
    closeSearch();
    closeSidebar();
  }, [closeSearch, closeSidebar]);
  const { editProject, projectActions, projectDialog } = useProjectDialog(closeList);
  const memory = useThreadMemory(auth);
  const { recentTasks, keepLeft } = memory;
  const catalog = useCatalog(api, auth, setNotice);
  const { meta, checkVersion } = catalog;
  const live = useLiveThreads({ api, signIn, memory, view, checkVersion, setNotice, setFilter });

  const threadDialogs = useThreadDialogs();
  const { unsaved, askActions } = threadDialogs;
  const code = usePageCode({ view, threadDialogs, onCodeLost: catalog.onCodeLost });
  // The Thread that was chosen, until its message box took the focus (useChosenFocus).
  const focusTask = useRef<string | null>(null);
  const { logout, onAuthLost } = useSignOut({ api, signIn, memory, view });

  // A move between views (a Task, Settings, Routines) adds a history entry, so Back and
  // Forward retrace it; a correction the app makes on its own (a stale or unknown fragment) replaces the entry.
  const pushView = useRef(false);
  const select = useCallback(
    (id: string | null) => {
      pushView.current = true;
      // Choosing a Task is an invitation to type: its composer takes focus, except on a touch screen, where a keyboard would rise over the conversation.
      if (id && !window.matchMedia(COARSE).matches) focusTask.current = id;
      keepLeft(id);
      store.dispatch({ type: 'select', id, cached: id ? recentTasks.get(id) : undefined, since: lookedAt(id) });
      setNotice(null);
      closeList();
      leaveFor(id);
    },
    [keepLeft, recentTasks, store, setNotice, closeList, leaveFor],
  );
  const openTask = useCallback((id: string) => select(id), [select]);
  const { goHome, homeFocus } = useGoHome(select);
  const showAgent = useSubagentPane({ view, pushView });
  const openers = useViewOpeners({ view, pushView, code, closeSidebar: closeList, searchOpener });
  const { closeView, openAccount, openModels, openSettingsPage, showRoutines, viewActions } = openers;
  const newRoutine = useCallback((projectId: string) => showRoutines(projectId, true), [showRoutines]);
  const providers = useProviderBars(meta);
  const { mismatched } = providers;
  const drafts = useNewTask({ api, catalog, view, select, noticeLine, code });
  const { startTask, latestStartTask, createTask } = drafts;
  const openNewTask = useOpenNew({
    mismatched,
    select,
    startTask,
    filter,
    draftProject: view.newTask?.projectId,
    onAddProject: projectActions.onAddProject,
  });
  useThreadKeys({ auth, openNewTask, filter, select });

  const tasks = useRunTask(setNotice);
  const { busyTasks, runTask } = tasks;
  const requests = useThreadRequests({ api, runTask, select, markLooked: live.markLooked });
  const { putAwayActions, ...putAway } = usePutAway({ api, runTask, select, unsaved });
  const { rerun, againActions } = useRunAgain({ api, runTask, select, latestStartTask });
  const { titleToasts, titleActions } = useThreadTitle({ api, runTask, renaming, setRenaming });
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
  const actions: WorkspaceActions = useMemo(
    () => ({
      ...listActions,
      ...projectActions,
      ...filterActions,
      ...sidebar.toggleActions,
      ...viewActions,
      onNewTask: openNewTask,
      onHome: goHome,
      onSuggestSettle: () => suggestSettle(api, setNotice),
    }),
    [
      listActions,
      projectActions,
      filterActions,
      sidebar.toggleActions,
      viewActions,
      openNewTask,
      goHome,
      api,
      setNotice,
    ],
  );
  const openUsage = useOpenUsage(phone, goHome);
  const leading = useLeading(phone, goHome);
  const bars = {
    providers,
    noticeLine,
    onAccount: settingsOpen ? undefined : openAccount,
    onSettingsPage: openSettingsPage,
  };

  const followers = (
    <PageFollowers
      auth={auth}
      mismatched={mismatched}
      markLooked={live.markLooked}
      view={view}
      openers={openers}
      pushView={pushView}
      select={select}
      startTask={startTask}
      meta={meta}
    />
  );
  if (auth !== 'in')
    return (
      <>
        {followers}
        {auth === 'checking' ? (
          <Checking />
        ) : (
          <Suspense fallback={<Checking />}>
            <Login logoutError={signIn.logoutError} onLoggedIn={signIn.onLoggedIn} />
          </Suspense>
        )}
      </>
    );

  return (
    <>
      {followers}
      <PageContexts
        catalog={catalog}
        narrow={narrow}
        openUsage={openUsage}
        openAccount={openAccount}
        openModels={openModels}
        filter={filter}
        openTask={openTask}
        taskActions={taskActions}
      >
        <PaneView view={view} searchOpen={searchOpen} mismatched={mismatched} code={code}>
          <PageFrame
            phone={phone}
            sidebar={sidebar}
            settingsOpen={settingsOpen}
            actions={actions}
            catalog={catalog}
            narrow={narrow}
          >
            <div
              id="main"
              ref={main}
              tabIndex={-1}
              className="relative flex min-h-0 min-w-0 flex-1 flex-col outline-hidden"
            >
              <PageBars {...bars} place="view" />
              {/* A container, so that what is in it can take a part of the height that the bars above leave (cqh). */}
              <div className="relative flex min-h-0 flex-1 flex-col [container-type:size]">
                <FloatingNotices
                  area={main}
                  updated={catalog.updated}
                  titleToasts={titleToasts}
                  lastPutAway={putAway.lastPutAway}
                  covered={sidebar.covers}
                  tasks={tasks}
                  setNotice={setNotice}
                  code={code}
                />
                <MainPane
                  code={code}
                  leading={leading}
                  focusTask={focusTask}
                  onSend={createTask}
                  onNotice={setNotice}
                  onAccount={openAccount}
                  onHome={goHome}
                  onProject={startTask}
                  onAddProject={projectActions.onAddProject}
                  onRoutine={newRoutine}
                  thread={
                    code.views && (
                      <code.views.ThreadPanes
                        memory={recentTasks}
                        live={live}
                        onAuthLost={onAuthLost}
                        changesRequest={unsaved.changesRequest}
                        leading={leading}
                        agentView={agentView}
                        onSubagent={showAgent}
                        focusTask={focusTask}
                      />
                    )
                  }
                />
                <div className="contents" inert={searchOpen}>
                  <SettingsOver view={view} onClose={closeView} onLogout={logout} />
                  <RoutinesOver view={view} leading={leading} onOpenTask={openTask} onClose={closeView} />
                </div>
                <ListPage>
                  <Home
                    catalog={catalog}
                    actions={actions}
                    views={code.views}
                    bars={bars}
                    question={unsaved.rowGuard}
                    rail={!sidebar.open && !phone}
                    phone={phone}
                    takeFocusRef={homeFocus}
                    onStart={startTask}
                    onRoutines={showRoutines}
                    onNotice={setNotice}
                  />
                </ListPage>
                <LoadingVeil />
              </div>
            </div>
          </PageFrame>
        </PaneView>
        <ProjectDialogs
          {...projectDialog}
          onHome={goHome}
          onFilter={filterActions.onFilter}
          onRoutines={showRoutines}
          onRemoved={(id) => forgetProject(memory, id)}
        />
        <ThreadDialogs
          dialogs={threadDialogs}
          views={code.views}
          tasks={tasks}
          rerun={rerun}
          onDeleted={(id) => forgetThread(memory, id)}
        />
      </PageContexts>
    </>
  );
}

/** The list of threads in the full width: on Home, and over another view while something is searched. */
function ListPage({ children }: Readonly<{ children: ReactNode }>) {
  const shown = usePane((pane) => pane.listShown);
  return (
    shown && (
      <Contained what="Home" of="home">
        {children}
      </Contained>
    )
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
