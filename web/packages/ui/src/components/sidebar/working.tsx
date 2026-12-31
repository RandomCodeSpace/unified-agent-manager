import { Row, Text } from '@nodaic/ui';
import { useContext, useId, useMemo, useState } from 'react';
import { usePage } from '../../lib/page';
import { plural } from '../../lib/plural';
import { threadActivity, type ThreadActivity } from '../../lib/tasks';
import { WorkingMark } from '../common/status';
import { TaskList } from '../taskActions';
import { Button } from '../ui/button';
import { ButtonPopover } from '../ui/late';
import { Tip } from '../ui/tooltip';
import { threadItem } from './items';
import { ThreadRows } from './threadRows';

/** The Threads at work, each with its step; a press opens it. UAM's own model calls are the last line. */
function WorkingThreads({ activity, onOpen }: Readonly<{ activity: ThreadActivity; onOpen: () => void }>) {
  const { openTask } = useContext(TaskList);
  const doing = usePage((s) => s.doing);
  const background = usePage((s) => s.modelCalls?.background ?? 0);
  const rows = useMemo(
    () =>
      activity.working.map((s) => threadItem(s, { project: activity.projectOf.get(s.project_id), doing: doing[s.id] })),
    [activity, doing],
  );
  return (
    <>
      <ThreadRows
        label="Threads at work"
        fits
        className="-mx-2.5 max-h-[60dvh]"
        rows={rows}
        projectOf={activity.projectOf}
        onOpen={(id) => {
          onOpen();
          openTask(id);
        }}
      />
      {background > 0 && (
        <Row
          look="quiet"
          end={
            <Text as="span" size="s" tone="work">
              {plural(background, 'call')}
            </Text>
          }
        >
          Background AI
        </Row>
      )}
    </>
  );
}

/** How many Threads work, only while one does, and the list of them: on the rail, which has no list of its own. */
export function WorkingButton() {
  const { projects, sessions } = useContext(TaskList);
  const activity = useMemo(() => threadActivity(projects, sessions), [projects, sessions]);
  const [open, setOpen] = useState(false);
  const countId = useId();
  const n = activity.working.length;
  // Closed with the last one, so the list does not come back by itself with the next.
  if (n === 0 && open) setOpen(false);
  if (n === 0) return null;
  const label = `${n} working`;
  return (
    <ButtonPopover
      open={open}
      onOpenChange={setOpen}
      side="right"
      className="w-88 max-w-88"
      title={
        <span className="flex flex-wrap items-baseline justify-between gap-2">
          Working now
          <span aria-hidden="true" id={countId} className="text-caption font-normal text-muted tabular-nums">
            {plural(n, 'thread')}
          </span>
        </span>
      }
      aria-describedby={countId}
      button={
        <Tip label={label} side="right">
          <Button size="icon" aria-label={label} className="tabular-nums" tone="work">
            <span className="inline-flex items-center gap-0.5">
              <WorkingMark />
              <span className="text-meta leading-none">{n}</span>
            </span>
          </Button>
        </Tip>
      }
    >
      <WorkingThreads activity={activity} onOpen={() => setOpen(false)} />
    </ButtonPopover>
  );
}
