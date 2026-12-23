import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Settings } from '../api';
import { cn } from '../lib/cn';
import { loadMotion, markMotionNoticed, motionNoticeDue } from '../lib/motion';
import { loadTheme } from '../lib/theme';
import { BAR_BOX, Note, Spinner, VIEW_BAR, useApp, useMedia, useScrolled, ScrollSentinel } from './common';
import { SETTINGS_PAGES, SettingsRail, pageMatches, pagePath, settingSearch, type SettingsPage } from './SettingsNav';
import { AlertsPage, searchAlerts } from './settings/alerts';
import { ArchivedPage } from './settings/archived';
import { BackgroundAIPage, searchBackgroundAI } from './settings/background-ai';
import { BackupsPage, searchBackups } from './settings/backups';
import { BrowserPage, searchBrowser } from './settings/browser';
import { ComposerPage, searchComposer } from './settings/composer';
import { CopilotPage, accountProviders } from './settings/copilot';
import { FeaturesPage, featureHidden, searchFeatures } from './settings/features';
import { GitPage, searchGit } from './settings/git';
import { GitLabPage } from './settings/gitlab';
import { HealthPage } from './settings/health';
import { ModelsPage, searchModels } from './settings/models';
import { NewTasksPage, searchNewTasks } from './settings/new-tasks';
import { OutputStylesPage, searchOutputStyles } from './settings/output-styles';
import { useSettingsSave, type Catalog } from './settings/parts';
import { PipelinesPage, searchPipelines } from './settings/pipelines';
import { ProvidersPage } from './settings/providers';
import { SddPage, searchSdd } from './settings/sdd';
import { SessionStatsPage } from './settings/session-stats';
import { pageAttention, pageSummary } from './settings/summary';
import { UamPage, searchUam } from './settings/uam';
import { WorktreesPage, searchWorktrees, useProjectFolder } from './settings/worktrees';
import { FieldHelpProvider } from './TaskDefaults';
import { Button } from './ui/button';
import { Tip } from './ui/tooltip';
import { restartOffered } from '../lib/restart';

/** Minimum Settings pane width for the rail beside the page (keeps >= 512px for cards beside the 256px rail). */
const WIDE_PX = 768;
const WIDE = `(min-width: ${WIDE_PX}px)`;

/** What Find a setting looks through, in the order it lists the settings. Each page names its own. */
const SEARCHES = [
  searchNewTasks,
  searchComposer,
  searchWorktrees,
  searchSdd,
  searchFeatures,
  searchModels,
  searchBackgroundAI,
  searchPipelines,
  searchGit,
  searchOutputStyles,
  searchUam,
  searchAlerts,
  searchBackups,
  searchBrowser,
];

/** The pages this server can fill; the others are left out of the rail. */
function offeredPages(meta: Catalog, settings: Settings): readonly (typeof SETTINGS_PAGES)[number][] {
  return SETTINGS_PAGES.filter((p) => {
    if (p.id === 'copilot') return !meta || accountProviders(meta).length > 0;
    return !featureHidden(p.id, settings);
  });
}

/** The pages mounted only while on screen. */
const ON_SCREEN_ONLY: readonly SettingsPage[] = [
  'archived',
  'gitlab',
  'worktrees',
  'session-stats',
  'backups',
  'health',
  'alerts',
];

/**
 * Whether a page's cards are in the tree: on screen, or shown once before and kept (hidden) with its forms and lists;
 * Background AI from the start, since the rail's dot reads it.
 */
function pageMounted(id: SettingsPage, on: boolean, visited: ReadonlySet<SettingsPage>): boolean {
  if (on) return true;
  if (ON_SCREEN_ONLY.includes(id)) return false;
  return id === 'background-ai' || visited.has(id);
}

/** One page in the scroll area: its breadcrumb while searching (a button to open it), then its cards. */
function PageSlot({
  page,
  on,
  searching,
  onOpen,
  children,
}: Readonly<{
  page: (typeof SETTINGS_PAGES)[number];
  on: boolean;
  searching: boolean;
  onOpen: (id: SettingsPage) => void;
  children: ReactNode;
}>) {
  let head: ReactNode = null;
  if (searching) {
    head = (
      <Button size="xs" className="h-auto gap-1 self-start px-1 font-normal text-muted" onClick={() => onOpen(page.id)}>
        {pagePath(page) !== page.label && (
          <>
            {page.group.label}
            <ChevronRight aria-hidden="true" className="size-3.5" />
          </>
        )}
        <span className="font-medium text-ink">{page.label}</span>
      </Button>
    );
  }
  return (
    <div hidden={!on} className="flex flex-col gap-4">
      {head}
      {children}
    </div>
  );
}

/**
 * The Settings view (issue #183): a page in the main pane, not a dialog, reached from the
 * sidebar's gear and `#settings`. A change shows at once and is saved through PATCH; a
 * refusal puts the old value back and says why. Each page is a module of `settings/`.
 */
export function SettingsView({
  onClose,
  onLogout,
  tokenPricesRequest = 0,
  focusAccount,
  focusModels = false,
  focusSdd,
  focusPage,
}: Readonly<{
  onClose: () => void;
  onLogout?: () => void;
  tokenPricesRequest?: number;
  focusAccount?: string;
  /** Opened on Models (the model menu's Manage). */
  focusModels?: boolean;
  /** Opened on SDD with its extensions list on this Project (Manage in the Feature panel and Project settings). */
  focusSdd?: string;
  /** Opened on this page (the full disk line's link). */
  focusPage?: SettingsPage;
}>) {
  const { settings, meta, loaded } = useApp();
  const { saving, error, save, saveList, saveChecked } = useSettingsSave();
  const projectFolder = useProjectFolder();
  // Measure the available width inside the safe area before placing the Settings rail beside the cards.
  const mediaWide = useMedia(WIDE);
  const [paneWidth, setPaneWidth] = useState(0);
  const paneRef = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const measure = () => setPaneWidth(Math.floor(el.getBoundingClientRect().width));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w !== undefined) setPaneWidth(Math.floor(w));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const wide = paneWidth > 0 ? paneWidth >= WIDE_PX : mediaWide;
  // Opened for Token costs, or on a provider's account (`focusAccount`, the blocked app's Open Settings); none is the
  // phone's list, or Features beside the rail.
  const [chosen, setPage] = useState<SettingsPage | null>(() => {
    if (tokenPricesRequest || focusModels) return 'models';
    // A custom provider's key is in Custom providers (lib/failure recovery `providers`).
    if (focusAccount) return focusAccount === 'providers' ? 'providers' : 'copilot';
    if (focusSdd) return 'sdd';
    return focusPage ?? null;
  });
  // A page this server cannot fill (SDD, Backups, an account) leaves the rail; a link to it, or its open page, shows
  // Features instead.
  const pages = offeredPages(meta, settings);
  const page = chosen && !pages.some((p) => p.id === chosen) ? 'features' : chosen;
  const shown = page ?? (wide ? 'features' : null);
  const [query, setQuery] = useState('');
  const searching = !!query.trim();
  // Pages shown once stay mounted (hidden), so their forms and lists survive moving between pages.
  const [visited, setVisited] = useState<ReadonlySet<SettingsPage>>(() => new Set(page ? [page] : []));
  const [handledPriceRequest, setHandledPriceRequest] = useState(tokenPricesRequest);
  if (handledPriceRequest !== tokenPricesRequest) {
    setHandledPriceRequest(tokenPricesRequest);
    if (tokenPricesRequest) {
      setPage('models');
      setQuery('');
    }
  }
  const scrollArea = useRef<HTMLDivElement>(null);
  // Each page opens at its top. A phone hides the area under its list, and a hidden area takes no new place: this runs
  // once the page is on screen, before what brings one setting into view.
  useEffect(() => {
    if (scrollArea.current) scrollArea.current.scrollTop = 0;
  }, [shown]);
  useEffect(() => {
    if (!tokenPricesRequest || !loaded) return;
    const title = scrollArea.current?.querySelector<HTMLElement>('#token-prices-title');
    title?.focus({ preventScroll: true });
    title?.scrollIntoView({ block: 'start' });
  }, [tokenPricesRequest, loaded]);
  // The account's card title takes focus once the catalogs list the provider.
  const accountTitle = focusAccount && meta ? `account-${focusAccount}-title` : null;
  useEffect(() => {
    if (!accountTitle) return;
    const title = document.getElementById(accountTitle);
    title?.focus({ preventScroll: true });
    title?.scrollIntoView({ block: 'start' });
  }, [accountTitle]);
  // The refused save's line follows every page, often far below the control: it comes into view, and takes focus unless the owner types in a field to retry.
  const errorNote = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const note = errorNote.current;
    if (!error || !note) return;
    note.scrollIntoView({ block: 'nearest' });
    if (!document.activeElement?.matches('input, textarea')) note.focus({ preventScroll: true });
  }, [error]);
  const [motion, setMotion] = useState(loadMotion);
  // The one-time reduced-motion dot on This browser, due when Settings opens and gone once that page has been on screen.
  const [motionDue] = useState(motionNoticeDue);
  const [theme, setTheme] = useState(loadTheme);
  const [scrolled, sentinel] = useScrolled();
  const [utilityPaused, setUtilityPaused] = useState(false);
  // Background AI purposes paused after unusable answers, and when they resume.
  const [pausedPurposes, setPausedPurposes] = useState<{ purposes: string[]; resetsAt: string }>({
    purposes: [],
    resetsAt: '',
  });
  const onPausedPurposes = useCallback(
    (purposes: string[], resetsAt: string) => setPausedPurposes({ purposes, resetsAt }),
    [],
  );
  const repliesPaused = settings.suggest_replies !== false && pausedPurposes.purposes.includes('suggest-replies');
  // A phone opening a page moves focus to its back button; going back returns it to the page's row.
  const back = useRef<HTMLButtonElement>(null);
  const returnTo = useRef<SettingsPage | null>(null);
  useEffect(() => {
    if (wide) return;
    if (page) back.current?.focus();
    else if (returnTo.current)
      document.querySelector<HTMLElement>(`[data-settings-page="${returnTo.current}"]`)?.focus();
    returnTo.current = null;
  }, [page, wide]);
  const [jump, setJump] = useState<string>();
  useEffect(() => {
    const area = scrollArea.current;
    if (!jump || !area || searching || !shown) return;
    // Some cards (notably Worktrees) read their data after the page opens.
    let target: HTMLElement | null = null;
    const key = CSS.escape(jump);
    const observer = new MutationObserver(locate);
    function locate() {
      const row = area?.querySelector<HTMLElement>(`[data-setting="${key}"]`);
      target =
        row?.querySelector<HTMLElement>('[role="switch"], [role="radio"][aria-checked="true"]') ??
        area?.querySelector<HTMLElement>(`#${key}`) ??
        null;
      if (!target) return;
      observer.disconnect();
      target.dataset.settingMatch = '';
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'center' });
    }
    observer.observe(area, { childList: true, subtree: true });
    locate();
    return () => {
      observer.disconnect();
      if (target) delete target.dataset.settingMatch;
    };
  }, [jump, searching, shown]);
  function open(id: SettingsPage, target?: string) {
    setJump(target);
    setPage(id);
    setQuery('');
    if (scrollArea.current) scrollArea.current.scrollTop = 0;
  }

  const attention = pageAttention({
    settings,
    meta,
    restart: restartOffered(meta?.service),
    utilityPaused,
    pausedPurposes: pausedPurposes.purposes,
    repliesPaused,
    motionNotice: motionDue && !visited.has('browser'),
  });
  const summary = pageSummary({ settings, meta, theme });
  // Use only public labels and options. Reading mounted fields would miss unvisited pages and index private drafts.
  const { results, add } = settingSearch(query, pages);
  if (searching) for (const search of SEARCHES) search(add, { settings, meta, theme, motion, access: !!onLogout });
  const matches = searching
    ? pages.filter((p) => results.some((r) => r.page === p.id) || pageMatches(p, query, summary[p.id]))
    : pages;
  let onScreen: SettingsPage[] = [];
  if (searching && wide) onScreen = matches.map((p) => p.id);
  else if (shown) onScreen = [shown];
  const visible = new Set(onScreen);
  if ([...visible].some((id) => !visited.has(id))) setVisited(new Set([...visited, ...visible]));
  const motionSeen = motionDue && visited.has('browser');
  useEffect(() => {
    if (motionSeen) markMotionNoticed();
  }, [motionSeen]);
  const railCurrent = searching ? (matches[0]?.id ?? null) : shown;
  const current = pages.find((p) => p.id === shown);

  // Each page's cards. Archived, GitLab and Projects & worktrees mount only while on screen, as does
  // Token costs on Models; Background AI from the start (the rail's dot reads it); the rest from their first showing,
  // then stay mounted, hidden.
  const cards: Record<SettingsPage, ReactNode> = {
    features: <FeaturesPage saving={saving} save={save} open={open} />,
    'new-tasks': <NewTasksPage saving={saving} save={save} />,
    composer: (
      <ComposerPage saving={saving} save={save} repliesPaused={repliesPaused} resetsAt={pausedPurposes.resetsAt} />
    ),
    worktrees: <WorktreesPage saving={saving} save={save} folder={projectFolder} />,
    sdd: <SddPage saveChecked={saveChecked} project={focusSdd} />,
    archived: <ArchivedPage />,
    git: <GitPage saving={saving} save={save} />,
    pipelines: <PipelinesPage saving={saving} save={save} />,
    models: <ModelsPage saving={saving} save={save} onScreen={visible.has('models')} />,
    'background-ai': (
      <BackgroundAIPage
        onScreen={visible.has('background-ai')}
        saving={saving}
        save={save}
        onPaused={setUtilityPaused}
        onPausedPurposes={onPausedPurposes}
      />
    ),
    providers: <ProvidersPage saving={saving} saveList={saveList} />,
    copilot: <CopilotPage />,
    gitlab: <GitLabPage saving={saving} saveList={saveList} />,
    'output-styles': <OutputStylesPage saving={saving} save={save} />,
    uam: <UamPage saving={saving} saveChecked={saveChecked} onScreen={visible.has('uam')} onLogout={onLogout} />,
    health: <HealthPage searching={searching} open={open} />,
    alerts: <AlertsPage />,
    backups: <BackupsPage open={open} />,
    'session-stats': <SessionStatsPage />,
    browser: <BrowserPage theme={theme} setTheme={setTheme} motion={motion} setMotion={setMotion} />,
  };
  return (
    <FieldHelpProvider>
      <div ref={paneRef} className={cn('flex min-h-0 flex-1 flex-col', 'animate-rise')}>
        <header className={VIEW_BAR} data-scrolled={((wide || shown) && scrolled) || undefined}>
          <div className={BAR_BOX}>
            <div className="flex min-w-0 flex-1 items-center gap-1">
              {!wide && current ? (
                <>
                  <Tip label="All settings">
                    <Button
                      ref={back}
                      size="icon-md"
                      aria-label="All settings"
                      className="-ml-1 text-muted"
                      onClick={() => {
                        returnTo.current = current.id;
                        setPage(null);
                      }}
                    >
                      <ChevronLeft />
                    </Button>
                  </Tip>
                  <h1 className="min-w-0 truncate text-title text-ink">
                    {current.label}
                    <span className="sr-only"> · Settings</span>
                  </h1>
                </>
              ) : (
                <h1 className="shrink-0 text-title text-ink">Settings</h1>
              )}
            </div>
            {saving && <Spinner className="shrink-0" />}
            <Tip label="Close settings">
              <Button size="icon-md" aria-label="Close settings" className="text-muted" onClick={onClose}>
                <X />
              </Button>
            </Tip>
          </div>
        </header>
        <div className="flex min-h-0 flex-1">
          {(wide || !shown) && (
            <SettingsRail
              pages={matches}
              results={results}
              current={railCurrent}
              query={query}
              onQuery={(value) => {
                setJump(undefined);
                setQuery(value);
              }}
              onOpen={open}
              attention={attention}
              summary={summary}
              list={!wide}
            />
          )}
          {/* Mounted under the phone's list too: hidden cards keep their forms, and Background AI keeps reading today's state for the rail. */}
          <div
            ref={scrollArea}
            onBlur={(e) => {
              if (e.target.hasAttribute('data-setting-match')) setJump(undefined);
            }}
            hidden={!shown && !wide}
            className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain [scrollbar-gutter:stable] [&_[data-setting-match]]:outline-2 [&_[data-setting-match]]:outline-offset-4 [&_[data-setting-match]]:outline-focus"
          >
            <ScrollSentinel sentinelRef={sentinel} />
            <div
              className={cn(
                'flex w-full min-w-0 flex-col py-4',
                wide ? 'px-4 md:pr-6 md:pl-2' : 'px-4 md:px-6',
                searching ? 'gap-6' : 'gap-4',
                !wide &&
                  !searching &&
                  '[&_[data-page-head]:has(>:last-child:empty)]:hidden [&_[data-page-help]]:block [&_[data-page-title]]:hidden',
              )}
            >
              {searching && visible.size === 0 && <Note role="status">No setting matches “{query.trim()}”.</Note>}
              {pages.map((p) => {
                const on = visible.has(p.id);
                if (!pageMounted(p.id, on, visited)) return null;
                return (
                  <PageSlot key={p.id} page={p} on={on} searching={searching} onOpen={open}>
                    {cards[p.id]}
                  </PageSlot>
                );
              })}
              {error && (
                <div ref={errorNote} tabIndex={-1} className="outline-hidden">
                  <Note tone="error" role="alert">
                    {error}
                  </Note>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </FieldHelpProvider>
  );
}
