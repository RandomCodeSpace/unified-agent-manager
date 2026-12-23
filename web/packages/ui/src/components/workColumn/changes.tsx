import { memo, useMemo } from 'react';
import type { Changes as ChangesData } from '../../api';
import { cn } from '../../lib/cn';
import { nameTails } from '../../lib/filePaths';
import { FileTailsContext } from '../common/codeBlock';
import { FileLink } from '../common/fileLink';
import { SECTION, ROW, RIGHT, Head } from './parts';
import { plural } from '../../lib/plural';

/** "+31 −6", a side only when it has lines: green added, red removed. */
export function Diff({ additions, deletions }: Readonly<{ additions: number; deletions: number }>) {
  return (
    <>
      {additions > 0 && <span className="text-diff-add-text">+{additions}</span>}
      {additions > 0 && deletions > 0 && ' '}
      {deletions > 0 && <span className="text-diff-del-text">−{deletions}</span>}
    </>
  );
}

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
            <Diff additions={totals.additions} deletions={totals.deletions} />
          ) : (
            plural(totals.files, 'file')
          )
        }
        action={totals.known ? `${plural(totals.files, 'file')}. Show them` : 'Show them'}
        onOpen={() => onOpen()}
      />
      <FileTailsContext.Provider value={tails}>
        <ul className="flex flex-col">
          {shown.map((f) => (
            <li key={f.path}>
              <button type="button" className={cn(ROW, 'items-center')} title={f.path} onClick={() => onOpen(f.path)}>
                <span translate="no" className="-my-0.5 flex min-w-0 flex-1">
                  <FileLink row path={f.path} />
                </span>{' '}
                {!f.counts_unknown && (
                  <span className={RIGHT}>
                    <Diff additions={f.additions} deletions={f.deletions} />
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      </FileTailsContext.Provider>
      {more > 0 && (
        <button type="button" className={cn(ROW, 'items-center text-muted')} onClick={() => onOpen()}>
          {`${plural(more, 'more file')}`}
        </button>
      )}
    </section>
  );
});
