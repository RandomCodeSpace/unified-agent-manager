import { loadMotion } from '../../lib/motion';
import { loadTheme } from '../../lib/theme';
import { useApp } from '../common/primitives';
import { type SettingResult, type SettingsPage } from '../SettingsNav';
import { findSettings, offeredPages } from '../settings/find';
import { rowClass } from '../ui/button';
import { cn } from '../../lib/cn';

/** The most rows the search gives to Settings. */
const CAP = 5;

type Hit = Pick<SettingResult, 'page' | 'path' | 'label' | 'current'> & { id?: string };

/**
 * The settings that hold the search words, under everything else the search found: those named so first, then a page of
 * that name. One opens Settings at it.
 */
export function SettingHits({
  query,
  onOpen,
}: Readonly<{ query: string; onOpen: (page: SettingsPage, setting?: string) => void }>) {
  const { settings, meta } = useApp();
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const named = ({ label }: Hit) => words.every((word) => label.toLowerCase().includes(word));
  // Log out is no setting to look for here: the page adds it (`access`).
  const found: Hit[] = findSettings(query, {
    settings,
    meta,
    theme: loadTheme(),
    motion: loadMotion(),
    access: false,
  });
  const pages = offeredPages(meta, settings).map((page): Hit => ({
    page: page.id,
    path: page.group.label,
    label: page.label,
  }));
  const hits = [...found.filter(named), ...pages.filter(named), ...found.filter((hit) => !named(hit))].slice(0, CAP);
  if (!hits.length) return null;
  return (
    <section aria-label="Settings" className="mt-4 flex flex-col gap-1">
      <h2 className="px-2 py-1 text-caption text-muted">Settings</h2>
      <ul className="flex flex-col gap-1">
        {hits.map((hit) => (
          <li key={`${hit.page}/${hit.id ?? ''}`}>
            <button
              type="button"
              data-scope={hit.page}
              onClick={() => onOpen(hit.page, hit.id)}
              className={cn(
                rowClass,
                'min-h-9 items-baseline gap-2 px-2.5 py-1.5 focus-visible:-outline-offset-2 pointer-coarse:min-h-11',
              )}
            >
              <span className="min-w-0 truncate text-ui text-ink">{hit.label}</span>{' '}
              <span className="min-w-0 flex-1 truncate text-caption text-muted">{hit.path}</span>
              {hit.current && (
                <>
                  {' '}
                  <span className="max-w-[40%] shrink-0 truncate text-caption text-muted">{hit.current}</span>
                </>
              )}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
