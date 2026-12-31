import { ConfirmDialog } from '@nodaic/ui';
import { useContext, useLayoutEffect, useRef } from 'react';
import type { BusyThread, Settings } from '../api';
import { useSettings } from './common/primitives';
import { ProjectBadge, StateLabel, type StatusWord } from './common/status';
import { TaskList } from './taskActions';
import { Button } from './ui/button';
import { clearRestartReceipt, restartBusyCount, restartStopLabel, saveRestartReceipt } from '../lib/restart';

export { clearRestartReceipt, restartBusyCount, saveRestartReceipt };

/** The state of a Thread that a restart waits for or stops, in words. */
export function busyStateInfo(state: string): { status: StatusWord; label: string } {
  switch (state) {
    case 'working':
      return { status: 'Working', label: 'Working' };
    case 'starting':
      return { status: 'Starting', label: 'Starting' };
    case 'awaiting_answer':
      return { status: 'Needs answer', label: 'Needs answer' };
    case 'awaiting_permission':
      return { status: 'Needs permission', label: 'Needs permission' };
    case 'queued':
      return { status: 'Idle', label: 'Queued' };
    default:
      return { status: 'Working', label: state };
  }
}

export interface RestartConfirmProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onClosed?: () => void;
  anchor: Element | null;
  busy: readonly BusyThread[];
  busyTotal: number;
  runningAction: 'now' | 'idle' | null;
  onForce: () => void;
  /** False when the service refused: the question stays. */
  onIdle: () => Promise<boolean>;
}

/** What becomes of one and of several busy Threads after a restart, by the setting for interrupted turns. */
const AFTER_RESTART = {
  never: [
    'It shows Interrupted; send its message again afterwards.',
    'They show Interrupted; send their message again afterwards.',
  ],
  allow_all: [
    'In Allow all it goes on by itself afterwards; else it shows Interrupted.',
    'Those in Allow all go on by themselves afterwards; the others show Interrupted.',
  ],
  always: ['It goes on by itself afterwards.', 'They go on by themselves afterwards.'],
};

/** What Restart asks while `count` Threads are busy, and what becomes of them. */
export function restartQuestion(count: number, resume: Settings['resume_turns'] = 'allow_all') {
  const [one, many] = AFTER_RESTART[resume];
  return count === 1
    ? { title: 'Restart UAM? 1 thread is busy', text: `Restart now stops it. ${one}` }
    : { title: `Restart UAM? ${count} threads are busy`, text: `Restart now stops them. ${many}` };
}

/** The busy Threads by name, with their states, and how many more there are. */
export function BusyThreads({ busy, count }: Readonly<{ busy: readonly BusyThread[]; count: number }>) {
  const { projects, sessions } = useContext(TaskList);
  const more = Math.max(0, count - busy.length);
  return (
    <ul className="flex max-h-48 max-w-xl flex-col gap-1.5 overflow-y-auto">
      {busy.map((t) => {
        const session = sessions.find((s) => s.id === t.id);
        const project = session ? projects.find((p) => p.id === session.project_id) : undefined;
        const info = busyStateInfo(t.state);
        return (
          <li key={t.id} className="flex min-w-0 items-center gap-2 py-0.5">
            {project && <ProjectBadge badge={project.badge} size="xs" />}
            <span className="min-w-0 flex-1 truncate text-ui text-ink">{t.title}</span>
            <StateLabel status={info.status} text={info.label} className="shrink-0" />
          </li>
        );
      })}
      {more > 0 && <li className="text-caption text-muted">and {more} more</li>}
    </ul>
  );
}

/**
 * Confirmation shown when restarting while Threads are busy: Nodaic's question beside the control that asked, or in the
 * middle on a phone or when that control is off screen. "Restart now" takes initial focus, so it is in the body: the
 * question's own action is "Restart when idle".
 */
export function RestartConfirm({
  open,
  onOpenChange,
  onClosed,
  anchor,
  busy,
  busyTotal,
  runningAction,
  onForce,
  onIdle,
}: Readonly<RestartConfirmProps>) {
  const settings = useSettings();
  const forceRef = useRef<HTMLButtonElement>(null);
  // Focus goes back to the control that asked. From the logo's menu that control is gone when the question opens.
  const asker = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    asker.current = anchor?.closest('button') ?? anchor?.querySelector('button') ?? null;
  }, [anchor]);
  const count = busyTotal || busy.length;
  const { title, text } = restartQuestion(count, settings.resume_turns);

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      onClosed={onClosed}
      anchor={anchor}
      title={title}
      description={text}
      initialFocus={forceRef}
      finalFocus={asker}
      confirmLabel="Restart when idle"
      disabled={!!runningAction}
      errorText="Could not restart."
      onConfirm={async () => {
        if (!(await onIdle())) throw new Error('refused');
      }}
    >
      <BusyThreads busy={busy} count={count} />
      <Button
        ref={forceRef}
        size="md"
        variant="destructive"
        className="w-full"
        loading={runningAction === 'now'}
        disabled={!!runningAction}
        onClick={onForce}
      >
        {restartStopLabel(count)}
      </Button>
    </ConfirmDialog>
  );
}
