import { Dot, Menu, MenuItem, MenuRadioGroup, MenuSeparator } from '@nodaic/ui';
import { ChevronDown, Hourglass, Repeat } from 'lucide-react';
import { useContext } from 'react';
import { taskName } from '../api';
import { cn } from '../lib/cn';
import { rowReason } from '../lib/rowReason';
import { startsAfter, taskStatus } from '../lib/tasks';
import { TaskList } from './taskActions';
import { Button } from './ui/button';

const START_NOW = [{ value: '', label: 'Now' }];

/**
 * When a new Thread starts: now, after a Thread of its Project whose work has not ended, or on a schedule, which is a
 * routine. A Thread that ended since it was chosen stays, for the service to decide.
 */
export function StartPicker({
  projectId,
  after,
  onAfter,
  onRoutine,
}: Readonly<{
  projectId: string;
  after: string;
  onAfter: (id: string) => void;
  /** Opens a new routine of the Project. */
  onRoutine: () => void;
}>) {
  const choices = startsAfter(useContext(TaskList).sessions, projectId, after);
  const face = after ? `after ${taskName(choices.find((s) => s.id === after)!) || 'New thread'}` : 'now';
  return (
    <Menu
      side="bottom"
      phone="sheet"
      title="Start"
      className={choices.length ? 'sm:w-120 sm:max-w-120' : 'sm:w-72'}
      trigger={
        <Button
          size="sm"
          data-start=""
          aria-label={`Start: ${face}`}
          title={after ? `Start ${face}` : undefined}
          className={cn(after && 'max-w-72 min-w-0 shrink')}
          tone="neutral"
        >
          <Hourglass aria-hidden="true" />
          <span className="truncate">
            Start <span className="font-medium text-ink">{face}</span>
          </span>
          <ChevronDown aria-hidden="true" className="!size-3 text-faint" />
        </Button>
      }
    >
      <MenuRadioGroup closeOnChoice label="Start" value={after} onValueChange={onAfter} options={START_NOW} />
      {choices.length > 0 && (
        <MenuRadioGroup
          closeOnChoice
          label="When this thread has finished"
          value={after}
          onValueChange={onAfter}
          options={choices.map((s) => {
            // What it waits for is long to read here: that it needs you is enough.
            const why = rowReason(s, !!s.unread);
            const words = why?.tone === 'attention' ? taskStatus(s, !!s.unread).label : why?.text;
            return {
              value: s.id,
              label: (
                <span className="line-clamp-2 [overflow-wrap:anywhere]">
                  <span className="sr-only">After </span>
                  {taskName(s) || 'New thread'}
                </span>
              ),
              icon: why ? <Dot tone={why.tone} /> : undefined,
              detail: words,
            };
          })}
        />
      )}
      <MenuSeparator />
      <MenuItem icon={<Repeat />} onClick={onRoutine}>
        On a schedule: new routine…
      </MenuItem>
    </Menu>
  );
}
