// The rows of Home: the list of threads, or what a search found. The list stays ready while the search has its place.
import type { RowSection, RowsControl } from '@nodaic/ui';
import type { ReactNode, RefObject } from 'react';
import type { CustomModel } from '../../api';
import { cn } from '../../lib/cn';
import { ASKS_IN_ROW } from '../../lib/useUnsavedGuard';
import { Resting } from '../app/Resting';
import type { WorkspaceActions } from '../sidebar/controls';
import { ThreadRows } from '../sidebar/threadRows';
import type { ThreadList } from '../sidebar/useThreadList';
import type { useAnswers } from './useAnswers';
import type { useSearch } from './useSearch';

const NOTHING: readonly RowSection[] = [];

export function HomeRows({
  list: { projectOf, chosen, foldCard },
  sections,
  quiet,
  search,
  query,
  marked,
  found,
  columns,
  side,
  customModels,
  answers,
  question,
  actions,
  onOpen,
  children,
}: Readonly<{
  list: ThreadList;
  /** The rows of the list. */
  sections: readonly RowSection[];
  /** They are the settled threads: no other one is there. */
  quiet: boolean;
  search: ReturnType<typeof useSearch>;
  query: string;
  /** The result that Enter opens. */
  marked: string | undefined;
  /** The list of the results. */
  found: RefObject<RowsControl | null>;
  /** The words of a row stand beside its name. */
  columns: boolean;
  /** The width of the list beside a thread. */
  side: number;
  customModels: readonly CustomModel[];
  answers: ReturnType<typeof useAnswers>;
  question: Parameters<typeof ThreadRows>[0]['question'];
  actions: WorkspaceActions;
  onOpen: (id: string) => void;
  /** What stands in the place of any row. */
  children: ReactNode;
}>) {
  const rows = { projectOf, customModels, wide: side, question, onOpen };
  return (
    <div
      {...{ [ASKS_IN_ROW]: '' }}
      className={cn(
        'relative grid min-h-0 min-w-0 grid-rows-[minmax(0,1fr)]',
        columns ? 'col-span-2 grid-cols-subgrid' : 'grid-cols-[minmax(0,1fr)]',
      )}
      onPointerLeave={(e) => e.pointerType === 'mouse' && answers.forget()}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget) && !e.currentTarget.matches(':hover')) answers.forget();
      }}
    >
      <Resting rests={!!children || !!query} what="The list of threads" className="absolute inset-0 flex">
        <ThreadRows
          {...rows}
          label={quiet ? 'Settled threads' : 'Unsettled threads'}
          className="min-w-0 flex-1"
          sections={sections}
          buttonsOf={answers.buttonsOf}
          onButton={answers.onButton}
          onFold={foldCard}
          memory="threads"
          // On a narrow page the rows with buttons are higher than beside a thread.
          place={columns ? 'threads' : undefined}
          empty={chosen ? `No active threads in ${chosen.name}.` : 'No active threads.'}
        />
      </Resting>
      {children}
      <Resting rests={!!children || !search} what="The result" className="absolute inset-0 flex">
        <ThreadRows
          {...rows}
          label="Results"
          className="min-w-0 flex-1"
          sections={search?.sections ?? NOTHING}
          control={found}
          current={marked}
          marks={query.split(/\s+/)}
          buttonsOf={(id) => search?.buttonsOf(id) ?? answers.buttonsOf(id)}
          onButton={(value, id) => search?.onButton(value, id, actions) || answers.onButton(value, id)}
        />
      </Resting>
    </div>
  );
}
