import { SlidersHorizontal } from 'lucide-react';
import type { Project } from '../../api';
import { cn } from '../../lib/cn';
import { effortLabel } from '../../lib/composer';
import { Button } from '../ui/button';
import { Popover } from '../ui/popover';
import { permissionFace } from './permissionFace';
import { sizeLabel, type ComposerTask } from './shared';
import type { NextSettings } from './useNextSettings';

/** A setting that cannot change here, as its name and value. */
export function Value({ label, tone, children }: Readonly<{ label: string; tone?: string; children: string }>) {
  return (
    <p className="flex items-baseline gap-3 px-2 py-1 text-ui">
      <span className="w-24 shrink-0 text-caption text-muted">{label}</span>
      <span className={cn('min-w-0 text-body [overflow-wrap:anywhere]', tone)}>{children}</span>
    </p>
  );
}

/**
 * A settled or archived Thread's model, permission and branch behind one quiet button, where a narrow row has room for
 * its state and Reopen alone. They are values, with why they cannot change.
 */
export function ReadOnlyValues({
  task,
  settings,
  project,
}: Readonly<{ task: ComposerTask; settings: NextSettings; project?: Project }>) {
  const { session } = task;
  const { selection, modelLabel, autopilot } = settings;
  const face = permissionFace(task, settings, 0);
  const branch =
    project && !project.no_git ? (session.worktree?.branch ?? session.branch ?? project.branch) : undefined;
  return (
    <Popover.Root>
      <Popover.Trigger
        render={
          <Button
            size="icon"
            variant="subtle"
            aria-label={branch ? 'Model, permission and branch' : 'Model and permission'}
            className="shrink-0 text-muted pointer-coarse:size-11"
          />
        }
      >
        <SlidersHorizontal aria-hidden="true" />
      </Popover.Trigger>
      <Popover.Content className="w-72 gap-0 px-1">
        <Value label="Model">{modelLabel}</Value>
        <Value label="Effort">{effortLabel(selection.effort)}</Value>
        {session.capabilities.context_size && <Value label="Context size">{sizeLabel(selection.context_size)}</Value>}
        <Value label="Permissions" tone={face.risk.tone}>
          {face.permission}
        </Value>
        {face.executionChoice && <Value label="Autopilot">{autopilot ? 'On' : 'Off'}</Value>}
        {branch && <Value label={session.worktree ? 'Worktree' : 'Branch'}>{branch}</Value>}
        <Popover.Description className="px-2 py-1">
          This thread is read-only. {session.stage === 'settled' ? 'Reopen' : 'Unarchive'} it to change them.
        </Popover.Description>
      </Popover.Content>
    </Popover.Root>
  );
}
