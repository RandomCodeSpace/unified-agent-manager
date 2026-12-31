import { useBackButton } from '@nodaic/ui';
import { ViewBar } from './ui/viewBar';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Activity, memo, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useApi } from '../ApiContext';
import type { UtilityLog } from '../api';
import { cn } from '../lib/cn';
import { loadMotion, markMotionNoticed, motionNoticeDue } from '../lib/motion';
import { loadTheme } from '../lib/theme';
import { Note, Spinner, useApp, useMedia } from './common';
import { SettingsRail, pageMatches, pagePath, type SETTINGS_PAGES, type SettingsPage } from './SettingsNav';
import { AlertsPage } from './settings/alerts';
import { ArchivedPage } from './settings/archived';
import { BackgroundAIPage } from './settings/background-ai';
import { BackupsPage } from './settings/backups';
import { BrowserPage } from './settings/browser';
import { ComposerPage } from './settings/composer';
import { CopilotPage } from './settings/copilot';
import { FeaturesPage } from './settings/features';
import { MyBrowserPage } from './settings/my-browser';
import { MyComputerPage } from './settings/my-computer';
import { findSettings, offeredPages } from './settings/find';
import { GitPage } from './settings/git';
import { GitLabPage } from './settings/gitlab';
import { HealthPage } from './settings/health';
import { ModelsPage } from './settings/models';
import { NewTasksPage } from './settings/new-tasks';
import { OutputStylesPage } from './settings/output-styles';
import { useSettingsSave } from './settings/parts';
import { PipelinesPage } from './settings/pipelines';
import { ProvidersPage } from './settings/providers';
import { SessionStatsPage } from './settings/session-stats';
import { pageAttention, pageSummary } from './settings/summary';
import { UamPage } from './settings/uam';
import { WorktreesPage, useProjectFolder } from './settings/worktrees';
import { FieldHelpProvider } from './TaskDefaults';
import { Button } from './ui/button';
import { Tip } from './ui/tooltip';
import { restartOffered } from '../lib/restart';

/**
 * Room for the rail beside the page: the window of Settings takes 92 % of this width (app/SettingsAndRoutines.tsx), 768px
 * inside its border, which keeps 512px for the cards beside the rail of 256px. Asked as a fact, so nothing is measured.
 */
const WIDE = '(min-width: 837px)';

/** The pages mounted only while on screen. */
const ON_SCREEN_ONLY: readonly SettingsPage[] = [
  'archived',
  'gitlab',
  'worktrees',
  'session-stats',
  'backups',
  'health',
  'alerts',
  'my-browser',
  'my-computer',
];

/**
 * One page in the scroll area: its breadcrumb while searching (a button to open it), then its cards. A page that is not on
 * screen keeps its forms and lists, but it does not run: no clock, no request, and nothing new is drawn until it shows.
 */
const PageSlot = memo(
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
        // The words start at the edge of the headings below, which have the same padding.
        <div className="px-1">
          <Button size="xs" flush tone="neutral" onClick={() => onOpen(page.id)}>
            {pagePath(page) !== page.label && (
              <>
                {page.group.label}
                <ChevronRight aria-hidden="true" className="size-3.5" />
              </>
            )}
            <span className="font-medium text-ink">{page.label}</span>
          </Button>
        </div>
      );
    }
    return (
      <Activity mode={on ? 'visible' : 'hidden'}>
        <div className="flex flex-col gap-4">
          {head}
          {children}
        </div>
      </Activity>
    );
  },
  (was, now) => !was.on && !now.on,
);

/**
 * The Settings view (issue #183): a page in the main pane, not a dialog, reached from the
 * sidebar's gear and `#settings`. A change shows at once and is saved through PATCH; a
 * refusal puts the old value back and says why. Each page is a module of `settings/`.
 */
export function SettingsView({
  close,
  onLogout,
  tokenPricesRequest = 0,
  focusAccount,
  focusModels = false,
  focusPage,
  focusSetting,
}: Readonly<{
  /** The button that closes the window. */
  close?: ReactNode;
  onLogout?: () => void;
  tokenPricesRequest?: number;
  focusAccount?: string;
  /** Opened on Models (the model menu's Manage). */
  focusModels?: boolean;
  /** Opened on this page (the full disk line's link, a setting found in the sidebar's search). */
  focusPage?: SettingsPage;
  /** Opened at this setting of the page. */
  focusSetting?: string;
}>) {
  const { settings, meta, loaded } = useApp();
  const { saving, error, save, saveList, saveChecked } = useSettingsSave();
  const projectFolder = useProjectFolder();
  const wide = useMedia(WIDE);
  // Opened for Token costs, or on a provider's account (`focusAccount`, the blocked app's Open Settings); none is the
  // phone's list, or Features beside the rail.
  const [chosen, setPage] = useState<SettingsPage | null>(() => {
    if (tokenPricesRequest || focusModels) return 'models';
    // A custom provider's key is in Custom providers (lib/failure recovery `providers`).
    if (focusAccount) return focusAccount === 'providers' ? 'providers' : 'copilot';
    return focusPage ?? null;
  });
  // A page this server cannot fill (Backups, an account) leaves the rail; a link to it, or its open page, shows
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
  // Background AI today, for the marks in the rail: paused at its limit, or some of its purposes (joined by commas, so
  // that the same answer draws nothing) after unusable answers. Read once here; its own page reads it again and again.
  const api = useApi();
  const [utilityPaused, setUtilityPaused] = useState(false);
  const [purposes, setPurposes] = useState('');
  const [resetsAt, setResetsAt] = useState('');
  // The page can answer before the first read does: then that read is old.
  const newer = useRef(false);
  const onToday = useCallback((today: UtilityLog['today']) => {
    newer.current = true;
    setUtilityPaused(today.paused);
    setPurposes(today.paused_purposes?.join(',') ?? '');
    setResetsAt(today.resets_at);
  }, []);
  useEffect(() => {
    let over = false;
    newer.current = false;
    api.utility(undefined, 1).then(
      (log) => over || newer.current || onToday(log.today),
      () => {},
    );
    return () => {
      over = true;
    };
  }, [api, onToday]);
  const pausedPurposes = purposes ? purposes.split(',') : [];
  const repliesPaused = settings.suggest_replies !== false && pausedPurposes.includes('suggest-replies');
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
  const toList = () => {
    returnTo.current = page;
    setPage(null);
  };
  useBackButton(!wide && !!page, toList);
  const [jump, setJump] = useState(focusSetting);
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
        row?.querySelector<HTMLElement>('[role="switch"], input[type="radio"]:checked') ??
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
    pausedPurposes,
    repliesPaused,
    motionNotice: motionDue && !visited.has('browser'),
  });
  const summary = pageSummary({ settings, meta, theme });
  const results = findSettings(query, { settings, meta, theme, motion, access: !!onLogout });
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

  // Each page's cards. The pages of ON_SCREEN_ONLY are there only while on screen, as is Token costs on Models; the rest
  // from their first showing, then they stay, hidden.
  const cards: Record<SettingsPage, ReactNode> = {
    features: <FeaturesPage saving={saving} save={save} open={open} />,
    'new-tasks': <NewTasksPage saving={saving} save={save} />,
    composer: <ComposerPage saving={saving} save={save} repliesPaused={repliesPaused} resetsAt={resetsAt} />,
    worktrees: <WorktreesPage saving={saving} save={save} folder={projectFolder} />,
    archived: <ArchivedPage />,
    git: <GitPage saving={saving} save={save} />,
    pipelines: <PipelinesPage saving={saving} save={save} />,
    models: <ModelsPage saving={saving} save={save} onScreen={visible.has('models')} />,
    'background-ai': <BackgroundAIPage saving={saving} save={save} onToday={onToday} />,
    providers: <ProvidersPage saving={saving} saveList={saveList} />,
    copilot: <CopilotPage />,
    gitlab: <GitLabPage saving={saving} saveList={saveList} />,
    'output-styles': <OutputStylesPage saving={saving} save={save} />,
    uam: <UamPage saving={saving} saveChecked={saveChecked} onLogout={onLogout} />,
    health: <HealthPage searching={searching} open={open} />,
    alerts: <AlertsPage />,
    'my-browser': <MyBrowserPage saving={saving} save={save} />,
    'my-computer': <MyComputerPage />,
    backups: <BackupsPage open={open} />,
    'session-stats': <SessionStatsPage />,
    browser: <BrowserPage theme={theme} setTheme={setTheme} motion={motion} setMotion={setMotion} />,
  };
  return (
    <FieldHelpProvider>
      <div className="flex min-h-0 flex-1 flex-col">
        <ViewBar of={scrollArea}>
          <div className="flex min-w-0 flex-1 items-center gap-1">
            {!wide && current ? (
              <>
                <Tip label="All settings">
                  <Button
                    ref={back}
                    size="icon-md"
                    aria-label="All settings"
                    className="-ml-1"
                    tone="neutral"
                    onClick={toList}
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
          {close}
        </ViewBar>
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
          {/* It stays under the phone's list, so that hidden cards keep their forms. */}
          <div
            ref={scrollArea}
            onBlur={(e) => {
              if (e.target.hasAttribute('data-setting-match')) setJump(undefined);
            }}
            hidden={!shown && !wide}
            className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain [scrollbar-gutter:stable] [&_[data-setting-match]]:outline-2 [&_[data-setting-match]]:outline-offset-4 [&_[data-setting-match]]:outline-focus"
          >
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
                if (!on && (ON_SCREEN_ONLY.includes(p.id) || !visited.has(p.id))) return null;
                return (
                  <PageSlot key={p.id} page={p} on={on} searching={searching} onOpen={open}>
                    {cards[p.id]}
                  </PageSlot>
                );
              })}
              {error && (
                <div ref={errorNote} tabIndex={-1}>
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
