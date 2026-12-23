import {
  Archive,
  ArchiveRestore,
  ChevronDown,
  Cpu,
  Ellipsis,
  Paperclip,
  Square,
  Star,
  TriangleAlert,
} from 'lucide-react';
import { memo, useState, type ReactNode, type RefObject } from 'react';
import {
  describeError,
  modelName,
  providerLabel,
  type Meta,
  type Model,
  type PermissionMode,
  type Project,
  type PromptMode,
  type PromptSettings,
  type Question,
  type SessionDetail,
  type Settings,
  type Subagent,
} from '../../api';
import { useApi } from '../../ApiContext';
import { cn } from '../../lib/cn';
import { effortLabel } from '../../lib/composer';
import { estimateTurnCost, formatCount, formatCredits, ringFraction, ringTone } from '../../lib/cost';
import { hintPath } from '../../lib/fileReferences';
import { awaitsUser, sessionGrants, type SessionGrant } from '../../lib/transcript';
import { ASIDE_COMMAND } from '../AskAside';
import { secretAction } from '../ComposerSecret';
import { ComposerTools, TOOL_LABEL, type Tool, type ToolsHandle, type ToolsTrigger } from '../ComposerTools';
import { contextShown } from '../ComposerUsage';
import { ExecutionItems } from '../ExecutionStatus';
import { ModelIcon } from '../ModelIcon';
import { PlaceFoot } from '../PlacePicker';
import { Loading, clockTime, useApp, useMedia } from '../common';
import { Appear } from '../ui/appear';
import { Button } from '../ui/button';
import { Chip } from '../ui/chip';
import { PHONE } from '../ui/dialog';
import { Menu, type ActionItem } from '../ui/menu';
import { Tip } from '../ui/tooltip';
import { Picker } from './Picker';
import { PriceCells, PriceHead, costNotes } from './modelPrices';
import {
  ASSISTED_RISKS,
  CHOICE_ICON,
  CHOICE_LABEL,
  LIMITS_TEXT,
  MODIFIED_KEY,
  PERMISSION_LABEL,
  PHONE_PICKER,
  RISKS,
  SPAWNED,
  UNKNOWN_RISK,
  AFTER_SETUP,
  WAIT_START,
  contextReason,
  effortReason,
  sizeLabel,
  type Answering,
  type Choice,
  type NewTask,
} from './shared';

/** What each permission lets through, in the settings menu: also what the owner cannot guess from its name. */
const MODE_LINE = {
  safe: 'Asks before risky actions.',
  assisted: 'gpt-6-luna allows what it approves; the rest ask you. Each review is a model call.',
  yolo: 'Approves eligible requests by itself. The main agent can also work across projects, create folders and register projects.',
} as const;
/** The tone of a permission that lets something through without asking; Safe has none. */
const PERMISSION_TONE: Partial<Record<PermissionMode | 'unknown', string>> = {
  unknown: 'text-warning',
  yolo: 'text-attention',
  assisted: 'text-body',
};
/** The context share from which the settings chip names it (lib/cost ringTone's `attention`). */
const CONTEXT_FULL = 0.8;

/** Memoized: a keystroke changes only the text box, and the composer keeps every other prop the same. */
export const ComposerToolbar = memo(ComposerToolbarView);

function ComposerToolbarView({
  session,
  meta,
  appSettings,
  project,
  newTask,
  subagent,
  answering,
  unopened,
  editing,
  hasText,
  staged,
  cmdName,
  cmdArgs,
  asideOK,
  locked,
  settledRow,
  live,
  busy,
  stopping,
  stopShown,
  backgroundRunning,
  reopenBusy,
  onReopen,
  fileInput,
  answerImages,
  attachReason,
  gateNote,
  onAddFiles,
  catalogPending,
  catalog,
  models,
  selectedModel,
  selection,
  hiddenModel,
  modelLabel,
  routed,
  settingsLocked,
  tools,
  onSettings,
  onChooseAgent,
  onChooseStyle,
  onChooseSkills,
  onChooseBudget,
  mode,
  modeUnknown,
  autopilot,
  autopilotOffered,
  executionReason,
  commandsError,
  onRetryCommands,
  onExecutionOpenChange,
  onChooseMode,
  onChooseExecution,
  stopButton,
  onStop,
  onDecline,
  twoChoices,
  enter,
  modified,
  primary,
  other,
  blocked,
  empty,
  cannotSubmit,
  sendOff,
  settingsSteerReason,
  steerBlocked,
  onSend,
  onSendPress,
  compactOffered,
  onSendWithoutCompacting,
}: Readonly<{
  session: SessionDetail;
  meta: Meta | null;
  appSettings: Settings;
  project?: Project;
  newTask?: NewTask;
  subagent?: Subagent;
  answering: Answering | null;
  /** A question of the form was never opened: Enter opens it, and only the button sends. */
  unopened: boolean;
  editing: boolean;
  /** The text box holds more than blanks. */
  hasText: boolean;
  staged: string[];
  /** The command the text starts with, and whether it has arguments: not its text, which changes on every key. */
  cmdName: string;
  cmdArgs: boolean;
  asideOK: boolean;
  locked: boolean;
  settledRow: boolean;
  live: boolean;
  busy: string | null;
  stopping: boolean;
  stopShown: boolean;
  backgroundRunning: boolean;
  reopenBusy: boolean;
  onReopen: () => void;
  fileInput: RefObject<HTMLInputElement | null>;
  answerImages: Question['images'] | undefined;
  attachReason: string;
  gateNote: string;
  onAddFiles: (list: File[]) => void;
  catalogPending: boolean;
  catalog: Model[];
  models: Model[];
  selectedModel?: Model;
  selection: PromptSettings;
  hiddenModel?: boolean;
  modelLabel: string;
  routed: string | null;
  settingsLocked: boolean;
  tools: RefObject<ToolsHandle | null>;
  onSettings: (body: { model?: string; effort?: string; context_size?: string; mode?: PermissionMode }) => void;
  onChooseAgent: (agent: string) => void;
  onChooseStyle: (style: string) => void;
  onChooseSkills: (skills: string[] | undefined) => void;
  /** Sets a new Thread's budget, held for its launch. */
  onChooseBudget: (budget: { credits: number; quota_percent: number }) => void;
  mode: PermissionMode;
  modeUnknown: boolean;
  autopilot: boolean;
  autopilotOffered: boolean;
  executionReason: string;
  commandsError: string | null;
  onRetryCommands: () => void;
  onExecutionOpenChange: (open: boolean) => void;
  onChooseMode: (next: PermissionMode) => void;
  onChooseExecution: (next: 'interactive' | 'autopilot') => void;
  stopButton: RefObject<HTMLButtonElement | null>;
  onStop: () => void;
  onDecline: (how?: 'decline' | 'cancel') => void;
  twoChoices: boolean;
  enter: PromptMode;
  modified: PromptMode;
  primary: 'steer' | 'queue';
  other: 'steer' | 'queue';
  blocked: string;
  empty: boolean;
  cannotSubmit: boolean;
  sendOff: boolean;
  settingsSteerReason: string;
  steerBlocked: string;
  onSend: (mode: PromptMode) => void;
  /** Any press of Send, also while it cannot send: a command list a close held back loads again. */
  onSendPress: () => void;
  /** Compact first is offered (docs/guide/usage-and-budgets.md "Compact first"): Send compacts, then sends, with a menu to send without. */
  compactOffered: boolean;
  /** The Send menu's other item while Compact first is offered: sends this message at once, without compacting. */
  onSendWithoutCompacting: () => void;
}>) {
  const effort = subagent ? (subagent.effort ?? '') : selection.effort;
  const contextSize = selection.context_size;
  const sizes = selectedModel?.context_sizes ?? [];
  // A level removed from a custom model can still be reset to Default.
  const modelEffort = effortReason(selectedModel);
  const noEffort = subagent ? !subagent.effort : !effort && !!modelEffort;
  const noContext = contextReason(selectedModel, !!session.capabilities.context_size);
  const phone = useMedia(PHONE);
  // The Model picker: prices in aligned columns under one unit, where the provider reports usage. The
  // model new Threads start on (Settings, New threads) is the favourite: it leads the list with a star. No new setting.
  const priced = !!session.capabilities.usage;
  const recentRoute =
    session.model === 'auto' && session.last_model ? models.find((m) => m.id === session.last_model) : undefined;
  const favorite = appSettings.task_defaults?.provider === session.provider ? appSettings.task_defaults.model : '';
  // The models hidden in Settings are not in the menu: its last row counts them and opens Settings on Models.
  const { openModels } = useApp();
  const hiddenCount = subagent ? 0 : catalog.length - models.length;
  const listedModels = favorite
    ? [...models.filter((m) => m.id === favorite), ...models.filter((m) => m.id !== favorite)]
    : models;

  /** A command waits for a password or a token (`ComposerSecret`). */
  const secret = answering?.kind === 'question' ? answering.interaction.secret : undefined;
  /** The ticked open issues, which Send starts a Thread from each. */
  const issues = newTask?.issues;
  /** The send button's name: what Enter does now. */
  function describeSend(): string {
    if (answering) {
      if (busy === 'answer') return 'Submitting…';
      if (secret) return secretAction(secret);
      if (answering.kind === 'question') return 'Answer';
      if (hasText) return 'Send plan feedback';
      return staged.includes('exit_only') ? 'Leave planning' : 'Approve plan';
    }
    if (editing) return busy === 'send' ? 'Submitting…' : 'Rewind and send';
    if (busy === enter) return 'Submitting…';
    if (issues) return issues === 1 ? 'Start thread' : `Start ${issues} threads`;
    if (cmdName === ASIDE_COMMAND) return cmdArgs ? 'Ask aside' : 'Show asides';
    if (cmdName) return `Run /${cmdName}`;
    if (compactOffered) return 'Compact and send';
    if (!live) return 'Send';
    return CHOICE_LABEL[primary];
  }
  const sendLabel = describeSend();

  // Allow all also answers the requests already waiting (the service claims each one it can allow once): the item names them.
  const allowedOnSwitch =
    mode === 'yolo' || modeUnknown
      ? []
      : session.interactions.filter(
          (ix) => awaitsUser(ix) && ix.kind === 'permission' && ix.options?.some((o) => o.allow_once && !o.reject),
        );
  const yoloDescription = allowedOnSwitch.length ? (
    <>
      {MODE_LINE.yolo}
      <span className="mt-1 flex items-start gap-1 text-warning">
        <TriangleAlert aria-hidden="true" className="mt-0.5 size-3 shrink-0" />
        Also allows {allowedOnSwitch.length === 1 ? '1 waiting request' : `${allowedOnSwitch.length} waiting requests`}
      </span>
      {allowedOnSwitch.slice(0, 3).map((ix) => (
        <span key={ix.id} className="block truncate pl-4 font-mono text-code-sm text-body">
          {ix.detail?.split('\n').find((l) => l.trim()) ?? ix.title}
        </span>
      ))}
    </>
  ) : (
    MODE_LINE.yolo
  );
  // "Allow for this session" grants bypass Safe and Assisted; in Allow all they allow nothing more, so they are not listed.
  const grants =
    newTask || subagent || mode === 'yolo' ? [] : sessionGrants(session.interactions, session.grants_cleared_at);
  const modeChoices: Choice[] = [
    { value: 'safe', label: 'Safe', description: MODE_LINE.safe },
    // Opt-in where the provider supports it; a Task already in it keeps showing it. A runtime that refused it shows why, disabled.
    ...(session.capabilities.assisted_permissions || mode === 'assisted' || session.capabilities.assisted_unavailable
      ? [
          {
            value: 'assisted',
            label: 'Assisted',
            description: session.capabilities.assisted_unavailable ?? MODE_LINE.assisted,
            disabled: !!session.capabilities.assisted_unavailable && mode !== 'assisted',
          },
        ]
      : []),
    { value: 'yolo', label: 'Allow all', description: yoloDescription },
  ];
  // A draft offers the same group; its choice is held for the launch.
  const executionSupported = !!session.capabilities.execution_modes;
  // The execution choice shows only while Autopilot is offered; a Thread still in Autopilot keeps it, to leave.
  const executionChoice = executionSupported && (autopilotOffered || autopilot);
  const executionKnown = executionSupported && session.execution?.known === true && !!session.execution.mode;
  const permission = modeUnknown ? 'Permissions unknown' : PERMISSION_LABEL[mode];
  // A reading that is no longer current says so: the chip must not read as plain permissions beside it.
  // A mode unread only because this page lost its connection is still the service's: it is shown as it was read.
  const lastMode = session.execution?.mode ?? '';
  const capital = (m: string) => m.charAt(0).toUpperCase() + m.slice(1);
  const stale = executionChoice && !!session.execution && !executionKnown;
  // Interactive goes without saying and Autopilot has its own word; another known mode (Plan) is named.
  const known = executionKnown ? session.execution!.mode! : '';
  const execution = stale
    ? lastMode
      ? `${session.execution!.disconnected ? '' : 'was '}${capital(lastMode)}`
      : 'Execution unknown'
    : known && known !== 'interactive' && known !== 'autopilot'
      ? capital(known)
      : '';
  const risk = modeUnknown
    ? UNKNOWN_RISK
    : mode === 'assisted'
      ? ASSISTED_RISKS[autopilot ? 1 : 0]
      : RISKS[(mode === 'yolo' ? 2 : 0) + (autopilot ? 1 : 0)];
  const context = session.context;
  const contextFraction = !subagent && context && context.limit > 0 ? ringFraction(context) : 0;
  const contextPct = Math.round(contextFraction * 100);
  // The chip's words: the effort and the permission at rest; the ones with a `tone` (Allow all, Autopilot, an unread
  // mode, a nearly full context; quieter, Assisted and what is allowed for this session) also stay on a phone and
  // beside a question, where the rest leave.
  const face: { text: string; tone?: string }[] = [
    ...(noEffort ? [] : [{ text: effortLabel(effort) }]),
    { text: permission, tone: PERMISSION_TONE[modeUnknown ? 'unknown' : mode] },
    // A stale reading says "was Autopilot" in its place.
    ...(autopilot && !execution ? [{ text: 'Autopilot', tone: 'text-attention' }] : []),
    ...(execution ? [{ text: execution, tone: stale ? 'text-warning' : undefined }] : []),
    ...(grants.length ? [{ text: `${grants.length} allowed`, tone: 'text-body' }] : []),
    ...(contextFraction >= CONTEXT_FULL
      ? [
          {
            text: `Context ${contextPct}%`,
            tone: ringTone(contextFraction) === 'danger' ? 'text-error' : 'text-attention',
          },
        ]
      : []),
  ];
  const faceText = face.map((p) => p.text).join(' · ');
  const firstRisk = face.find((p) => p.tone);
  const risky = !!firstRisk;
  /** Why the settings show as values only: a subagent's are its own, a settled Thread's are read-only. */
  const valuesOnly = subagent
    ? `${SPAWNED} Permissions come from the Thread.`
    : settledRow
      ? 'This thread is read-only.'
      : '';

  /** The send button's tip: why it is blocked, or what Enter and Ctrl+Enter do. */
  function describeSendTip(): ReactNode {
    if (blocked) return blocked;
    if (session.state === 'starting' && !session.setup_started_at) return WAIT_START;
    if (empty && secret) return 'Enter the value first.';
    if (empty)
      return answering ? 'Choose an option or type an answer first.' : 'Type a message or attach a file first.';
    if (sendOff && settingsSteerReason) return settingsSteerReason;
    if (session.setup_started_at) return AFTER_SETUP;
    if (secret) return secret.input === 'confirm' ? secretAction(secret) : `${secretAction(secret)} (Enter)`;
    if (twoChoices) {
      if (primary === 'steer' && steerBlocked) return steerBlocked;
      return (
        <>
          {primary === 'steer'
            ? 'Send now: the agent reads it before its next step (Enter)'
            : 'After this turn: sent when the current turn ends (Enter)'}
          <span className="block text-on-primary/70">
            {MODIFIED_KEY}: {CHOICE_LABEL[other].toLowerCase()} · Shift+Enter adds a line
          </span>
        </>
      );
    }
    return (
      <>
        {answering
          ? unopened
            ? 'Send every answer. Enter opens the next question first'
            : 'Answer (Enter)'
          : cmdName === ASIDE_COMMAND
            ? cmdArgs
              ? 'Ask aside (Enter): never sent to the agent'
              : 'Show this Thread’s asides (Enter)'
            : cmdName
              ? `Run /${cmdName} (Enter)`
              : compactOffered
                ? 'Compact the conversation, then send (Enter)'
                : issues
                  ? `${sendLabel} (Enter)`
                  : 'Send (Enter)'}
        <span className="block text-on-primary/70">Shift+Enter adds a line</span>
      </>
    );
  }
  // Send's menu names both ways while there are two: the turn-time pair, or Compact first and its skip.
  const steerItem = (choice: 'steer' | 'queue'): ActionItem => {
    const off = choice === 'steer' ? steerBlocked : '';
    return {
      key: choice,
      label: CHOICE_LABEL[choice],
      hint: off ? undefined : choice === enter ? '↵' : choice === modified ? MODIFIED_KEY : undefined,
      disabled: !!off,
      reason: off,
      takesFocus: true,
      onSelect: () => onSend(choice),
    };
  };
  const sendItems: ActionItem[] | null = cannotSubmit
    ? null
    : twoChoices
      ? [steerItem(primary), steerItem(other)]
      : compactOffered
        ? [
            { key: 'compact', label: 'Compact first', hint: '↵', takesFocus: true, onSelect: () => onSend('send') },
            {
              key: 'plain',
              label: 'Send without compacting',
              detail: 'Sends the whole conversation again',
              takesFocus: true,
              onSelect: onSendWithoutCompacting,
            },
          ]
        : null;
  const SendIcon = twoChoices ? CHOICE_ICON[primary] : CHOICE_ICON.steer;
  const loadingSend = busy === (answering ? 'answer' : twoChoices ? primary : enter);

  const fileControl = !locked && (
    <>
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        accept={answerImages?.mime_types.join(',')}
        onChange={(e) => {
          onAddFiles(Array.from(e.target.files ?? []));
          e.target.value = '';
        }}
      />
      {(!answering || answerImages) && (
        <Tip
          label={
            attachReason || (
              <>
                Attach files
                {gateNote && <span className="block text-on-primary/70">{gateNote}</span>}
                <span className="block text-on-primary/70">{LIMITS_TEXT}. Paste or drop works too.</span>
                {newTask && <span className="block text-on-primary/70">Kept until you leave this new thread.</span>}
              </>
            )
          }
        >
          <Button
            size="icon"
            variant="subtle"
            aria-label={['Attach files', attachReason || gateNote].filter(Boolean).join('. ')}
            aria-disabled={attachReason ? 'true' : undefined}
            className="shrink-0 text-muted pointer-coarse:size-11"
            onClick={() => !attachReason && fileInput.current?.click()}
          >
            <Paperclip />
          </Button>
        </Tip>
      )}
    </>
  );

  const settingsMenu = (trigger: ToolsTrigger) => {
    const toolRow = (tool: Tool): ActionItem => ({
      key: tool,
      label:
        tool === 'context' && contextShown(session) && context && context.limit > 0
          ? `Context ${contextPct}% used`
          : TOOL_LABEL[tool],
      detail:
        tool === 'context' && context && context.limit > 0
          ? `${formatCount(context.used)} of ${formatCount(context.limit)} tokens`
          : undefined,
      takesFocus: true,
      onSelect: () => trigger.open(tool),
    });
    const segment = (value: string, label: string, disabled?: boolean) => (
      <Menu.RadioItem
        key={value}
        value={value}
        disabled={disabled}
        className="w-auto min-w-0 flex-none px-2 aria-checked:bg-fill aria-checked:font-medium aria-checked:text-ink [&_svg]:hidden"
      >
        {label}
      </Menu.RadioItem>
    );
    const unavailable = subagent ? [] : (selectedModel?.unavailable_efforts ?? []);
    const values = (label: string, value: string, tone?: string) => (
      <p className="flex items-baseline gap-3 px-2 py-1 text-ui">
        <span className="w-24 shrink-0 text-caption text-muted">{label}</span>
        <span className={cn('min-w-0 text-body', tone)}>{value}</span>
      </p>
    );
    return (
      <Menu.Root modal={false} onOpenChange={onExecutionOpenChange}>
        <Tip
          label={
            <>
              Effort, permissions and context: {faceText}
              <span className="block text-on-primary/70">{valuesOnly || risk.text}</span>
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
                aria-label={`Settings: ${faceText}`}
                aria-busy={!!busy}
                className="min-w-0 shrink text-muted pointer-coarse:min-w-11"
              />
            }
          >
            <span className="min-w-0 truncate">
              {face.map((p, i) => (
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
              {values('Effort', noEffort ? 'Model default' : effortLabel(effort))}
              {values('Permissions', permission, risk.tone)}
              {executionChoice && values('Execution', autopilot ? 'Autopilot' : execution || 'Interactive')}
              {!subagent && values('Context size', sizeLabel(contextSize))}
              <p className="max-w-72 px-2 py-1 text-caption text-muted">{valuesOnly}</p>
            </>
          ) : (
            <>
              <Menu.Group>
                <Menu.Label>Effort</Menu.Label>
                {noEffort ? (
                  <p className="px-2 py-1 text-caption text-muted">Model default</p>
                ) : (
                  <Menu.RadioGroup
                    value={effort}
                    disabled={settingsLocked}
                    onValueChange={(v) => onSettings({ effort: v as string })}
                    className="flex flex-wrap gap-0.5 px-1"
                  >
                    {segment('', 'Default', settingsLocked)}
                    {(selectedModel?.efforts ?? []).map((e) => segment(e, effortLabel(e), settingsLocked))}
                    {unavailable.map((u) => segment(u.effort, effortLabel(u.effort), true))}
                  </Menu.RadioGroup>
                )}
                {unavailable.map((u) => (
                  <p key={u.effort} className="px-2 py-0.5 text-caption text-muted">
                    {effortLabel(u.effort)}: {u.reason}
                  </p>
                ))}
              </Menu.Group>
              <Menu.Separator />
              <Menu.RadioGroup value={modeUnknown ? '' : mode} onValueChange={(v) => onChooseMode(v as PermissionMode)}>
                <Menu.Label>Permissions</Menu.Label>
                {modeChoices.map((c) => (
                  <Menu.RadioItem
                    key={c.value}
                    value={c.value}
                    description={c.description}
                    disabled={!!busy || c.disabled}
                    className={cn(c.value === 'yolo' && mode === 'yolo' && 'text-attention')}
                    closeOnClick
                  >
                    {c.label}
                  </Menu.RadioItem>
                ))}
              </Menu.RadioGroup>
              {modeUnknown && <p className="max-w-72 px-2 py-1 text-caption text-warning">{UNKNOWN_RISK.text}</p>}
              {grants.length > 0 && (
                <SessionGrantItems
                  sessionId={session.id}
                  folders={[session.workdir, session.real_workdir]}
                  grants={grants}
                />
              )}
              {executionChoice && (
                <>
                  <Menu.Separator />
                  <ExecutionItems
                    execution={session.execution}
                    autopilotOffered={autopilotOffered}
                    reason={executionReason}
                    busy={!!busy}
                    onChange={onChooseExecution}
                    onRetry={commandsError ? onRetryCommands : undefined}
                  />
                </>
              )}
              {/* A model with one size has nothing to choose here. */}
              {!noContext && (
                <>
                  <Menu.Separator />
                  <Menu.Group>
                    <Menu.Label>Context size</Menu.Label>
                    <Menu.RadioGroup
                      value={contextSize}
                      disabled={settingsLocked}
                      onValueChange={(v) => onSettings({ context_size: v as string })}
                      className="flex flex-wrap gap-0.5 px-1"
                    >
                      {!sizes.some((s) => s.id === 'default') && segment('default', 'Default', settingsLocked)}
                      {sizes.map((s) => segment(s.id, `${sizeLabel(s.id)} · ${formatCount(s.tokens)}`, settingsLocked))}
                    </Menu.RadioGroup>
                    {sizes.some((s) => s.id === 'long_context') && (
                      <p className="px-2 py-0.5 text-caption text-muted">Long context may cost more.</p>
                    )}
                  </Menu.Group>
                </>
              )}
            </>
          )}
          {trigger.tools.length > 0 && (
            <>
              <Menu.Separator />
              <Menu.Actions items={trigger.tools.map(toolRow)} />
            </>
          )}
        </Menu.Content>
      </Menu.Root>
    );
  };
  // The settings chip with the Tools panel its rows open; the panel answers the composer's `/context` through `tools`.
  const settingsTools = (chip: typeof settingsMenu | (() => null)) => (
    <ComposerTools
      ref={tools}
      session={session}
      model={catalog.find((m) => m.id === session.model)}
      agentReason={locked ? 'This thread is read-only.' : live || busy ? 'The agent changes between turns.' : undefined}
      subagent={subagent}
      onAgent={onChooseAgent}
      onStyle={subagent ? undefined : onChooseStyle}
      onSkills={subagent ? undefined : onChooseSkills}
      onBudget={newTask && !subagent ? onChooseBudget : undefined}
      styleReason={newTask ? undefined : 'Fixed when the Thread started.'}
    >
      {chip}
    </ComposerTools>
  );

  // A question, a plan or a secret: its buttons sit at the right of the answer's text field (the composer's row).
  if (answering) {
    const question = answering.kind === 'question';
    const enterSends = !unopened && secret?.input !== 'confirm';
    return (
      <div className={cn('ml-auto flex shrink-0 items-center gap-1.5', secret && 'pt-2')}>
        {fileControl}
        {/* The risk stays in sight while the owner answers: the chip comes onto this row when it has a word to say. The
            Tools panel opens without it too ("Change budget"). */}
        {settingsTools(risky ? settingsMenu : () => null)}
        {/* No Stop beside Decline and Answer, where a slip would stop the turn: it waits in this menu. */}
        {stopShown && (
          <Menu.Root modal={false}>
            <Tip label="More actions">
              <Menu.Trigger
                render={
                  <Button
                    size="icon-md"
                    variant="subtle"
                    aria-label="More actions"
                    className="text-muted"
                    disabled={locked}
                  />
                }
              >
                <Ellipsis />
              </Menu.Trigger>
            </Tip>
            <Menu.Content side="top" align="end">
              <Menu.Actions
                items={[
                  {
                    key: 'stop',
                    label: !live && backgroundRunning ? 'Stop thread' : autopilot ? 'Stop autopilot' : 'Stop turn',
                    danger: true,
                    disabled: !!busy || !session.capabilities.cancel,
                    reason: session.capabilities.cancel ? undefined : 'This provider cannot cancel a turn',
                    onSelect: onStop,
                  },
                ]}
              />
            </Menu.Content>
          </Menu.Root>
        )}
        {(busy === 'stop' || stopping) && <output className="text-caption text-muted">Stopping…</output>}
        {question && answering.interaction.elicitation && (
          <Tip label="Dismiss this form without declining it">
            <Button
              size="md"
              variant="ghost"
              aria-label="Cancel"
              loading={busy === 'cancel'}
              disabled={!!busy || locked}
              onClick={() => onDecline('cancel')}
            >
              Cancel
            </Button>
          </Tip>
        )}
        {question && (
          // Neutral and in words: declining is an answer, not an alarm, and an X would read as closing the card.
          <Tip label={secret ? 'Give no value: the command fails' : 'Decline to answer this question'}>
            <Button
              size="md"
              variant="secondary"
              aria-label="Decline"
              loading={busy === 'decline'}
              disabled={!!busy || locked}
              onClick={() => onDecline()}
            >
              Decline
            </Button>
          </Tip>
        )}
        <Tip label={describeSendTip()}>
          <Button
            type="submit"
            size="md"
            variant="primary"
            aria-label={blocked ? `${sendLabel}. ${blocked}` : sendLabel}
            aria-keyshortcuts={enterSends ? 'Enter' : undefined}
            className="px-3"
            loading={loadingSend}
            aria-disabled={sendOff || undefined}
            onClick={(e) => {
              onSendPress();
              if (sendOff) e.preventDefault();
            }}
          >
            {/* The name in words, so Answer never reads as another Send; Enter is its key once no question is unopened. */}
            <span>{sendLabel}</span>
            {!phone && enterSends && (
              <kbd aria-hidden="true" className="font-sans text-caption opacity-70">
                ↵
              </kbd>
            )}
          </Button>
        </Tip>
      </div>
    );
  }

  return (
    // Its own width folds it, a phone's or a conversation's beside a panel: what is left keeps its words whole.
    <div
      className={cn(
        '@container/toolbar flex min-w-0 items-center gap-1',
        settledRow ? 'min-h-11 pr-3 pl-3.5' : 'px-2 pt-1 pb-2',
      )}
    >
      {settledRow && (
        <>
          <span className="mr-1.5 flex shrink-0 items-center gap-1.5 text-ui font-medium text-ink">
            <Archive aria-hidden="true" className="size-3.5 text-muted" />
            {session.stage === 'settled' ? 'Settled' : 'Archived'}
          </span>
          <Button size="sm" variant="secondary" loading={reopenBusy} onClick={onReopen}>
            <ArchiveRestore />
            {session.stage === 'settled' ? 'Reopen' : 'Unarchive'}
          </Button>
          {session.stage === 'archived' && (
            <span className="shrink-0 text-caption text-muted max-sm:sr-only">This thread is read-only.</span>
          )}
        </>
      )}
      {fileControl}
      {catalogPending ? (
        // One bar in the chips' 28px height with the delayed Loading line over it, so the row keeps its height and
        // the composer does not move when the catalogs land.
        <div className="relative flex h-7 max-w-48 grow basis-0 items-center overflow-hidden">
          <div aria-hidden="true" className="h-5 w-full rounded-sm bg-sunken" />
          <Loading label="Loading the model catalog…" className="absolute inset-0 min-h-0 px-2 whitespace-nowrap" />
        </div>
      ) : (
        <>
          {settledRow ? (
            // A value, not a control: a settled Thread's model cannot change.
            <Tip openOnClick label={`Model: ${modelLabel}. This thread is read-only.`}>
              <button
                type="button"
                aria-label={`Model: ${modelLabel}. This thread is read-only.`}
                className="relative flex h-7 min-w-0 cursor-default items-center gap-1.5 rounded-sm px-1 text-ui text-muted after:absolute after:inset-x-0 after:-inset-y-0.5 after:content-[''] pointer-coarse:after:-inset-y-2 [&_svg]:size-4"
              >
                <ModelIcon model={selection.model} fallback={<Cpu aria-hidden="true" className="text-faint" />} />
                <span className="truncate">{modelLabel}</span>
              </button>
            </Tip>
          ) : (
            <Picker
              id="composer-model"
              icon={
                <ModelIcon
                  model={subagent ? (subagent.model ?? '') : selection.model}
                  fallback={<Cpu aria-hidden="true" className="text-faint" />}
                />
              }
              label="Model"
              heading={providerLabel(meta, session.provider)}
              value={subagent ? (subagent.model ?? '') : selection.model}
              display={
                subagent
                  ? subagent.model
                    ? modelName(meta, session.provider, subagent.model)
                    : 'Not reported'
                  : modelLabel
              }
              choices={listedModels.map((m) => {
                const estimate = estimateTurnCost(m, session.context, contextSize);
                const group = appSettings.custom_models?.find((c) => `${c.name}/${c.model_id}` === m.id)?.name;
                const starred = m.id === favorite;
                // A custom provider bills on its own, as in Settings, Models: no AI credit cells or notes.
                const billed = priced && !group;
                return {
                  value: m.id,
                  label: (
                    <span className="flex items-center gap-2">
                      <ModelIcon
                        model={m.id}
                        fallback={<span aria-hidden="true" className="size-4 shrink-0" />}
                        className="size-4 shrink-0"
                      />
                      <span className="flex min-w-0 flex-1 items-center gap-1">
                        <span className="truncate">{m.name}</span>
                        {starred && (
                          <Star aria-hidden="true" className="!size-3 shrink-0 fill-current !text-attention" />
                        )}
                      </span>
                      {billed && <PriceCells model={m} />}
                    </span>
                  ),
                  group,
                  description: [
                    starred ? 'Default for new threads' : '',
                    ...(billed ? costNotes(m, m.id === selection.model ? effort : '', recentRoute) : []),
                    billed && estimate !== null
                      ? `Estimate: ≈ ${formatCredits(estimate)} AI credits per model request, input only`
                      : '',
                  ]
                    .filter(Boolean)
                    .join(' · '),
                };
              })}
              columns={priced ? <PriceHead /> : undefined}
              footer={
                hiddenCount && openModels
                  ? {
                      label: `${hiddenCount} hidden ${hiddenCount === 1 ? 'model' : 'models'} · Manage`,
                      onSelect: openModels,
                    }
                  : undefined
              }
              disabled={settingsLocked}
              className="pointer-coarse:min-w-11"
              reason={subagent ? SPAWNED : undefined}
              hint={routed && !subagent ? `Latest turn ran on ${routed}` : undefined}
              lock={!!subagent}
              onChange={(v) => onSettings({ model: v })}
            />
          )}
          {hiddenModel && (
            <span className="min-w-0 shrink truncate text-caption text-muted @max-xl/toolbar:hidden">
              Hidden in Settings
            </span>
          )}
          {settingsTools(settingsMenu)}
        </>
      )}
      {/* The branch takes the room the row leaves and gives way first. In a narrow row it keeps its glyph and its name
          for screen readers: the row has room for the actions. */}
      <span
        data-composer-foot=""
        className="ml-auto flex min-w-0 shrink-999 items-center not-empty:min-w-11 @max-xl/toolbar:[&_.truncate]:sr-only"
      >
        {project && !newTask && <PlaceFoot session={session} project={project} />}
      </span>
      {/* The actions keep the far right, so Stop rises in beside Send and nothing else moves. */}
      <span className="flex shrink-0 items-center gap-1">
        {/* Saving a setting is words: the Task's state glyph is the one ring. */}
        {busy === 'settings' && <output className="shrink-0 text-caption text-muted">Saving…</output>}
        {/* The /btw mode cue, drawn with the text that names it: Send's icon alone does not say it asks aside. */}
        {cmdName === ASIDE_COMMAND && asideOK && (
          <Chip tone="accent" className="shrink-0">
            Aside · not sent to the agent
          </Chip>
        )}
        {(busy === 'stop' || stopping) && <output className="shrink-0 text-caption text-muted">Stopping…</output>}
        <Appear show={stopShown} className="shrink-0">
          <Tip
            label={
              !session.capabilities.cancel
                ? 'This provider cannot cancel a turn'
                : !live && backgroundRunning
                  ? 'Stop this thread’s background work and the threads it started'
                  : 'Stop the turn and the agent’s attached background shells, and hold the waiting messages'
            }
          >
            <Button
              ref={stopButton}
              size="icon-md"
              variant="danger"
              aria-label={!live && backgroundRunning ? 'Stop thread' : autopilot ? 'Stop autopilot' : 'Stop turn'}
              className="rounded-full"
              loading={busy === 'stop'}
              disabled={!!busy || locked || !session.capabilities.cancel}
              onClick={onStop}
            >
              <Square className="!size-3" fill="currentColor" />
            </Button>
          </Tip>
        </Appear>
        {subagent ? (
          <Tip label="Subagents take no messages">
            <Button
              size="icon-md"
              variant="primary"
              aria-disabled="true"
              aria-label="Send. Subagents take no messages"
              className="shrink-0 rounded-full aria-disabled:opacity-30"
            >
              <CHOICE_ICON.steer aria-hidden="true" strokeWidth={2.25} />
            </Button>
          </Tip>
        ) : (
          !locked && (
            // One Send for what Enter does; a chevron beside it names both ways while there are two.
            <span className="flex shrink-0 items-center">
              <Tip label={describeSendTip()}>
                <Button
                  type="submit"
                  size={issues ? 'md' : 'icon-md'}
                  variant="primary"
                  aria-label={blocked ? `${sendLabel}. ${blocked}` : sendLabel}
                  aria-keyshortcuts="Enter"
                  className={sendItems ? 'rounded-l-full rounded-r-none' : 'rounded-full'}
                  loading={loadingSend}
                  aria-disabled={sendOff || undefined}
                  onClick={(e) => {
                    onSendPress();
                    if (sendOff) e.preventDefault();
                  }}
                >
                  {issues ? sendLabel : <SendIcon aria-hidden="true" strokeWidth={2.25} />}
                </Button>
              </Tip>
              {sendItems && (
                <Menu.Root modal={false}>
                  <Tip label="More send options">
                    <Menu.Trigger
                      render={
                        <Button
                          size="icon-md"
                          variant="primary"
                          aria-label="More send options"
                          className="w-6 rounded-l-none rounded-r-full border-l border-current/25 pointer-coarse:w-11"
                          loading={busy === other}
                        />
                      }
                    >
                      <ChevronDown aria-hidden="true" strokeWidth={2.25} />
                    </Menu.Trigger>
                  </Tip>
                  <Menu.Content side="top" align="end">
                    <Menu.Actions items={sendItems} />
                  </Menu.Content>
                </Menu.Root>
              )}
            </span>
          )
        )}
      </span>
    </div>
  );
}

/**
 * The "Allow for this session" grants, under the permissions they bypass: each with the request that gave it and
 * when. Copilot clears its session grants only all at once, so Revoke on one clears them all, and says so.
 */
function SessionGrantItems({
  sessionId,
  folders,
  grants,
}: Readonly<{ sessionId: string; folders: (string | undefined)[]; grants: SessionGrant[] }>) {
  const api = useApi();
  // A path in the Thread's folder reads relative to it, as on the request's card; anything else, a command line with
  // arguments included, reads as written.
  const request = (line: string) =>
    (/^\/\S*$/.test(line) && folders.map((root) => root && hintPath(line, root)).find(Boolean)) || line;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function clear() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await api.clearSessionGrants(sessionId);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Menu.Group aria-label="Allowed for this session">
      <div className="flex items-center justify-between gap-2 pr-1">
        <Menu.Label>Allowed for this session</Menu.Label>
        <Menu.Item
          closeOnClick={false}
          disabled={busy}
          className="w-auto text-caption text-accent"
          onClick={() => void clear()}
        >
          Clear all
        </Menu.Item>
      </div>
      {grants.map((g) => (
        <Menu.Item
          key={g.id}
          closeOnClick={false}
          disabled={busy}
          aria-label={`Revoke ${g.what}. Copilot clears every session grant at once.`}
          className="items-start"
          onClick={() => void clear()}
        >
          <span className="flex min-w-0 flex-1 flex-col">
            <span>{g.what}</span>
            <span className="truncate text-caption text-muted">
              Since {g.first ? `${request(g.first)}, ` : ''}
              {clockTime(g.time)}
            </span>
          </span>
          <span className="shrink-0 rounded-sm bg-fill px-1.5 text-caption text-body">Revoke</span>
        </Menu.Item>
      ))}
      <p className="max-w-72 px-2 pb-1 text-caption text-muted">
        {grants.length > 1
          ? 'Revoke clears every grant: Copilot cannot drop one alone.'
          : 'Until the Copilot session ends.'}
      </p>
      {error && (
        <p role="alert" className="max-w-72 px-2 pb-1 text-caption text-error">
          {error}
        </p>
      )}
    </Menu.Group>
  );
}
