// The search field of Home, at the place of the button that opened it. Its keys choose in the list below it.
import { SearchFilter, SearchInput } from '@nodaic/ui';
import type { KeyboardEvent, RefObject } from 'react';
import type { Project } from '../../api';
import { ProjectBadge } from '../common/status';

export function SearchField({
  fieldRef,
  typed,
  onType,
  chosen,
  onAllProjects,
  marked,
  onMove,
  onOpen,
}: Readonly<{
  fieldRef: RefObject<HTMLInputElement | null>;
  typed: string;
  onType: (words: string) => void;
  /** The project that it searches in. */
  chosen: Project | null;
  onAllProjects: () => void;
  /** The row that Enter opens. */
  marked: string | undefined;
  /** Marks the next row, or the one before. */
  onMove: (step: 1 | -1) => void;
  onOpen: (id: string) => void;
}>) {
  const keys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    const { key } = event;
    if (key === 'Backspace' && !typed && chosen) onAllProjects();
    else if (key === 'Enter' && marked) onOpen(marked);
    else if (key === 'ArrowDown' && marked) onMove(1);
    else if (key === 'ArrowUp' && marked) onMove(-1);
    else return;
    event.preventDefault();
  };
  return (
    <SearchInput
      ref={fieldRef}
      // As the button that it takes the place of.
      id="search-threads"
      label="Search threads"
      aria-description="Search projects, threads, conversations and settings"
      placeholder={chosen ? 'Search in it' : 'Search'}
      className="mx-1.5 min-w-0 flex-1"
      filter={
        chosen ? (
          <SearchFilter
            label={chosen.name}
            mark={<ProjectBadge badge={chosen.badge} />}
            onRemove={() => {
              onAllProjects();
              fieldRef.current?.focus();
            }}
          />
        ) : undefined
      }
      value={typed}
      onChange={(e) => onType(e.target.value)}
      onKeyDown={keys}
    />
  );
}
