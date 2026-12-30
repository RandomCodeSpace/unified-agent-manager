import { Separator } from '@nodaic/ui';
import type { Tone } from '@nodaic/ui';
import { X } from 'lucide-react';
import type { IndexFilter } from '../../lib/subagents';
import { Button } from '../ui/button';
import type { RowKind } from './listRows';

const KINDS: { key: Exclude<RowKind, 'all'>; label: string }[] = [
  { key: 'fusion', label: 'Fusion' },
  { key: 'subagents', label: 'Subagents' },
  { key: 'commands', label: 'Commands' },
];
const FILTERS: { key: IndexFilter; label: string; tone?: Tone }[] = [
  { key: 'running', label: 'Running', tone: 'info' },
  { key: 'failed', label: 'Failed', tone: 'danger' },
  { key: 'done', label: 'Finished', tone: 'neutral' },
  { key: 'stopped', label: 'Stopped', tone: 'neutral' },
  { key: 'all', label: 'All', tone: 'neutral' },
];
const CHIP = 'tabular-nums';

/** The chips over the list: a status, a kind where the list holds more than one, and the reply it was opened from. */
export function FilterChips({
  counts,
  filter,
  onFilter,
  kinds,
  kind,
  onKind,
  from,
  onWholeList,
}: Readonly<{
  counts: Record<IndexFilter, number>;
  filter: IndexFilter;
  onFilter: (filter: IndexFilter) => void;
  /** How many of each kind the search finds; null where the list holds one kind alone. */
  kinds: Record<RowKind, number> | null;
  kind: RowKind;
  onKind: (kind: RowKind) => void;
  /** The time of the one reply the list shows; undefined for the whole list. */
  from?: string;
  onWholeList: () => void;
}>) {
  return (
    <div role="group" aria-label="Show by status" className="flex flex-wrap items-center gap-1">
      {FILTERS.filter((f) => f.key === 'all' || f.key === filter || counts[f.key]).map((f) => (
        <Button
          key={f.key}
          variant="ghost"
          size="xs"
          aria-pressed={filter === f.key}
          className={CHIP}
          tone={filter === f.key ? undefined : counts[f.key] ? f.tone : 'neutral'}
          onClick={() => onFilter(f.key)}
        >
          {f.label} {counts[f.key]}
        </Button>
      ))}
      {kinds && (
        <span role="group" aria-label="Show by kind" className="contents">
          <Separator orientation="vertical" aria-hidden="true" className="mx-1" />
          {KINDS.filter((k) => kinds[k.key]).map((k) => (
            <Button
              key={k.key}
              variant="ghost"
              size="xs"
              aria-pressed={kind === k.key}
              className={CHIP}
              tone={kind === k.key ? undefined : 'neutral'}
              onClick={() => onKind(kind === k.key ? 'all' : k.key)}
            >
              {k.label} {kinds[k.key]}
            </Button>
          ))}
        </span>
      )}
      {from !== undefined && (
        <>
          <span className="flex-1" />
          <Button
            variant="secondary"
            size="xs"
            title="Show every message's subagents"
            className={CHIP}
            onClick={onWholeList}
          >
            From {from}
            <X aria-hidden="true" className="text-muted" />
            <span className="sr-only">, show every message's subagents</span>
          </Button>
        </>
      )}
    </div>
  );
}
