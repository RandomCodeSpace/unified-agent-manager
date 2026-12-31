import { DocumentTabs, Dot } from '@nodaic/ui';
import { useMemo, type RefObject } from 'react';
import type { Changes as ChangesData } from '../../api';
import { PANEL_TABS, type PanelTab } from '../../lib/threadPanel';
import type { WorkCounts } from '../StatusLine';
import { LineCounts } from '../common';
import { changeTotals } from '../workColumn/changes';

export const TAB_NAME: Record<PanelTab, string> = {
  work: 'Work',
  changes: 'Changes',
  files: 'Files',
  terminal: 'Terminal',
};

/** What Work says beside its name: the count of the todos, when there are any. */
export type WorkFacts = Pick<WorkCounts, 'todos'>;

/** The ids that `DocumentTabs` gives a tab and the panel of the chosen one. */
export const tabIds = (row: string, tab: PanelTab) => ({ panel: `${row}-panel`, tab: `${row}-tab-${tab}` });

/** The tab in front, in its row. */
export const frontTab = (row: HTMLElement | null) =>
  row?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ?? null;

const never = () => {};

/** The four tabs of the panel. They are always there, so each has its place. */
export function ThreadTabs({
  id,
  front,
  work,
  changes,
  commandRuns,
  rowRef,
  onShow,
}: Readonly<{
  /** The start of the ids of the tabs and of the panel (`tabIds`). */
  id: string;
  front: PanelTab;
  work?: WorkFacts;
  changes: ChangesData | null;
  /** A command of the owner runs in Terminal. */
  commandRuns: boolean;
  /** The row, whose tab in front takes the focus as it comes there. */
  rowRef: RefObject<HTMLDivElement | null>;
  onShow: (tab: PanelTab) => void;
}>) {
  const totals = changeTotals(changes);
  const known = totals?.known;
  const { additions = 0, deletions = 0 } = totals ?? {};
  // Kept, so that a tab whose counts are the same is not drawn again.
  const counts = useMemo(
    () => known && <LineCounts additions={additions} deletions={deletions} />,
    [known, additions, deletions],
  );
  const todos = work?.todos;
  const detail: Partial<Record<PanelTab, React.ReactNode>> = {
    work: todos && `${todos.done}/${todos.total}`,
    changes: counts,
    terminal: commandRuns && <Dot tone="work" label="a command runs" />,
  };
  return (
    <DocumentTabs
      ref={rowRef}
      id={id}
      label="Details of the thread"
      line={false}
      className="min-w-0 flex-1"
      value={front}
      onValueChange={onShow}
      onClose={never}
      options={PANEL_TABS.map((tab) => ({
        value: tab,
        label: TAB_NAME[tab],
        tooltip: tab === 'work' && todos ? `Todos ${todos.done} of ${todos.total}` : undefined,
        fixed: true,
        detail: detail[tab],
      }))}
    />
  );
}
