import { ChevronDown, Hourglass } from 'lucide-react';
import { useContext } from 'react';
import { taskName } from '../api';
import { cn } from '../lib/cn';
import { startsAfter } from '../lib/tasks';
import { TaskList } from './taskActions';
import { Button } from './ui/button';
import { Menu } from './ui/menu';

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
  const nameOf = (id: string) => taskName(choices.find((s) => s.id === id)!) || 'New thread';
  const face = after ? `after ${nameOf(after)}` : 'now';
  return (
    <Menu.Root>
      <Menu.Trigger
        render={
          <Button
            size="sm"
            data-start=""
            aria-label={`Start: ${face}`}
            title={after ? `Start ${face}` : undefined}
            className={cn(
              after && 'min-w-0 shrink',
              'text-caption font-normal aria-expanded:bg-fill-strong aria-expanded:text-ink pointer-coarse:h-9 [&_svg]:size-3.5',
            )}
          />
        }
      >
        <Hourglass aria-hidden="true" className="text-muted" />
        <span className="truncate">
          Start <span className="font-medium text-ink">{face}</span>
        </span>
        <ChevronDown aria-hidden="true" className="!size-3 text-faint" />
      </Menu.Trigger>
      <Menu.Content side="top" align="start" className="w-72">
        <Menu.RadioGroup value={after} onValueChange={(id) => onAfter(id as string)}>
          <Menu.RadioItem value="" closeOnClick>
            Now
          </Menu.RadioItem>
          <Menu.Label>After</Menu.Label>
          {choices.map((s) => (
            <Menu.RadioItem key={s.id} value={s.id} closeOnClick>
              <span className="line-clamp-2 [overflow-wrap:anywhere]">{nameOf(s.id)}</span>
            </Menu.RadioItem>
          ))}
        </Menu.RadioGroup>
      </Menu.Content>
    </Menu.Root>
  );
}
