// What the settings answer to a search: Find a setting in Settings, and the search of the sidebar.
import { matchSettings, settingEntries, type SettingResult } from '../SettingsNav';
import {
  searchAccess,
  searchAccounts,
  searchAlerts,
  searchBackgroundAI,
  searchBackups,
  searchComputer,
  searchConversation,
  searchFeatures,
  searchGit,
  searchHealth,
  searchLook,
  searchModels,
  searchNewThreads,
  searchWorktrees,
} from './names';
import type { SearchSources } from './parts';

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
 * All that a search can find. Only public labels and options are looked through: reading mounted fields would miss
 * unvisited pages and index private drafts.
 */
export function collectSettings(sources: SearchSources) {
  const { add, entries } = settingEntries();
  for (const search of SEARCHES) search(add, sources);
  return entries;
}

/** The settings that match every word of `query`, first those that have more of the words in their names. */
export function findAmong(entries: ReturnType<typeof collectSettings>, query: string): SettingResult[] {
  const words = query.toLowerCase().split(/\s+/);
  const named = ({ label }: SettingResult) => words.filter((word) => label.toLowerCase().includes(word)).length;
  return matchSettings(entries, query).sort((a, b) => named(b) - named(a));
}

export const findSettings = (query: string, sources: SearchSources) =>
  query.trim() ? findAmong(collectSettings(sources), query) : [];
