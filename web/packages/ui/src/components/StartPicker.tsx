import { Menu, MenuRadioGroup } from '@nodaic/ui';
import { ChevronDown, Hourglass } from 'lucide-react';
import { useContext } from 'react';
import { taskName } from '../api';
import { cn } from '../lib/cn';
import { startsAfter } from '../lib/tasks';
import { TaskList } from './taskActions';
import { Button } from './ui/button';

const START_NOW = [{ value: '', label: 'Now' }];

/**
 * When a draft Thread starts, beside where it runs: now, or after a Thread of its Project whose work has not ended.
 * Shown only while there is such a Thread; one that ended since it was chosen stays, for the service to decide.
 */
export function StartPicker({
  projectId,
  after,
  onAfter,
}: Readonly<{ projectId: string; after: string; onAfter: (id: string) => void }>) {
  const choices = startsAfter(useContext(TaskList).sessions, projectId, after);
  if (!choices.length) return null;
  const face = after ? `after ${taskName(choices.find((s) => s.id === after)!) || 'New thread'}` : 'now';
  return (
    <Menu
      side="top"
      phone="sheet"
      title="Start"
      className="sm:w-72"
      trigger={
        <Button
          size="sm"
          data-start=""
          aria-label={`Start: ${face}`}
          title={after ? `Start ${face}` : undefined}
          className={cn(after && 'min-w-0 shrink')}
        >
          <Hourglass aria-hidden="true" className="text-muted" />
          <span className="truncate">
            Start <span className="font-medium text-ink">{face}</span>
          </span>
          <ChevronDown aria-hidden="true" className="!size-3 text-faint" />
        </Button>
      }
    >
      <MenuRadioGroup closeOnChoice label="Start" value={after} onValueChange={onAfter} options={START_NOW} />
      <MenuRadioGroup
        closeOnChoice
        label="After"
        value={after}
        onValueChange={onAfter}
        options={choices.map((s) => ({
          value: s.id,
          label: (
            <span className="line-clamp-2 [overflow-wrap:anywhere]">
              <span className="sr-only">After </span>
              {taskName(s) || 'New thread'}
            </span>
          ),
        }))}
      />
    </Menu>
  );
}
