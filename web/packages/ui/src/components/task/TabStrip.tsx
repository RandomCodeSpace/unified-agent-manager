import { DocumentTabs } from '@nodaic/ui';
import { useMemo, type RefObject } from 'react';
import type { Changes as ChangesData } from '../../api';
import { nameTails, tailOf } from '../../lib/filePaths';
import { WORK, type PanelTab } from '../../lib/panelTabs';
import type { PreviewTarget } from '../../lib/previewContext';
import { outputHeading } from '../CommandOutput';
import type { WorkCounts } from '../StatusLine';
import { LineCounts } from '../common';
import { changeTotals } from '../workColumn/changes';

/** A file's path for its tab; one of another Project is in that Project's folder. */
const placeOf = ({ alone, badge, path, description, name }: PreviewTarget) =>
  (alone ? `${badge}/` : '') + (path ?? description ?? name);

/** The work column as a tab: with the count of its todos, when it has any. */
export type WorkTab = Pick<WorkCounts, 'todos'>;
const WORK_TAB = { kind: WORK, key: WORK } as const;

/** What a tab says, and the whole of it. A file shows its name, and the end of its path that tells it apart when another tab's file has the same name. */
function words(tab: PanelTab | typeof WORK_TAB, tabs: PanelTab[], work?: WorkTab): { label: string; full?: string } {
  switch (tab.kind) {
    case WORK:
      return { label: 'Work', full: work?.todos && `Todos ${work.todos.done} of ${work.todos.total}` };
    case 'changes':
      return { label: 'Changes' };
    case 'pages':
      return { label: 'Published pages' };
    case 'output':
      return { label: outputHeading(tab.output) };
    case 'file': {
      const { name, folder, published } = tab.target;
      // A page has a title, not a path.
      if (published) return { label: name, full: `${name}, version ${published.version}` };
      const full = placeOf(tab.target);
      if (folder !== undefined) return { label: name, full };
      const files = tabs.flatMap((t) =>
        t.kind === 'file' && t.target.folder === undefined && !t.target.published ? placeOf(t.target) : [],
      );
      return { label: tailOf(nameTails(files), full) ?? name, full };
    }
  }
}

/** The ids that `DocumentTabs` gives a tab and the panel of the chosen one. */
export const tabIds = (row: string, key: string) => ({
  panel: `${row}-panel`,
  tab: `${row}-tab-${encodeURIComponent(key)}`,
});

/** The tab in front, in its row. */
export const frontTab = (row: HTMLElement | null) =>
  row?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ?? null;

/** The row of tabs in a panel's head, once more than one thing is there: one shows at a time. Work is the first, and has no ×. */
export function TabStrip({
  id,
  tabs,
  work,
  front,
  rowRef,
  changes,
  onShow,
  onClose,
}: Readonly<{
  /** The start of the ids of its tabs and of the panel in front (`tabIds`). */
  id: string;
  tabs: PanelTab[];
  /** None while the work column has nothing to show. */
  work?: WorkTab;
  front: string;
  /** The row, whose tab in front takes the focus as it comes there; none in the panel that gives way to it. */
  rowRef?: RefObject<HTMLDivElement | null>;
  changes: ChangesData | null;
  onShow: (key: string) => void;
  onClose: (key: string) => void;
}>) {
  const totals = changeTotals(changes);
  const known = totals?.known;
  const { additions = 0, deletions = 0 } = totals ?? {};
  // Kept, so that a tab whose counts are the same is not drawn again.
  const counts = useMemo(
    () => known && <LineCounts additions={additions} deletions={deletions} />,
    [known, additions, deletions],
  );
  return (
    <DocumentTabs
      ref={rowRef}
      id={id}
      label="Open panels"
      line={false}
      className="min-w-0 flex-1"
      value={front}
      onValueChange={onShow}
      onClose={onClose}
      options={(work ? [WORK_TAB, ...tabs] : tabs).map((tab) => {
        const { label, full } = words(tab, tabs, work);
        return {
          value: tab.key,
          label,
          tooltip: full,
          fixed: tab.kind === WORK,
          // A command's long line gives its room before the others give any.
          shrinks: tab.kind === 'output',
          detail:
            tab.kind === WORK
              ? work?.todos && `${work.todos.done}/${work.todos.total}`
              : tab.kind === 'changes' && counts,
        };
      })}
    />
  );
}
