import { Row, RowGroup, RowList } from '@nodaic/ui';
import { loadMotion } from '../../lib/motion';
import { loadTheme } from '../../lib/theme';
import { useApp } from '../common/primitives';
import { type SettingResult, type SettingsPage } from '../SettingsNav';
import { findSettings, offeredPages } from '../settings/find';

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
    <section className="mt-4">
      <RowList label="Settings">
        <RowGroup fixed title="Settings">
          {hits.map((hit) => (
            <Row
              key={`${hit.page}/${hit.id ?? ''}`}
              data-scope={hit.page}
              detail={hit.path}
              detailPlace="beside"
              end={hit.current}
              onClick={() => onOpen(hit.page, hit.id)}
            >
              {hit.label}
            </Row>
          ))}
        </RowGroup>
      </RowList>
    </section>
  );
}
