import { DiffCount, Row } from '@nodaic/ui';
import { memo, useMemo } from 'react';
import type { Changes as ChangesData } from '../../api';
import { nameTails, tailOf } from '../../lib/filePaths';
import { plural } from '../../lib/plural';
import { fileLabel } from '../../lib/preview';
import { FileIcon } from '../FileIcon';
import { GLYPH, Head, ROW, SECTION } from './parts';

/** The most file rows Changes shows before "N more files". */
export const CHANGE_ROWS = 8;

/** The Thread's changed files with their line counts, when there are any; null otherwise. */
export function changeTotals(changes: ChangesData | null) {
  const files = changes?.supported ? changes.files : [];
  if (!files.length) return null;
  const known = files.every((f) => !f.counts_unknown);
  return {
    files: files.length,
    additions: files.reduce((n, f) => n + f.additions, 0),
    deletions: files.reduce((n, f) => n + f.deletions, 0),
    known,
  };
}

/** Changes: the total +/- in the head, which opens Changes on its first file; then up to eight files, each opening its change. */
export const ChangesSection = memo(function ChangesSection({
  changes,
  onOpen,
}: Readonly<{ changes: ChangesData | null; onOpen: (path?: string) => void }>) {
  const totals = changeTotals(changes);
  const tails = useMemo(() => nameTails(changes?.files.slice(0, CHANGE_ROWS).map((f) => f.path) ?? []), [changes]);
  if (!totals || !changes) return null;
  const files = changes.files;
  const shown = files.slice(0, CHANGE_ROWS);
  const more = files.length - shown.length;
  return (
    <section data-work-section="changes" aria-label="Changes" className={SECTION}>
      <Head
        label="Changes"
        right={
          totals.known ? (
            <DiffCount added={totals.additions} removed={totals.deletions} />
          ) : (
            plural(totals.files, 'file')
          )
        }
        action={totals.known ? `${plural(totals.files, 'file')}. Show them` : 'Show them'}
        onOpen={() => onOpen()}
      />
      <ul className="flex flex-col">
        {shown.map((f) => {
          const label = tailOf(tails, f.path) || fileLabel(f.path).name;
          return (
            <li key={f.path}>
              <Row
                size="small"
                className={ROW}
                title={f.path}
                mark={<FileIcon path={f.path} className={GLYPH} />}
                end={f.counts_unknown ? undefined : <DiffCount added={f.additions} removed={f.deletions} />}
                onClick={() => onOpen(f.path)}
              >
                <span translate="no" data-row-file={f.path} className="contents">
                  <span aria-hidden="true" title={f.path} className="block truncate font-mono text-caption">
                    {label}
                  </span>
                  <span className="sr-only">{f.path}</span>
                </span>{' '}
              </Row>
            </li>
          );
        })}
      </ul>
      {more > 0 && (
        <Row size="small" look="quiet" className={ROW} onClick={() => onOpen()}>
          {plural(more, 'more file')}
        </Row>
      )}
    </section>
  );
});
