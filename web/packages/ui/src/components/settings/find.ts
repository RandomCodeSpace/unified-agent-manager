// What the settings answer to a search: Find a setting in Settings, and the search of the sidebar.
import type { Settings } from '../../api';
import { SETTINGS_PAGES, settingSearch, type SettingResult } from '../SettingsNav';
import { searchAlerts } from './alerts';
import { searchBackgroundAI } from './background-ai';
import { searchBackups } from './backups';
import { searchBrowser } from './browser';
import { searchComposer } from './composer';
import { accountProviders } from './copilot';
import { featureHidden, searchFeatures } from './features';
import { searchGit } from './git';
import { searchMyBrowser } from './my-browser';
import { searchMyComputer } from './my-computer';
import { searchModels } from './models';
import { searchNewTasks } from './new-tasks';
import { searchOutputStyles } from './output-styles';
import type { Catalog, SearchSources } from './parts';
import { searchPipelines } from './pipelines';
import { searchUam } from './uam';
import { searchWorktrees } from './worktrees';

/** What a search looks through, in the order it lists the settings. Each page names its own. */
const SEARCHES = [
  searchNewTasks,
  searchComposer,
  searchWorktrees,
  searchFeatures,
  searchModels,
  searchBackgroundAI,
  searchPipelines,
  searchGit,
  searchOutputStyles,
  searchUam,
  searchAlerts,
  searchMyBrowser,
  searchMyComputer,
  searchBackups,
  searchBrowser,
];

/** The pages this server can fill; the others are left out of the rail and of a search. */
export function offeredPages(meta: Catalog, settings: Settings): readonly (typeof SETTINGS_PAGES)[number][] {
  return SETTINGS_PAGES.filter((p) => {
    if (p.id === 'copilot') return !meta || accountProviders(meta).length > 0;
    return !featureHidden(p.id, settings);
  });
}

/**
 * The settings that match every word of `query`. Only public labels and options are looked through: reading mounted
 * fields would miss unvisited pages and index private drafts.
 */
export function findSettings(query: string, sources: SearchSources): SettingResult[] {
  const { results, add } = settingSearch(query, offeredPages(sources.meta, sources.settings));
  if (query.trim()) for (const search of SEARCHES) search(add, sources);
  return results;
}
