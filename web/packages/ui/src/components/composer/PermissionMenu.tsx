import { ChevronDown, Repeat2 } from 'lucide-react';
import { cn } from '../../lib/cn';
import { sessionGrants } from '../../lib/transcript';
import { Button } from '../ui/button';
import { Menu } from '../ui/menu';
import { Tip } from '../ui/tooltip';
import { AutopilotItems } from './AutopilotItems';
import { PermissionItems } from './PermissionItems';
import { permissionFace } from './permissionFace';
import { PHONE_PICKER, type ComposerTask } from './shared';
import type { ExecutionControl } from './useComposerPickers';
import type { NextSettings, SettingsChoices } from './useNextSettings';

/** What the agent may do: a shield with the permission and Autopilot, and the menu that changes the two. */
export function PermissionMenu({
  task,
  settings,
  choices,
  execution,
  busy,
  onlyRisk = false,
  anchor,
}: Readonly<{
  task: ComposerTask;
  settings: NextSettings;
  choices: SettingsChoices;
  execution: ExecutionControl;
  busy: boolean;
  /** The button shows only when it has a risk to say (beside a question). */
  onlyRisk?: boolean;
  /** Where the Tools panel opens from while the ring is not on the row. */
  anchor?: (element: HTMLElement | null) => void;
}>) {
  const { session, newTask, subagent, locked } = task;
  const { mode, autopilot } = settings;
  // "Allow for this session" grants bypass Safe and Assisted; in Allow all they allow nothing more, so they are not listed.
  const grants =
    newTask || subagent || mode === 'yolo' ? [] : sessionGrants(session.interactions, session.grants_cleared_at);
  const face = permissionFace(task, settings, grants.length);
  const firstRisk = face.words.find((p) => p.tone);
  // Beside a risky permission a narrow row has a glyph for Autopilot, since both words rarely fit.
  const glyph = face.words[0].tone ? face.words.find((p) => p.autopilot) : undefined;
  if (onlyRisk && !firstRisk) return null;
  /** Why the permissions show as values only: a subagent's come from its Thread, a settled Thread's are read-only. */
  const valuesOnly = subagent ? 'Permissions come from the thread.' : locked ? 'This thread is read-only.' : '';
  return (
    <Menu.Root modal={false} onOpenChange={execution.onOpenChange}>
      <Tip
        label={
          <>
            Permissions: {face.text}
            <span className="block text-on-primary/70">{valuesOnly || face.risk.text}</span>
          </>
        }
      >
        <Menu.Trigger
          ref={anchor}
          render={
            <Button
              id="composer-permissions"
              size="sm"
              variant="subtle"
              aria-label={`Permissions: ${face.text}`}
              aria-busy={busy}
              className="min-w-8 shrink text-muted @max-md/toolbar:px-1.5 pointer-coarse:min-w-11"
            />
          }
        >
          <face.risk.Icon aria-hidden="true" className={face.words[0].tone} />
          {glyph && <Repeat2 aria-hidden="true" className={cn('@min-md/toolbar:hidden', glyph.tone)} />}
          {/* One line: a word that does not fit wraps out of sight whole, the last one first, down to the shield. */}
          <span className={cn('flex h-lh min-w-0 flex-wrap overflow-hidden', !firstRisk && '@max-md/toolbar:hidden')}>
            <span aria-hidden="true" className="h-lh w-0" />
            {face.words.map((p, i) => (
              <span
                key={p.text}
                className={cn(
                  'whitespace-pre',
                  p.tone ?? '@max-md/toolbar:hidden',
                  p === glyph && '@max-md/toolbar:hidden',
                )}
              >
                {/* A narrow row shows the risky words alone: the first of them has no separator there. */}
                {i > 0 && (
                  <span className={cn('text-faint', p.tone && p === firstRisk && '@max-md/toolbar:hidden')}> · </span>
                )}
                {p.text}
              </span>
            ))}
            {/* Shrinking starts with this, so a part of a pixel takes no word. */}
            <span aria-hidden="true" className="h-lh w-0.5" />
          </span>
          <ChevronDown aria-hidden="true" className="!size-3 text-faint @max-md/toolbar:hidden" />
        </Menu.Trigger>
      </Tip>
      <Menu.Content side="top" align="start" grows className={cn('w-72', PHONE_PICKER)}>
        {valuesOnly ? (
          <>
            <Value label="Permissions" tone={face.risk.tone}>
              {face.permission}
            </Value>
            {face.executionChoice && <Value label="Autopilot">{autopilot ? 'On' : 'Off'}</Value>}
            <p className="px-2 py-1 text-caption text-muted">{valuesOnly}</p>
          </>
        ) : (
          <>
            <PermissionItems
              session={session}
              settings={settings}
              grants={grants}
              busy={busy}
              onChooseMode={choices.onChooseMode}
            />
            {face.executionChoice && (
              <>
                <Menu.Separator />
                <AutopilotItems
                  execution={session.execution}
                  on={autopilot}
                  offered={settings.autopilotOffered}
                  control={execution}
                  busy={busy}
                  asks={mode === 'yolo' && !autopilot}
                  onChange={choices.onChooseExecution}
                />
              </>
            )}
          </>
        )}
      </Menu.Content>
    </Menu.Root>
  );
}

/** A setting that cannot change here, as its name and value. */
function Value({ label, tone, children }: Readonly<{ label: string; tone?: string; children: string }>) {
  return (
    <p className="flex items-baseline gap-3 px-2 py-1 text-ui">
      <span className="w-24 shrink-0 text-caption text-muted">{label}</span>
      <span className={cn('min-w-0 text-body', tone)}>{children}</span>
    </p>
  );
}
