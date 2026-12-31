import { Menu, MenuSeparator, Popover } from '@nodaic/ui';
import { ChevronDown, Repeat2 } from 'lucide-react';
import { useState, type RefObject } from 'react';
import { cn } from '../../lib/cn';
import { sessionGrants } from '../../lib/transcript';
import { Button } from '../ui/button';
import { Tip } from '../ui/tooltip';
import { AutopilotItems } from './AutopilotItems';
import { PermissionItems } from './PermissionItems';
import { permissionFace } from './permissionFace';
import { Value } from './ReadOnlyValues';
import type { ComposerTask } from './shared';
import type { ExecutionControl } from './useComposerPickers';
import type { NextSettings, SettingsChoices } from './useNextSettings';

/** What a narrow row leaves out. */
const NARROW = '@max-[30rem]/toolbar:hidden';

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
  anchor?: RefObject<HTMLButtonElement | null>;
}>) {
  const { newTask, subagent, locked } = task;
  const { mode, autopilot } = settings;
  const [open, setOpen] = useState(false);
  const face = permissionFace(task, settings, grantsOf(task, mode).length);
  const firstRisk = face.words.find((p) => p.tone);
  // Beside a risky permission a narrow row has a glyph for Autopilot, since both words rarely fit.
  const glyph = face.words[0].tone ? face.words.find((p) => p.autopilot) : undefined;
  if (onlyRisk && !firstRisk) return null;
  /** Why the permissions show as values only: a subagent's come from its Thread, a settled Thread's are read-only. */
  const valuesOnly = subagent ? 'Permissions come from the thread.' : locked ? 'This thread is read-only.' : '';
  const trigger = (
    <Tip
      label={
        <>
          Permissions: {face.text}
          <span className="block text-muted">{valuesOnly || face.risk.text}</span>
        </>
      }
    >
      <Button
        ref={anchor}
        id="composer-permissions"
        size="sm"
        variant="subtle"
        aria-label={`Permissions: ${face.text}`}
        aria-busy={busy}
        className="min-w-8 shrink pointer-coarse:min-w-11 @max-[20rem]/toolbar:gap-0.5"
        tone="neutral"
      >
        <face.risk.Icon aria-hidden="true" className={face.words[0].tone} />
        {glyph && <Repeat2 aria-hidden="true" className={cn('@min-[30rem]/toolbar:hidden', glyph.tone)} />}
        {/* One line: a word that does not fit wraps out of sight whole, the last one first, down to the shield. */}
        <span className={cn('flex h-lh min-w-0 flex-wrap overflow-hidden', !firstRisk && NARROW)}>
          <span aria-hidden="true" className="h-lh w-0" />
          {face.words.map((p, i) => (
            <span key={p.text} className={cn('whitespace-pre', p.tone ?? NARROW, p === glyph && NARROW)}>
              {/* A narrow row shows the risky words alone: the first of them has no separator there. */}
              {i > 0 && <span className={cn('text-faint', p.tone && p === firstRisk && NARROW)}> · </span>}
              {p.text}
            </span>
          ))}
          {/* Shrinking starts with this, so a part of a pixel takes no word. */}
          <span aria-hidden="true" className="h-lh w-0.5" />
        </span>
        {!valuesOnly && <ChevronDown aria-hidden="true" className={cn('!size-3 text-faint', NARROW)} />}
      </Button>
    </Tip>
  );
  if (valuesOnly)
    return (
      <Popover side={newTask ? 'bottom' : 'top'} aria-label="Permissions" className="w-72" trigger={trigger}>
        <Value label="Permissions" tone={face.risk.tone}>
          {face.permission}
        </Value>
        {face.executionChoice && <Value label="Autopilot">{autopilot ? 'On' : 'Off'}</Value>}
        <p className="px-2 py-1 text-caption text-muted">{valuesOnly}</p>
      </Popover>
    );
  return (
    <Menu
      side={newTask ? 'bottom' : 'top'}
      phone="sheet"
      title="Permissions"
      className="sm:w-72"
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        execution.onOpenChange(next);
      }}
      trigger={trigger}
    >
      <PermissionChoices
        task={task}
        settings={settings}
        choices={choices}
        execution={execution}
        busy={busy}
        onAsk={() => setOpen(false)}
      />
    </Menu>
  );
}

// Session grants bypass Safe and Assisted; in Allow all they allow nothing more, so they are not listed.
const grantsOf = ({ session, newTask, subagent }: ComposerTask, mode: NextSettings['mode']) =>
  newTask || subagent || mode === 'yolo' ? [] : sessionGrants(session.interactions, session.grants_cleared_at);

/** The items that change the permission and Autopilot: of the menu above, and of the one beside a permission that waits. */
export function PermissionChoices({
  task,
  settings,
  choices,
  execution,
  busy,
  onAsk,
}: Readonly<{
  task: ComposerTask;
  settings: NextSettings;
  choices: SettingsChoices;
  execution: ExecutionControl;
  busy: boolean;
  /** A question about the riskiest pair comes: the menu closes for it. */
  onAsk?: () => void;
}>) {
  const { session } = task;
  const { mode, autopilot } = settings;
  const grants = grantsOf(task, mode);
  return (
    <>
      <PermissionItems
        session={session}
        settings={settings}
        grants={grants}
        busy={busy}
        onChooseMode={choices.onChooseMode}
      />
      {permissionFace(task, settings, grants.length).executionChoice && (
        <>
          <MenuSeparator />
          <AutopilotItems
            execution={session.execution}
            on={autopilot}
            offered={settings.autopilotOffered}
            control={execution}
            busy={busy}
            onChange={(next) => {
              if (mode === 'yolo' && !autopilot) onAsk?.();
              choices.onChooseExecution(next);
            }}
          />
        </>
      )}
    </>
  );
}
