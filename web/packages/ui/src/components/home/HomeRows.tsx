// The rows of Home: the list of threads, or what a search found. The list stays ready while the search has its place.
import type { RowSection, RowsControl } from '@nodaic/ui';
import { memo, useState, type ComponentProps, type ReactNode, type RefObject } from 'react';
import type { CustomModel } from '../../api';
import { behind } from '../../lib/behind';
import { cn } from '../../lib/cn';
import { ASKS_IN_ROW } from '../../lib/useUnsavedGuard';
import { Resting } from '../app/Resting';
import type { WorkspaceActions } from '../sidebar/controls';
import { ThreadRows } from '../sidebar/threadRows';
import type { ThreadList } from '../sidebar/useThreadList';
import type { useAnswers } from './useAnswers';
import type { useSearch } from './useSearch';

const NOTHING: readonly RowSection[] = [];
/** The ground of the part that the list has beside a thread too, with the line of a sidebar at its end. */
export const SIDE = 'bg-rail shadow-[inset_-1px_0_var(--nd-line)]';

/**
 * What a search found. As the search ends it keeps its rows, for only the next one needs others. It is invisible then, and
 * not at rest as the list of threads: a list that had no size and comes with new rows is laid out two times.
 */
const Found = memo(
  function Found({ shown: _, ...list }: ComponentProps<typeof ThreadRows> & { shown: boolean }) {
    return <ThreadRows {...list} />;
  },
  (_, is) => !is.shown,
);

export function HomeRows({
  list: { projectOf, chosen, foldCard },
  sections,
  quiet,
  search,
  query,
  marked,
  found,
  columns,
  beside,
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
  /** The page has a part right of the list. */
  columns: boolean;
  /** The list leaves that part to something else. */
  beside: boolean;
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
  const rows = { projectOf, customModels, onOpen };
  const finds = !!search && !children;
  /** Someone scrolled the results: the next search starts with a new list, at its top. */
  const [scrolled, setScrolled] = useState(false);
  const [turn, setTurn] = useState(0);
  if (scrolled && !finds) {
    setScrolled(false);
    setTurn(turn + 1);
  }
  return (
    <div
      // Beside the news a row is as narrow as beside a thread: the question has a window there too.
      {...(!beside && { [ASKS_IN_ROW]: '' })}
      className={cn(
        'relative grid min-h-0 min-w-0 grid-rows-[minmax(0,1fr)]',
        columns && !beside ? 'col-span-2 grid-cols-subgrid' : 'grid-cols-[minmax(0,1fr)]',
        beside && SIDE,
      )}
      onPointerLeave={(e) => e.pointerType === 'mouse' && answers.forget()}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget) && !e.currentTarget.matches(':hover')) answers.forget();
      }}
    >
      <Resting rests={!!children || !!query} what="The list of threads" className="absolute inset-0 flex">
        <ThreadRows
          {...rows}
          {...(!beside && { wide: side, question, buttonsOf: answers.buttonsOf, onButton: answers.onButton })}
          label={quiet ? 'Settled threads' : 'Unsettled threads'}
          className="min-w-0 flex-1"
          sections={sections}
          onFold={foldCard}
          memory="threads"
          // On a narrow page the rows with buttons are higher than beside a thread.
          place={columns ? 'threads' : undefined}
          empty={chosen ? `No active threads in ${chosen.name}.` : 'No active threads.'}
        />
      </Resting>
      {children}
      <div
        className="absolute inset-0 flex data-behind:invisible"
        {...behind(!finds)}
        onScrollCapture={(e) => finds && setScrolled((e.target as Element).scrollTop > 0)}
      >
        <Found
          key={turn}
          {...rows}
          wide={side}
          question={question}
          shown={finds}
          label="Results"
          className="min-w-0 flex-1"
          sections={search?.sections ?? NOTHING}
          control={found}
          current={marked}
          marks={query.split(/\s+/)}
          buttonsOf={(id) => search?.buttonsOf(id, answers.buttonsOf(id))}
          onButton={(value, id) => search?.onButton(value, id, actions) || answers.onButton(value, id)}
        />
      </div>
    </div>
  );
}
