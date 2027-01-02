import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { useApi } from '../ApiContext';
import type { Health, UtilityLog } from '../api';
import { loadMotion, markMotionNoticed, motionNoticeDue } from '../lib/motion';
import { restartOffered } from '../lib/restart';
import { writeJSON } from '../lib/storage';
import { loadTheme } from '../lib/theme';
import { SETTINGS_PAGE_KEY, SETTINGS_WIDE, type SettingsPlace } from '../lib/useViewState';
import { useApp, useMedia } from './common';
import { SETTINGS_PAGES, SettingsList, pageMatches, settingsPage, shownPages } from './SettingsNav';
import { AccessPage } from './settings/access';
import { AccountsPage } from './settings/accounts';
import { AlertsPage } from './settings/alerts';
import { ArchivedPage } from './settings/archived';
import { BackgroundAIPage } from './settings/background-ai';
import { BackupsPage } from './settings/backups';
import { ComputerPage } from './settings/computer';
import { ConversationPage } from './settings/conversation';
import { FeaturesPage } from './settings/features';
import { findSettings } from './settings/find';
import { GitPage } from './settings/git';
import { HealthPage } from './settings/health';
import { LookPage } from './settings/look';
import { ModelsPage } from './settings/models';
import { NewThreadsPage } from './settings/new-threads';
import { PageHead } from './common/PageHead';
import { PageFrameContext } from './settings/parts';
import { SettingsRows } from './settings/save';
import { SessionStatsPage } from './settings/session-stats';
import { pageStates, pageWords } from './settings/summary';
import { WorktreesPage } from './settings/worktrees';

/** Background AI today, for the word at its page and at Suggest replies: read once here, and again and again by its page. */
function useToday() {
  const api = useApi();
  const [today, setToday] = useState<UtilityLog['today'] | null>(null);
  useEffect(() => {
    let over = false;
    api.utility(undefined, 1).then(
      // The page can answer before this read does: then this one is old.
      (log) => over || setToday((now) => now ?? log.today),
      () => {},
    );
    return () => {
      over = true;
    };
  }, [api]);
  return [today, setToday] as const;
}

/**
 * Settings: what its window shows, with the list of its pages and the open one. A phone shows the list first, then a
 * page. Each page is a file of `settings/`, and only the open one is there; what is typed in one is `kept` as data.
 */
export function SettingsView({
  at,
  kept,
  close,
  onPage,
  onClose,
  onLogout,
}: Readonly<{
  at: SettingsPlace;
  kept: Map<string, unknown>;
  /** The button of the window. */
  close: ReactElement;
  /** Another page; `step` when Back takes that back. */
  onPage: (page: string, step?: boolean) => void;
  onClose: () => void;
  onLogout?: () => void;
}>) {
  const { settings, meta, loaded } = useApp();
  const shown = shownPages(settings);
  const wide = useMedia(SETTINGS_WIDE);
  // Before the settings are here, nobody knows which features are on.
  const named = at.page ? (settingsPage(at.page, loaded ? settings : undefined) ?? 'features') : null;
  const page = named ?? (wide ? 'features' : null);
  // A setting that the search found on the open page, or on the page that it opened.
  const [found, setFound] = useState<SettingsPlace | null>(null);
  const jump = useMemo(
    () => ({ setting: (found && (found.page === page ? found.setting : undefined)) || at.setting }),
    [found, page, at],
  );
  const [query, setQuery] = useState('');
  useEffect(() => {
    if (page) writeJSON(SETTINGS_PAGE_KEY, page);
    // A page from before, or none that there is: the address says the present one.
    if (page && page !== at.page) onPage(page);
  }, [page, at.page, onPage]);

  const [theme, setTheme] = useState(loadTheme);
  const [motion, setMotion] = useState(loadMotion);
  // Said one time in the list, until Appearance was on screen.
  const [motionDue, setMotionDue] = useState(motionNoticeDue);
  if (motionDue && page === 'look') setMotionDue(false);
  useEffect(() => {
    if (page === 'look') markMotionNoticed();
  }, [page]);
  const [today, setToday] = useToday();
  const [health, setHealth] = useState(() => (kept.get('last health') as Health | undefined) ?? null);
  const onHealth = useCallback(
    (next: Health) => {
      kept.set('last health', next);
      setHealth(next);
    },
    [kept],
  );

  const frame = useRef<HTMLDivElement>(null);
  /** The page that a phone came from: its row takes the focus back. */
  const left = useRef<string | null>(null);
  /** The step before is the list. */
  const stepped = useRef(false);
  useEffect(() => {
    if (page) left.current = page;
    else stepped.current = false;
    if (page && (!wide || at.setting)) return;
    frame.current
      ?.querySelector<HTMLElement>(`[data-settings-page="${page ?? left.current}"]`)
      ?.focus({ preventScroll: true });
    // Only when the view opens, or the list of a phone comes back: a press in the list leaves the focus there.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [!page, wide]);
  useEffect(() => {
    // A button of one page that opened another one is gone, and the focus with it.
    if (wide && document.activeElement === document.body)
      frame.current?.querySelector<HTMLElement>(`[data-settings-page="${page}"]`)?.focus({ preventScroll: true });
  }, [page, wide]);
  function open(to: SettingsPlace) {
    setQuery('');
    setFound(to.setting ? to : null);
    if (to.page === page) return;
    if (!wide && !page) stepped.current = true;
    onPage(to.page, !wide && !page);
  }
  const toList = () => {
    if (stepped.current) history.back();
    else onPage('');
  };

  const states = pageStates({ settings, meta, theme, today });
  const words = pageWords({
    settings,
    meta,
    today,
    health,
    restart: restartOffered(meta?.service),
    motionNotice: motionDue,
  });
  const searching = !!query.trim();
  const list = (
    <SettingsList
      pages={shown}
      current={page}
      results={findSettings(query, { settings, meta, theme, motion, access: !!onLogout })}
      matches={searching ? shown.filter((p) => pageMatches(p, query, states[p.id])) : shown}
      query={query}
      onQuery={setQuery}
      onOpen={open}
      onClose={onClose}
      words={words}
      states={states}
      list={!wide}
    />
  );
  const go = (to: string, setting?: string) => open({ page: to, setting });
  const pages = {
    features: () => <FeaturesPage open={go} />,
    'new-threads': () => <NewThreadsPage />,
    conversation: () => <ConversationPage today={today} open={go} />,
    worktrees: () => <WorktreesPage />,
    archived: () => <ArchivedPage />,
    git: () => <GitPage />,
    models: () => <ModelsPage />,
    background: () => <BackgroundAIPage onToday={setToday} />,
    accounts: () => <AccountsPage />,
    computer: () => <ComputerPage />,
    health: () => <HealthPage last={health} onHealth={onHealth} open={go} />,
    access: () => <AccessPage onLogout={onLogout} />,
    alerts: () => <AlertsPage />,
    backups: () => <BackupsPage open={go} />,
    stats: () => <SessionStatsPage />,
    look: () => <LookPage theme={theme} setTheme={setTheme} motion={motion} setMotion={setMotion} />,
  };
  return (
    <SettingsRows page={page} kept={kept}>
      <div ref={frame} className="@container flex min-h-0 flex-1">
        {wide && (
          // By the width of the page: at a rule for the width of the window, the browser lays out all words again.
          <div className="flex w-52 shrink-0 flex-col border-x border-hairline bg-rail @min-[981px]:w-56 @min-[1380px]:w-60">
            {list}
          </div>
        )}
        {!page && (
          <div className="flex min-w-0 flex-1 flex-col">
            <PageHead title="Settings" close={close} />
            {list}
          </div>
        )}
        {page && (
          <PageFrameContext
            key={page}
            value={{
              title: SETTINGS_PAGES.find((p) => p.id === page)!.label,
              onList: wide ? undefined : toList,
              close,
              at: jump,
            }}
          >
            {pages[page]()}
          </PageFrameContext>
        )}
      </div>
    </SettingsRows>
  );
}
