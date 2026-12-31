// What the settings answer to a search: Find a setting in Settings, and the search of the sidebar.
import { settingSearch, type SettingResult } from '../SettingsNav';
import { searchAccess } from './access';
import { searchAccounts } from './accounts';
import { searchAlerts } from './alerts';
import { searchBackgroundAI } from './background-ai';
import { searchBackups } from './backups';
import { searchComputer } from './computer';
import { searchConversation } from './conversation';
import { searchFeatures } from './features';
import { searchGit } from './git';
import { searchHealth } from './health';
import { searchLook } from './look';
import { searchModels } from './models';
import { searchNewThreads } from './new-threads';
import type { SearchSources } from './parts';
import { searchWorktrees } from './worktrees';

/** What a search looks through, in the order it lists the settings. Each page names its own. */
const SEARCHES = [
  searchFeatures,
  searchNewThreads,
  searchConversation,
  searchWorktrees,
  searchGit,
  searchModels,
  searchBackgroundAI,
  searchAccounts,
  searchComputer,
  searchHealth,
  searchAccess,
  searchAlerts,
  searchBackups,
  searchLook,
];

/**
 * The settings that match every word of `query`, first those that have more of the words in their names. Only public labels and options are looked through: reading mounted
 * fields would miss unvisited pages and index private drafts.
 */
export function findSettings(query: string, sources: SearchSources): SettingResult[] {
  const { results, add } = settingSearch(query);
  if (query.trim()) for (const search of SEARCHES) search(add, sources);
  const words = query.toLowerCase().split(/\s+/);
  const named = ({ label }: SettingResult) => words.filter((word) => label.toLowerCase().includes(word)).length;
  return results.sort((a, b) => named(b) - named(a));
}
