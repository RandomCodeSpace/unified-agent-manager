import {
  Archive,
  ArchiveRestore,
  ArrowUp,
  ChevronDown,
  Cpu,
  Ellipsis,
  Gauge,
  ListEnd,
  Lock,
  Paperclip,
  Square,
  Star,
  TriangleAlert,
  Undo2,
} from 'lucide-react';
import { memo, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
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
import { estimateTurnCost, formatCount, formatCredits } from '../../lib/cost';
import { hintPath } from '../../lib/fileReferences';
import { foldToFit } from '../../lib/toolbarFold';
import { awaitsUser, sessionGrants, type SessionGrant } from '../../lib/transcript';
import { ASIDE_COMMAND } from '../AskAside';
import { BackgroundTasks } from '../BackgroundTasks';
import { type CommandOutput } from '../CommandOutput';
import { secretAction } from '../ComposerSecret';
import { ComposerTools, type ToolsHandle } from '../ComposerTools';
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
  MODE_TEXT,
  MODIFIED_KEY,
  PERMISSION_LABEL,
  PHONE_PICKER,
  RISKS,
  SPAWNED,
  UNKNOWN_RISK,
  WAIT_START,
  contextReason,
  effortReason,
  sizeLabel,
  type Answering,
  type Choice,
  type NewTask,
} from './shared';

/** The turn-time actions in words on a desktop: what each button says. */
const PAIR_LABEL = { steer: 'Send now', queue: 'Queue' } as const;
const MAC = MODIFIED_KEY.startsWith('⌘');
/** The key a turn-time button shows, and the same key for assistive technology. */
const KEY_TEXT = { enter: '↵', modified: MAC ? '⌘↵' : 'Ctrl ↵' } as const;
const KEY_ARIA = { enter: 'Enter', modified: MAC ? 'Meta+Enter' : 'Control+Enter' } as const;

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
  editing,
  hasText,
  staged,
  cmd,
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
  onCommandOutput,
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
  editing: boolean;
  /** The text box holds more than blanks. */
  hasText: boolean;
  staged: string[];
  cmd: { name: string; args: string } | null;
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
  onCommandOutput?: (output: CommandOutput) => void;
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
  /** The Send menu's one item while Compact first is offered: sends this message at once, without compacting. */
  onSendWithoutCompacting: () => void;
}>) {
  // The control row folds to fit its width (lib/toolbarFold) whenever that or its contents change. Folding writes one
  // attribute on the row, never state, so a resize does not render the composer. The row renders with no folds, so
  // a row with room is never written to, and opening a Task forces no layout here.
  const toolbar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = toolbar.current;
    if (!row) return;
    const fit = () => void foldToFit(row);
    fit();
    void document.fonts?.ready?.then(fit);
    if (typeof ResizeObserver === 'undefined') return;
    const resized = new ResizeObserver(fit);
    resized.observe(row);
    const changed = new MutationObserver(fit);
    changed.observe(row, { childList: true, characterData: true, subtree: true });
    return () => {
      resized.disconnect();
      changed.disconnect();
    };
  }, []);

  const effort = selection.effort;
  const contextSize = selection.context_size;
  const sizes = selectedModel?.context_sizes ?? [];
  const selectedSize = sizes.find((s) => s.id === contextSize);
  const contextLabel = selectedSize?.tokens ? formatCount(selectedSize.tokens) : sizeLabel(contextSize);
  // A level removed from a custom model can still be reset to Default.
  const noEffort = effort ? '' : effortReason(selectedModel);
  const noContext = contextReason(selectedModel, !!session.capabilities.context_size);
  // Neither can change (a model with no efforts and one context size): the picker shows one word and says why, instead of "Default · Default".
  const fixedTuning = !!noEffort && !!noContext;
  const tuningLabel = fixedTuning
    ? 'Default'
    : [noEffort ? '' : effortLabel(effort), noContext ? '' : contextLabel].filter(Boolean).join(' · ');
  const PrimaryIcon = CHOICE_ICON[primary];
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
    if (cmd?.name === ASIDE_COMMAND) return cmd.args ? 'Ask aside' : 'Show asides';
    if (cmd) return `Run /${cmd.name}`;
    if (!live) return 'Send';
    return enter === 'steer' ? 'Steer' : 'Queue';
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
      {MODE_TEXT.yolo}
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
    MODE_TEXT.yolo
  );
  // "Allow for this session" grants bypass Safe and Assisted; in Allow all they allow nothing more, so they are not listed.
  const grants =
    newTask || subagent || mode === 'yolo' ? [] : sessionGrants(session.interactions, session.grants_cleared_at);
  const modeChoices: Choice[] = [
    { value: 'safe', label: 'Safe', description: MODE_TEXT.safe },
    // Opt-in where the provider supports it; a Task already in it keeps showing it. A runtime that refused it shows why, disabled.
    ...(session.capabilities.assisted_permissions || mode === 'assisted' || session.capabilities.assisted_unavailable
      ? [
          {
            value: 'assisted',
            label: 'Assisted',
            description: session.capabilities.assisted_unavailable ?? MODE_TEXT.assisted,
            disabled: !!session.capabilities.assisted_unavailable && mode !== 'assisted',
          },
        ]
      : []),
    { value: 'yolo', label: 'Allow all', description: yoloDescription },
  ];
  // The permission group, shared by the toolbar's permissions and execution menu and the phone's More menu.
  const permissionItems = (
    <Menu.RadioGroup value={modeUnknown ? '' : mode} onValueChange={(v) => onChooseMode(v as PermissionMode)}>
      <Menu.Label>Permissions</Menu.Label>
      {modeChoices.map((c) => (
        <Menu.RadioItem
          key={c.value}
          value={c.value}
          description={c.description}
          disabled={!!busy || c.disabled}
          closeOnClick
        >
          {c.label}
        </Menu.RadioItem>
      ))}
    </Menu.RadioGroup>
  );
  const grantItems = grants.length > 0 && (
    <>
      <Menu.Separator />
      <SessionGrantItems sessionId={session.id} folders={[session.workdir, session.real_workdir]} grants={grants} />
    </>
  );
  // A draft offers the same group; its choice is held for the launch.
  const executionSupported = !!session.capabilities.execution_modes;
  // The execution choice shows only while Autopilot is offered; a Thread still in Autopilot keeps it, to leave.
  const executionChoice = executionSupported && (autopilotOffered || autopilot);
  const executionKnown = executionSupported && session.execution?.known === true && !!session.execution.mode;
  const executionMode = executionKnown ? session.execution!.mode! : '';
  const permission = modeUnknown ? 'Permissions unknown' : PERMISSION_LABEL[mode];
  // A reading that is no longer current says so wherever the mode can be chosen: the glyph still rates the last reported mode, and the label must not read as plain permissions beside it.
  // A mode unread only because this page lost its connection is still the service's: it is shown as it was read.
  const lastMode = session.execution?.mode ?? '';
  const capital = (m: string) => m.charAt(0).toUpperCase() + m.slice(1);
  const execution =
    executionChoice && session.execution && !executionKnown
      ? lastMode
        ? `${session.execution.disconnected ? '' : 'was '}${capital(lastMode)}`
        : 'Execution unknown'
      : capital(executionMode);
  const allowed = grants.length ? `${grants.length} allowed` : '';
  const runLabel = [permission, execution, allowed].filter(Boolean).join(' · ');
  // The toolbar's folds shorten it to the permission, then to the glyph alone.
  const runFace = (
    <span className="max-w-56 truncate in-data-[fold~=permissions]:hidden">
      {permission}
      {execution && <span className="in-data-[fold~=execution]:hidden"> · {execution}</span>}
      {allowed && <span className="in-data-[fold~=execution]:hidden"> · {allowed}</span>}
    </span>
  );
  const risk = modeUnknown
    ? UNKNOWN_RISK
    : mode === 'assisted'
      ? ASSISTED_RISKS[autopilot ? 1 : 0]
      : RISKS[(mode === 'yolo' ? 2 : 0) + (autopilot ? 1 : 0)];
  const runIcon = <risk.Icon aria-hidden="true" className={risk.tone} />;
  // Both menus that choose permissions end with the execution choice, when it is offered.
  const executionItems = executionChoice && (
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
  );
  const riskLine = (
    <p className={cn('flex max-w-72 items-start gap-2 px-2 py-1 text-caption', risk.tone)}>
      <risk.Icon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
      {risk.text}
    </p>
  );
  // The effort and context groups, shared by the toolbar picker and the phone's More menu.
  const tuningItems = (
    <>
      <Menu.Group>
        <Menu.Label>Effort</Menu.Label>
        {noEffort ? (
          <p className="max-w-64 px-2 py-1 text-caption text-muted">{noEffort}</p>
        ) : (
          <Menu.RadioGroup value={effort} onValueChange={(v) => onSettings({ effort: v as string })}>
            <Menu.RadioItem value="">Default</Menu.RadioItem>
            {(selectedModel?.efforts ?? []).map((e) => (
              <Menu.RadioItem key={e} value={e}>
                {effortLabel(e)}
              </Menu.RadioItem>
            ))}
            {(selectedModel?.unavailable_efforts ?? []).map((u) => (
              <Menu.RadioItem key={u.effort} value={u.effort} disabled description={u.reason}>
                {effortLabel(u.effort)}
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
        )}
      </Menu.Group>
      <Menu.Separator />
      <Menu.Group>
        <Menu.Label>Context size</Menu.Label>
        {noContext ? (
          <p className="max-w-64 px-2 py-1 text-caption text-muted">{noContext}</p>
        ) : (
          <Menu.RadioGroup value={contextSize} onValueChange={(v) => onSettings({ context_size: v as string })}>
            {!sizes.some((s) => s.id === 'default') && <Menu.RadioItem value="default">Default</Menu.RadioItem>}
            {sizes.map((s) => (
              <Menu.RadioItem
                key={s.id}
                value={s.id}
                description={s.id === 'long_context' ? 'May cost more' : undefined}
              >
                {sizeLabel(s.id)} · {formatCount(s.tokens)}
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
        )}
      </Menu.Group>
    </>
  );
  const tuningReason = busy ? 'Wait for the current action to finish.' : 'Model default.';
  const objectiveSuffix =
    executionKnown && session.execution?.objective ? ` · ${session.execution.objective.status}` : '';

  /** The send button's tip: why it is blocked, or what Enter and Ctrl+Enter do. */
  function describeSendTip(): ReactNode {
    if (blocked) return blocked;
    if (session.state === 'starting') return WAIT_START;
    if (empty && secret) return 'Enter the value first.';
    if (empty)
      return answering ? 'Choose an option or type an answer first.' : 'Type a message or attach a file first.';
    if (sendOff && settingsSteerReason) return settingsSteerReason;
    if (secret) return secret.input === 'confirm' ? secretAction(secret) : `${secretAction(secret)} (Enter)`;
    if (answering) {
      return (
        <>
          Answer (Enter)
          <span className="block text-on-primary/70">Shift+Enter adds a line</span>
        </>
      );
    }
    return (
      <>
        {cmd?.name === ASIDE_COMMAND
          ? cmd.args
            ? 'Ask aside (Enter): never sent to the agent'
            : 'Show this Thread’s asides (Enter)'
          : cmd
            ? `Run /${cmd.name} (Enter)`
            : compactOffered
              ? 'Compact the conversation, then send (Enter)'
              : 'Send (Enter)'}
        <span className="block text-on-primary/70">Shift+Enter adds a line</span>
      </>
    );
  }
  /** A turn-time action's tip: what it does and its key, or why Send now cannot. */
  function describeChoiceTip(choiceMode: 'queue' | 'steer'): ReactNode {
    if (blocked) return blocked;
    if (choiceMode === 'steer' && steerBlocked) return steerBlocked;
    const shortcut = choiceMode === enter ? 'Enter' : modified === choiceMode ? MODIFIED_KEY : '';
    return (
      <>
        {choiceMode === 'steer'
          ? 'Send now: the agent reads it before its next step'
          : 'Queue: sent when the current turn ends'}
        {shortcut && <span className="block text-on-primary/70">{shortcut} · Shift+Enter adds a line</span>}
      </>
    );
  }
  // The menu's one item: the action Enter does not, dimmed with its reason when a steer is impossible.
  const otherBlocked = other === 'steer' ? steerBlocked : '';
  const otherAction: ActionItem = {
    key: other,
    label: CHOICE_LABEL[other],
    hint: otherBlocked ? undefined : MODIFIED_KEY,
    disabled: !!otherBlocked,
    reason: otherBlocked,
    takesFocus: true,
    onSelect: () => onSend(other),
  };
  /** The key a turn-time action answers to, shown on its button: Enter for the setting's, the modifier for the other. */
  function shortcutFor(choice: 'queue' | 'steer'): 'enter' | 'modified' | '' {
    if (choice === 'steer' && steerBlocked) return '';
    if (choice === enter) return 'enter';
    return choice === modified ? 'modified' : '';
  }
  // While Compact first is offered, Send's menu has the one action Send does not: it sends this message at once, uncompacted.
  const skipCompact: ActionItem = {
    key: 'plain',
    label: 'Send without compacting',
    detail: 'Sends the whole conversation again',
    takesFocus: true,
    onSelect: onSendWithoutCompacting,
  };
  // A phone's one split Send takes the colour of what Enter does: green when it goes now, amber when it waits.
  const pillVariant = primary === 'steer' ? 'positive' : 'warning';
  // A question's Answer reads in words beside Decline on a desktop; a plain Send and a phone keep the round glyph.
  // A secret names its receiver on a phone too.
  const wordedSend = (!phone || !!secret) && answering?.kind === 'question';

  return (
    <div
      ref={toolbar}
      data-fold=""
      className={cn(
        'flex items-center data-[fold~=wrap]:flex-wrap data-[fold~=wrap]:gap-y-1',
        settledRow ? 'min-h-11 gap-1.5 pr-3 pl-3.5 data-[fold~=wrap]:py-1.5' : 'gap-0.5 px-2 pt-1 pb-2',
        twoChoices && 'max-sm:flex-wrap max-sm:gap-y-1',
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
          {session.stage === 'archived' && <span className="text-caption text-muted">This thread is read-only.</span>}
          <span className="flex-1" />
        </>
      )}
      {!locked && (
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
              className="text-muted"
              onClick={() => !attachReason && fileInput.current?.click()}
            >
              <Paperclip />
            </Button>
          </Tip>
        </>
      )}
      {catalogPending ? (
        // One bar in the pickers' 28px height with the delayed Loading line over it, so the row keeps its height and
        // the composer does not move when the catalogs land. It grows from no width to 192px, so it never folds or wraps the row.
        <div className="relative flex h-7 max-w-48 grow basis-0 items-center overflow-hidden">
          <div aria-hidden="true" className="h-5 w-full rounded-sm bg-sunken" />
          <Loading label="Loading the model catalog…" className="absolute inset-0 min-h-0 px-2 whitespace-nowrap" />
        </div>
      ) : (
        <>
          {settledRow ? (
            // Values, not controls: text in `muted`, the whole of it in the tip and the name.
            <Tip
              openOnClick
              label={
                <>
                  Model: {modelLabel}
                  {routed && <span className="block text-on-primary/70">Latest turn ran on {routed}</span>}
                  <span className="block">Effort and context size: {tuningLabel}</span>
                  <span className="block">Permissions and execution: {runLabel}</span>
                  <span className="block text-on-primary/70">This thread is read-only.</span>
                </>
              }
            >
              <button
                type="button"
                aria-label={`Model: ${modelLabel}. Effort and context size: ${tuningLabel}. Permissions and execution: ${runLabel}. This thread is read-only.`}
                className="relative flex h-7 min-w-0 cursor-default items-center rounded-sm text-caption text-muted after:absolute after:inset-x-0 after:-inset-y-0.5 after:content-[''] pointer-coarse:after:-inset-y-2"
              >
                <span data-squeeze="" className="truncate">
                  {modelLabel} · {tuningLabel} · {runLabel}
                </span>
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
              // On a phone it wraps the row by its 44px target, not its label, and grows back to the label where there is room.
              className="pointer-coarse:min-w-11 max-sm:min-w-11 max-sm:max-w-max max-sm:grow max-sm:basis-11"
              reason={subagent ? SPAWNED : undefined}
              hint={routed && !subagent ? `Latest turn ran on ${routed}` : undefined}
              lock={!!subagent}
              onChange={(v) => onSettings({ model: v })}
            />
          )}
          {hiddenModel && (
            <span className="min-w-0 truncate text-caption text-muted max-sm:hidden">Hidden in Settings</span>
          )}
          <ComposerTools
            ref={tools}
            session={session}
            model={catalog.find((m) => m.id === session.model)}
            agentReason={
              locked ? 'This thread is read-only.' : live || busy ? 'The agent changes between turns.' : undefined
            }
            subagent={subagent}
            onAgent={onChooseAgent}
            onStyle={subagent ? undefined : onChooseStyle}
            onSkills={subagent ? undefined : onChooseSkills}
            onBudget={newTask && !subagent ? onChooseBudget : undefined}
            styleReason={newTask ? undefined : 'Fixed when the Thread started.'}
          />
          {!settledRow && (
            <span
              aria-hidden="true"
              className={cn('mx-1 h-4 w-px bg-hairline-strong max-sm:hidden', !locked && 'in-data-[fold~=more]:hidden')}
            />
          )}
          {!settledRow &&
            (subagent ? (
              <Tip
                label={
                  <>
                    {`Effort: ${effortLabel(subagent.effort)}`}
                    <span className="block text-on-primary/70">{SPAWNED}</span>
                  </>
                }
              >
                <Button
                  id="composer-effort-context"
                  size="sm"
                  variant="subtle"
                  aria-disabled="true"
                  aria-label={`Effort: ${effortLabel(subagent.effort)}. Locked. ${SPAWNED}`}
                  className="text-body aria-disabled:cursor-default aria-disabled:opacity-100 max-sm:hidden"
                >
                  <Gauge aria-hidden="true" className="text-faint" />
                  <span className="in-data-[fold~=tuning]:hidden">{effortLabel(subagent.effort)}</span>
                  <Lock aria-hidden="true" className="!size-3 text-faint" />
                </Button>
              </Tip>
            ) : settingsLocked || fixedTuning ? (
              <Tip
                label={
                  <>
                    {`Effort and context size: ${tuningLabel}`}
                    <span className="block text-on-primary/70">{tuningReason}</span>
                  </>
                }
              >
                <Button
                  id="composer-effort-context"
                  size="sm"
                  variant="subtle"
                  aria-disabled="true"
                  aria-label={`Effort and context size: ${tuningLabel}. ${tuningReason}`}
                  className="text-muted max-sm:hidden in-data-[fold~=more]:hidden"
                >
                  <Gauge aria-hidden="true" className="text-faint" />
                  <span className="in-data-[fold~=tuning]:hidden">{tuningLabel}</span>
                  <ChevronDown aria-hidden="true" className="!size-3 text-faint" />
                </Button>
              </Tip>
            ) : (
              <Menu.Root modal={false}>
                <Tip label={`Effort and context size: ${tuningLabel}`}>
                  <Menu.Trigger
                    render={
                      <Button
                        id="composer-effort-context"
                        size="sm"
                        variant="subtle"
                        aria-label={`Effort and context size: ${tuningLabel}`}
                        className="max-sm:hidden in-data-[fold~=more]:hidden"
                      />
                    }
                  >
                    <Gauge aria-hidden="true" className="text-faint" />
                    <span className="in-data-[fold~=tuning]:hidden">{tuningLabel}</span>
                    <ChevronDown aria-hidden="true" className="!size-3 text-faint" />
                  </Menu.Trigger>
                </Tip>
                <Menu.Content side="top" align="start" className={PHONE_PICKER}>
                  {tuningItems}
                </Menu.Content>
              </Menu.Root>
            ))}
          <span
            aria-hidden="true"
            className={cn('mx-1 h-4 w-px bg-hairline-strong max-sm:hidden', !locked && 'in-data-[fold~=more]:hidden')}
          />
          {/* Permissions and execution: one menu, since both say how freely the agent acts; its glyph follows both. */}
          {subagent ? (
            <Tip
              label={
                <>
                  {`Permissions and execution: ${runLabel}`}
                  <span className="block text-on-primary/70">
                    Inherited from the Thread. Change it in the Thread&rsquo;s composer.
                  </span>
                </>
              }
            >
              <Button
                id="composer-mode"
                size="sm"
                variant="subtle"
                aria-disabled="true"
                aria-label={`Permissions and execution: ${runLabel}, inherited from the Thread. Locked.`}
                className="text-body aria-disabled:cursor-default aria-disabled:opacity-100 max-sm:hidden"
              >
                {runIcon}
                {runFace}
                <span className="font-normal text-muted max-md:hidden in-data-[fold~=permissions]:hidden">
                  inherited from the Thread
                </span>
                <Lock aria-hidden="true" className="!size-3 text-faint" />
              </Button>
            </Tip>
          ) : (
            !settledRow && (
              <Menu.Root modal={false} onOpenChange={onExecutionOpenChange}>
                <Tip
                  label={
                    <>
                      {`Permissions and execution: ${runLabel}${objectiveSuffix}`}
                      <span className="block text-on-primary/70">{risk.text}</span>
                    </>
                  }
                >
                  <Menu.Trigger
                    render={
                      <Button
                        id="composer-mode"
                        size="sm"
                        variant="subtle"
                        aria-label={`Permissions and execution: ${runLabel}`}
                        aria-busy={!!busy}
                        className={cn('max-sm:hidden in-data-[fold~=more]:hidden', risk.tone)}
                      />
                    }
                  >
                    {runIcon}
                    {runFace}
                    <ChevronDown aria-hidden="true" className="!size-3 text-faint" />
                  </Menu.Trigger>
                </Tip>
                <Menu.Content side="top" align="start" className={cn('max-w-80', PHONE_PICKER)}>
                  {riskLine}
                  <Menu.Separator />
                  {permissionItems}
                  {grantItems}
                  {executionItems}
                </Menu.Content>
              </Menu.Root>
            )
          )}
          {!newTask && !subagent && (
            <BackgroundTasks
              key={session.id}
              sessionId={session.id}
              snapshot={session.background_tasks}
              locked={locked}
              onOutput={onCommandOutput}
            />
          )}
          {!locked && (
            <Menu.Root modal={false} onOpenChange={onExecutionOpenChange}>
              <Tip label="Effort, context, permissions and execution">
                <Menu.Trigger
                  render={
                    <Button
                      id="composer-more"
                      size="icon"
                      variant="subtle"
                      aria-label="More settings: effort, context, permissions and execution"
                      className="text-muted sm:hidden sm:in-data-[fold~=more]:inline-flex"
                    />
                  }
                >
                  <Ellipsis />
                </Menu.Trigger>
              </Tip>
              <Menu.Content side="top" align="start" className={cn('max-w-80', PHONE_PICKER)}>
                {settingsLocked ? (
                  <p className="max-w-64 px-2 py-1 text-caption text-muted">Effort and context cannot change now.</p>
                ) : (
                  tuningItems
                )}
                <Menu.Separator />
                {riskLine}
                {permissionItems}
                {grantItems}
                {executionItems}
              </Menu.Content>
            </Menu.Root>
          )}
        </>
      )}
      {/* The actions: the send button keeps the far right, so Stop and Decline rise in beside it and nothing else moves. */}
      {/* The branch rides with them; once the row has wrapped, it takes the last row of its own and the actions keep the
          right of the first, so Send never leaves a gap above it (owner, 2026-11-18, on a phone). */}
      <span className="ml-auto flex shrink-0 items-center gap-0.5 in-data-[fold~=wrap]:contents">
        {project && !newTask && (
          <span
            data-composer-foot=""
            className="flex min-w-0 items-center gap-1 empty:hidden *:data-place:max-w-48 in-data-[fold~=wrap]:order-last in-data-[fold~=wrap]:basis-full"
          >
            <PlaceFoot session={session} project={project} />
          </span>
        )}
        <span className="flex shrink-0 items-center gap-0.5 in-data-[fold~=wrap]:ml-auto">
          {/* Saving a setting is words: the Task's state glyph is the one ring. */}
          {busy === 'settings' && <output className="mr-1 text-caption text-muted">Saving…</output>}
          {/* The /btw mode cue, drawn with the text that names it: Send's icon alone does not say it asks aside. */}
          {cmd?.name === ASIDE_COMMAND && asideOK && (
            <Chip tone="accent" className="mr-1">
              Aside · not sent to the agent
            </Chip>
          )}
          {(busy === 'stop' || stopping) && <output className="mr-1 text-caption text-muted">Stopping…</output>}
          {/* A phone answering a question keeps Stop away from Decline and Answer: a slip there would stop the turn. */}
          <Appear show={stopShown && !(phone && answering?.kind === 'question')}>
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
          <Appear show={answering?.kind === 'question' && !!answering.interaction.elicitation}>
            <Tip label="Dismiss this form without declining it">
              <Button
                size="icon-md"
                variant="secondary"
                aria-label="Cancel"
                className="ml-1 rounded-full"
                loading={busy === 'cancel'}
                disabled={!!busy || locked}
                onClick={() => onDecline('cancel')}
              >
                <Undo2 aria-hidden="true" strokeWidth={2.25} />
              </Button>
            </Tip>
          </Appear>
          <Appear show={answering?.kind === 'question'}>
            {/* Neutral and in words, on a phone too: declining is an answer, not an alarm, and an X would read as closing the card. */}
            <Tip label={secret ? 'Give no value: the command fails' : 'Decline to answer this question'}>
              <Button
                size="md"
                variant={phone ? 'secondary' : 'ghost'}
                aria-label="Decline"
                className="ml-1"
                loading={busy === 'decline'}
                disabled={!!busy || locked}
                onClick={() => onDecline()}
              >
                Decline
              </Button>
            </Tip>
          </Appear>
          {/* While a turn runs, Queue and Send now side by side in words, each with its key; a phone keeps
              one Send named and drawn for Enter's action, and a menu beside it holding the other. */}
          {twoChoices && !phone ? (
            <span className="ml-1 flex items-center gap-1">
              {(['queue', 'steer'] as const).map((choice) => {
                const Icon = choice === 'steer' ? ArrowUp : ListEnd;
                const off = cannotSubmit || (choice === 'steer' && !!steerBlocked);
                const reason = blocked || (choice === 'steer' ? steerBlocked : '');
                const key = shortcutFor(choice);
                return (
                  <Tip key={choice} label={describeChoiceTip(choice)}>
                    <Button
                      size="md"
                      variant={choice === 'steer' ? 'positive' : 'warning'}
                      aria-label={reason ? `${PAIR_LABEL[choice]}. ${reason}` : PAIR_LABEL[choice]}
                      aria-keyshortcuts={key ? KEY_ARIA[key] : undefined}
                      className="px-3 in-data-[fold~=model]:px-2.5"
                      loading={busy === choice}
                      aria-disabled={off || undefined}
                      onClick={() => !off && onSend(choice)}
                    >
                      <Icon aria-hidden="true" strokeWidth={2.25} />
                      <span className="in-data-[fold~=model]:hidden">{PAIR_LABEL[choice]}</span>
                      {key && (
                        <kbd
                          aria-hidden="true"
                          className="font-sans text-caption opacity-70 in-data-[fold~=model]:hidden"
                        >
                          {KEY_TEXT[key]}
                        </kbd>
                      )}
                    </Button>
                  </Tip>
                );
              })}
            </span>
          ) : twoChoices ? (
            <span className="ml-1 flex items-center max-sm:ml-0.5">
              <Tip label={describeChoiceTip(primary)}>
                <Button
                  size="icon-md"
                  variant={pillVariant}
                  aria-label={blocked ? `${CHOICE_LABEL[primary]}. ${blocked}` : CHOICE_LABEL[primary]}
                  className="rounded-l-full rounded-r-none"
                  loading={busy === primary}
                  aria-disabled={cannotSubmit || undefined}
                  onClick={() => onSend(primary)}
                >
                  <PrimaryIcon aria-hidden="true" strokeWidth={2.25} />
                </Button>
              </Tip>
              <Menu.Root modal={false}>
                <Tip label="More send options">
                  <Menu.Trigger
                    render={
                      <Button
                        size="icon-md"
                        variant={pillVariant}
                        aria-label="More send options"
                        className="rounded-l-none rounded-r-full border-l border-current/25"
                        loading={busy === other}
                        disabled={cannotSubmit}
                      />
                    }
                  >
                    <ChevronDown aria-hidden="true" strokeWidth={2.25} />
                  </Menu.Trigger>
                </Tip>
                <Menu.Content side="top" align="end">
                  <Menu.Actions items={[otherAction]} />
                </Menu.Content>
              </Menu.Root>
            </span>
          ) : subagent ? (
            <Tip label="Subagents take no messages">
              <Button
                size="icon-md"
                variant="positive"
                aria-disabled="true"
                aria-label="Send. Subagents take no messages"
                className="ml-1 rounded-full aria-disabled:opacity-30"
              >
                <ArrowUp aria-hidden="true" strokeWidth={2.25} />
              </Button>
            </Tip>
          ) : compactOffered ? (
            // Compact first is offered: Send compacts, then sends, as Enter does; the quiet arrow beside it can send without.
            <span className="ml-1 flex items-center gap-[3px] max-sm:ml-0.5">
              <Tip label={describeSendTip()}>
                <Button
                  type="submit"
                  size={phone ? 'icon-md' : 'md'}
                  variant="positive"
                  aria-label={blocked ? `Compact and send. ${blocked}` : 'Compact and send'}
                  className={cn(!phone && 'pr-2.5 pl-3 in-data-[fold~=model]:px-2.5')}
                  loading={busy === 'send'}
                  aria-disabled={sendOff || undefined}
                  onClick={(e) => {
                    onSendPress();
                    if (sendOff) e.preventDefault();
                  }}
                >
                  {!phone && <span className="in-data-[fold~=model]:hidden">Compact &amp; send</span>}
                  <ArrowUp aria-hidden="true" strokeWidth={2.25} />
                </Button>
              </Tip>
              <Menu.Root modal={false}>
                <Tip label="More send options">
                  <Menu.Trigger
                    render={
                      <Button size="icon-md" variant="secondary" aria-label="More send options" disabled={sendOff} />
                    }
                  >
                    <ChevronDown aria-hidden="true" strokeWidth={2.25} />
                  </Menu.Trigger>
                </Tip>
                <Menu.Content side="top" align="end">
                  <Menu.Actions items={[skipCompact]} />
                </Menu.Content>
              </Menu.Root>
            </span>
          ) : (
            !locked && (
              <Tip label={describeSendTip()}>
                <Button
                  type="submit"
                  size={wordedSend ? 'md' : 'icon-md'}
                  variant="positive"
                  aria-label={blocked ? `${sendLabel}. ${blocked}` : sendLabel}
                  className={cn('ml-1', wordedSend ? 'px-3' : 'rounded-full')}
                  loading={busy === (answering ? 'answer' : enter)}
                  aria-disabled={sendOff || undefined}
                  onClick={(e) => {
                    onSendPress();
                    if (sendOff) e.preventDefault();
                  }}
                >
                  {wordedSend ? (
                    <>
                      {/* The name in words, so Answer never reads as another Send; Enter is its key. */}
                      <span>{sendLabel}</span>
                      {!phone && secret?.input !== 'confirm' && (
                        <kbd aria-hidden="true" className="font-sans text-caption opacity-70">
                          ↵
                        </kbd>
                      )}
                    </>
                  ) : (
                    <ArrowUp aria-hidden="true" strokeWidth={2.25} />
                  )}
                </Button>
              </Tip>
            )
          )}
        </span>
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
