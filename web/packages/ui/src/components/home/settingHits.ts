// The settings that hold the search words, as rows of the search. The pages of Settings name what can be found, so this
// comes with the first word that is typed.
import type { RowItem } from '@nodaic/ui';
import type { Meta, Settings } from '../../api';
import { loadMotion } from '../../lib/motion';
import { loadTheme } from '../../lib/theme';
import { shownPages, type SettingResult } from '../SettingsNav';
import { collectSettings, findAmong } from '../settings/find';

/** The most rows the search gives to Settings. */
const CAP = 5;

type Hit = Pick<SettingResult, 'page' | 'path' | 'label' | 'current'> & { id?: string };

/** How long a search has the settings as they were, in milliseconds after its last letter. */
const FRESH = 5000;
let last:
  | { settings: Settings; meta: Meta | null; at: number; entries: ReturnType<typeof collectSettings> }
  | undefined;

/** Each letter of a search looks through the same settings. */
function entriesOf(settings: Settings, meta: Meta | null) {
  const now = Date.now();
  if (!last || last.settings !== settings || last.meta !== meta || now - last.at > FRESH) {
    // Log out is no setting to look for here: the page adds it (`access`).
    const entries = collectSettings({ settings, meta, theme: loadTheme(), motion: loadMotion(), access: false });
    last = { settings, meta, at: now, entries };
  }
  last.at = now;
  return last.entries;
}

/** Those named so first, then a page of that name. */
export function settingHits(query: string, settings: Settings, meta: Meta | null): (Hit & { row: RowItem })[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const named = ({ label }: Hit) => words.every((word) => label.toLowerCase().includes(word));
  const found: Hit[] = findAmong(entriesOf(settings, meta), query);
  const pages = shownPages(settings).map((page): Hit => ({ page: page.id, path: 'Page', label: page.label }));
  return [...found.filter(named), ...pages.filter(named), ...found.filter((hit) => !named(hit))]
    .slice(0, CAP)
    .map((hit) => ({
      ...hit,
      row: {
        id: `setting:${hit.page}/${hit.id ?? ''}`,
        title: hit.label,
        detail: hit.path,
        wide: { lines: [hit.current ?? ''] },
      },
    }));
}
