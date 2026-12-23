import { ChevronDown, Ellipsis } from 'lucide-react';
import type { RefObject } from 'react';
import { cn } from '../../lib/cn';
import { effortLabel } from '../../lib/composer';
import { formatCount } from '../../lib/cost';
import { sessionGrants } from '../../lib/transcript';
import { ComposerTools, TOOL_LABEL, type Tool, type ToolsHandle, type ToolsTrigger } from '../ComposerTools';
import { contextShown } from '../ComposerUsage';
import { ExecutionItems } from '../ExecutionStatus';
import { Button } from '../ui/button';
import { Menu, type ActionItem } from '../ui/menu';
import { Tip } from '../ui/tooltip';
import { PermissionItems } from './PermissionItems';
import { settingsFace } from './settingsFace';
import { PHONE_PICKER, SPAWNED, contextReason, effortReason, sizeLabel, type ComposerTask } from './shared';
import type { ExecutionControl } from './useComposerPickers';
import type { NextSettings, SettingsChoices } from './useNextSettings';

/**
 * The settings chip: the effort, the permission and what needs an eye, with the menu that changes them and the Tools
 * panel its last rows open. The panel answers the composer's `/context` through `tools`.
 */
export function SettingsMenu({
  task,
  settings,
  choices,
  execution,
  tools,
  busy,
  onlyRisk = false,
}: Readonly<{
  task: ComposerTask;
  settings: NextSettings;
  choices: SettingsChoices;
  execution: ExecutionControl;
  tools: RefObject<ToolsHandle | null>;
  busy: boolean;
  /** The chip shows only when it has a risk to say; the Tools panel opens without it too ("Change budget"). */
  onlyRisk?: boolean;
}>) {
  const { session, newTask, subagent, live, locked } = task;
  const { selection, selectedModel, mode, autopilot } = settings;
  const effort = subagent ? (subagent.effort ?? '') : selection.effort;
  // A level removed from a custom model can still be reset to Default.
  const modelEffort = effortReason(selectedModel);
  const noEffort = subagent ? !subagent.effort : !effort && !!modelEffort;
  // "Allow for this session" grants bypass Safe and Assisted; in Allow all they allow nothing more, so they are not listed.
  const grants =
    newTask || subagent || mode === 'yolo' ? [] : sessionGrants(session.interactions, session.grants_cleared_at);
  const face = settingsFace(task, settings, noEffort ? null : effort, grants.length);
  const firstRisk = face.words.find((p) => p.tone);
  const risky = !!firstRisk;
  /** Why the settings show as values only: a subagent's are its own, a settled Thread's are read-only. */
  const valuesOnly = subagent
    ? `${SPAWNED} Permissions come from the Thread.`
    : locked
      ? 'This thread is read-only.'
      : '';

  const menu = (trigger: ToolsTrigger) => (
    <Menu.Root modal={false} onOpenChange={execution.onOpenChange}>
      <Tip
        label={
          <>
            Effort, permissions and context: {face.text}
            <span className="block text-on-primary/70">{valuesOnly || face.risk.text}</span>
          </>
        }
      >
        <Menu.Trigger
          ref={trigger.anchor}
          render={
            <Button
              id="composer-settings"
              size="sm"
              variant="subtle"
              aria-label={`Settings: ${face.text}`}
              aria-busy={busy}
              className="min-w-0 shrink text-muted pointer-coarse:min-w-11"
            />
          }
        >
          <span className="min-w-0 truncate">
            {face.words.map((p, i) => (
              <span key={p.text} className={p.tone ?? 'max-sm:hidden'}>
                {/* A phone shows the risky words alone: the first of them has no separator there. */}
                {i > 0 && <span className={cn('text-faint', p.tone && p === firstRisk && 'max-sm:hidden')}> · </span>}
                {p.text}
              </span>
            ))}
          </span>
          {!risky && <Ellipsis aria-hidden="true" className="sm:hidden" />}
          <ChevronDown aria-hidden="true" className="!size-3 text-faint max-sm:hidden" />
        </Menu.Trigger>
      </Tip>
      <Menu.Content side="top" align="start" className={cn('w-80', PHONE_PICKER)}>
        {valuesOnly ? (
          <>
            <Value label="Effort">{noEffort ? 'Model default' : effortLabel(effort)}</Value>
            <Value label="Permissions" tone={face.risk.tone}>
              {face.permission}
            </Value>
            {face.executionChoice && (
              <Value label="Execution">{autopilot ? 'Autopilot' : face.execution || 'Interactive'}</Value>
            )}
            {!subagent && <Value label="Context size">{sizeLabel(selection.context_size)}</Value>}
            <p className="max-w-72 px-2 py-1 text-caption text-muted">{valuesOnly}</p>
          </>
        ) : (
          <>
            <EffortItems
              settings={settings}
              none={noEffort}
              disabled={busy}
              onChoose={(e) => choices.onSettings({ effort: e })}
            />
            <Menu.Separator />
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
                <ExecutionItems
                  execution={session.execution}
                  autopilotOffered={settings.autopilotOffered}
                  reason={execution.reason}
                  busy={busy}
                  onChange={choices.onChooseExecution}
                  onRetry={execution.error ? execution.retry : undefined}
                />
              </>
            )}
            {/* A model with one size has nothing to choose here. */}
            {!contextReason(selectedModel, !!session.capabilities.context_size) && (
              <>
                <Menu.Separator />
                <ContextSizeItems
                  settings={settings}
                  disabled={busy}
                  onChoose={(size) => choices.onSettings({ context_size: size })}
                />
              </>
            )}
          </>
        )}
        {trigger.tools.length > 0 && (
          <>
            <Menu.Separator />
            <Menu.Actions items={trigger.tools.map((tool) => toolRow(tool, task, face.contextPct, trigger.open))} />
          </>
        )}
      </Menu.Content>
    </Menu.Root>
  );

  return (
    <ComposerTools
      ref={tools}
      session={session}
      model={settings.catalog.find((m) => m.id === session.model)}
      agentReason={locked ? 'This thread is read-only.' : live || busy ? 'The agent changes between turns.' : undefined}
      subagent={subagent}
      onAgent={choices.onChooseAgent}
      onStyle={subagent ? undefined : choices.onChooseStyle}
      onSkills={subagent ? undefined : choices.onChooseSkills}
      onBudget={newTask && !subagent ? choices.onChooseBudget : undefined}
      styleReason={newTask ? undefined : 'Fixed when the Thread started.'}
    >
      {onlyRisk && !risky ? () => null : menu}
    </ComposerTools>
  );
}

/** A row of the menu that opens a tab of the Tools panel; the context's says how full it is. */
function toolRow(tool: Tool, { session }: ComposerTask, contextPct: number, open: (tool: Tool) => void): ActionItem {
  const context = tool === 'context' && session.context && session.context.limit > 0 ? session.context : null;
  return {
    key: tool,
    label: context && contextShown(session) ? `Context ${contextPct}% used` : TOOL_LABEL[tool],
    detail: context ? `${formatCount(context.used)} of ${formatCount(context.limit)} tokens` : undefined,
    takesFocus: true,
    onSelect: () => open(tool),
  };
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

function Segment({ value, disabled, children }: Readonly<{ value: string; disabled: boolean; children: string }>) {
  return (
    <Menu.RadioItem
      value={value}
      disabled={disabled}
      className="w-auto min-w-0 flex-none px-2 aria-checked:bg-fill aria-checked:font-medium aria-checked:text-ink [&_svg]:hidden"
    >
      {children}
    </Menu.RadioItem>
  );
}

/** The efforts of the next message's model; the ones its account cannot use say why. */
function EffortItems({
  settings: { selection, selectedModel },
  none,
  disabled,
  onChoose,
}: Readonly<{ settings: NextSettings; none: boolean; disabled: boolean; onChoose: (effort: string) => void }>) {
  const unavailable = selectedModel?.unavailable_efforts ?? [];
  return (
    <Menu.Group>
      <Menu.Label>Effort</Menu.Label>
      {none ? (
        <p className="px-2 py-1 text-caption text-muted">Model default</p>
      ) : (
        <Menu.RadioGroup
          value={selection.effort}
          disabled={disabled}
          onValueChange={(v) => onChoose(v as string)}
          className="flex flex-wrap gap-0.5 px-1"
        >
          <Segment value="" disabled={disabled}>
            Default
          </Segment>
          {(selectedModel?.efforts ?? []).map((e) => (
            <Segment key={e} value={e} disabled={disabled}>
              {effortLabel(e)}
            </Segment>
          ))}
          {unavailable.map((u) => (
            <Segment key={u.effort} value={u.effort} disabled>
              {effortLabel(u.effort)}
            </Segment>
          ))}
        </Menu.RadioGroup>
      )}
      {unavailable.map((u) => (
        <p key={u.effort} className="px-2 py-0.5 text-caption text-muted">
          {effortLabel(u.effort)}: {u.reason}
        </p>
      ))}
    </Menu.Group>
  );
}

function ContextSizeItems({
  settings: { selection, selectedModel },
  disabled,
  onChoose,
}: Readonly<{ settings: NextSettings; disabled: boolean; onChoose: (size: string) => void }>) {
  const sizes = selectedModel?.context_sizes ?? [];
  return (
    <Menu.Group>
      <Menu.Label>Context size</Menu.Label>
      <Menu.RadioGroup
        value={selection.context_size}
        disabled={disabled}
        onValueChange={(v) => onChoose(v as string)}
        className="flex flex-wrap gap-0.5 px-1"
      >
        {!sizes.some((s) => s.id === 'default') && (
          <Segment value="default" disabled={disabled}>
            Default
          </Segment>
        )}
        {sizes.map((s) => (
          <Segment
            key={s.id}
            value={s.id}
            disabled={disabled}
          >{`${sizeLabel(s.id)} · ${formatCount(s.tokens)}`}</Segment>
        ))}
      </Menu.RadioGroup>
      {sizes.some((s) => s.id === 'long_context') && (
        <p className="px-2 py-0.5 text-caption text-muted">Long context may cost more.</p>
      )}
    </Menu.Group>
  );
}
