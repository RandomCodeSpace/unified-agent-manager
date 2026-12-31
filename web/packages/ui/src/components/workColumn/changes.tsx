import { ChangedFiles, DiffCount, Row } from '@nodaic/ui';
import { memo, useMemo, useState } from 'react';
import type { Changes as ChangesData } from '../../api';
import { plural } from '../../lib/plural';
import { Head, ROW, SECTION } from './parts';

/** The most file rows Changes shows before the row for the others. */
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

/** Changes: how many files and lines in the head, which opens Changes on its first file; then the files, each opening its change. */
export const ChangesSection = memo(function ChangesSection({
  changes,
  onOpen,
}: Readonly<{ changes: ChangesData | null; onOpen: (path?: string) => void }>) {
  const totals = changeTotals(changes);
  const [all, setAll] = useState(false);
  const files = useMemo(
    () => (changes?.files ?? []).map((f) => ({ path: f.path, added: f.additions, removed: f.deletions })),
    [changes],
  );
  // One file more has the place of the row that would show it.
  const more = !all && files.length > CHANGE_ROWS + 1;
  if (!totals) return null;
  const count = plural(totals.files, 'file');
  return (
    <section data-work-section="changes" aria-label="Changes" className={SECTION}>
      <Head
        label="Changes"
        right={
          <>
            {count}
            {totals.known && (
              <>
                {' '}
                <DiffCount added={totals.additions} removed={totals.deletions} />
              </>
            )}
          </>
        }
        action="Show them"
        onOpen={() => onOpen()}
      />
      <ChangedFiles
        label="Changed files"
        className="-mx-1.5"
        files={more ? files.slice(0, CHANGE_ROWS) : files}
        onOpen={onOpen}
      />
      {more && (
        <Row size="small" className={ROW} onClick={() => setAll(true)}>
          Show {files.length - CHANGE_ROWS} more
        </Row>
      )}
    </section>
  );
});
