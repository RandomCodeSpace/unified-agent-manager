import { Popover } from '@nodaic/ui';
import { useId } from 'react';
import { modelName, type Project } from '../../api';
import { cn } from '../../lib/cn';
import { effortLabel } from '../../lib/composer';
import { useApp } from '../common';
import { ModelButton } from './ModelButton';
import { permissionFace } from './permissionFace';
import { sizeLabel } from '../../lib/models';
import { SPAWNED, type ComposerTask } from './shared';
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
 * The model, the permission and the branch of a Thread that is settled or archived, and of a subagent, which has them
 * from its Thread: the button of the model menu, and behind it the values, with why they cannot change.
 */
export function ReadOnlyValues({
  task,
  settings,
  project,
}: Readonly<{ task: ComposerTask; settings: NextSettings; project?: Project }>) {
  const { session, subagent } = task;
  const { selection, modelLabel, autopilot, mode, modeUnknown } = settings;
  const { meta } = useApp();
  const face = permissionFace(task, settings, 0);
  const branch =
    project && !project.no_git && !subagent
      ? (session.worktree?.branch ?? session.branch ?? project.branch)
      : undefined;
  const why = useId();
  const own = subagent ? { model: subagent.model ?? '', effort: subagent.effort ?? '' } : selection;
  const model = !subagent
    ? modelLabel
    : own.model
      ? modelName(meta, session.provider, own.model)
      : 'Model not reported';
  const reason = subagent
    ? `${SPAWNED} Its permissions come from the thread.`
    : `This thread is read-only. ${session.stage === 'settled' ? 'Reopen' : 'Unarchive'} it to change them.`;
  return (
    <Popover
      side="top"
      aria-label={branch ? 'Model, permission and branch' : 'Model and permission'}
      aria-describedby={why}
      className="w-72"
      trigger={
        <ModelButton
          id="composer-model"
          model={own.model}
          name={model}
          effort={own.effort}
          mode={modeUnknown ? 'unknown' : mode}
          face={face}
          why={reason}
        />
      }
    >
      {/* The rows' own side room, taken back, so their words start where the note does. */}
      <div className="-mx-2">
        <Value label="Model">{model}</Value>
        <Value label="Effort">{effortLabel(own.effort)}</Value>
        {session.capabilities.context_size && !subagent && (
          <Value label="Context size">{sizeLabel(selection.context_size)}</Value>
        )}
        <Value label="Permissions" tone={face.risk.tone}>
          {face.permission}
        </Value>
        {face.executionChoice && <Value label="Autopilot">{autopilot ? 'On' : 'Off'}</Value>}
        {branch && <Value label={session.worktree ? 'Worktree' : 'Branch'}>{branch}</Value>}
      </div>
      <p id={why} className="text-caption text-muted">
        {reason}
      </p>
    </Popover>
  );
}
