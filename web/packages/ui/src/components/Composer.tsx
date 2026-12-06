import { Radio } from '@base-ui/react/radio';
import { RadioGroup } from '@base-ui/react/radio-group';
import { useApi } from '../ApiContext';
import {
  Archive,
  ArchiveRestore,
  ArrowUp,
  Check,
  ChevronDown,
  Cpu,
  Ellipsis,
  Gauge,
  ListEnd,
  Lock,
  Paperclip,
  Pencil,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  ShieldHalf,
  ShieldOff,
  Square,
  Undo2,
  X,
} from 'lucide-react';
import {
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import {
  ACCOUNT_NOT_LINKED,
  LIVE,
  SIGNED_OUT,
  describeError,
  errorCode,
  isStatus,
  modelCatalog,
  modelName,
  newRequestId,
  providerLabel,
  readOnly,
  taskName,
  type Command,
  type CommandResult,
  type FileEntry,
  type Interaction,
  type Item,
  type Model,
  type PermissionMode,
  type Project,
  type PromptMode,
  type PromptSettings,
  type Question,
  type RewindMode,
  type RewindPreview,
  type QueuedPrompt,
  type SessionDetail,
  type SessionSummary,
  type Subagent,
  type Submission,
  type TaskSettings,
  type ThreadPlace,
} from '../api';
import { answerFromComposer, answerPlaceholder, canAnswer, initialChoice } from '../lib/answer';
import { useArrivalGuard } from '../lib/arrivalGuard';
import { LIMITS, acceptFor, checkUpload, fileKind, kindOf, mediaNote, type Kind } from '../lib/attachments';
import { cn } from '../lib/cn';

/** Why the send button and the execution mode wait while the Thread starts. */
const WAIT_START = 'Wait for this thread to start.';
/** On a phone the composer's pickers span the viewport (less the 8px collision gutters): a menu wider than the room beside its trigger would otherwise be shoved sideways and hang off it. */
const PHONE_PICKER = 'max-sm:w-[calc(100vw-16px)] max-sm:max-w-none';
import { formatCount, estimateTurnCost, formatCredits, modelCostLine } from '../lib/cost';
import { visibleModels } from '../lib/models';
import { foldToFit } from '../lib/toolbarFold';
import { peerText } from '../lib/transcript';
import { BackgroundTasks } from './BackgroundTasks';
import { SUGGESTION_ID, SuggestionGhost, useSuggestion } from './Assist';
import { isPanelOutput, panelOutput, type CommandOutput } from './CommandOutput';
import { ASIDE_COMMAND, TaskAsideReader, useAsides, withAside } from './AskAside';
import { ComposerTools, type ToolsHandle } from './ComposerTools';
import { PlaceFoot } from './PlacePicker';
import {
  applyPick,
  argumentTrigger,
  autopilotAction,
  commandPending,
  commandReason,
  effortLabel,
  enterActions,
  enterInPicker,
  entersRiskiest,
  filterCommands,
  parseCommand,
  pruneFiles,
  removeToken,
  triggerAt,
} from '../lib/composer';
import { changeSettings, draftKey, newTaskKey, parseDraft, serializeDraft, type Draft } from '../lib/drafts';
import { historyEntries, historyKey, lastPrompt, type Browsing } from '../lib/history';
import { failureWords } from '../lib/failure';
import { sameOutsideTranscript, SUMMARY_KEYS } from '../state';
import { DropOverlay, FileRefChip, QueuedExtras, UploadChip, type Pending } from './Attachments';
import { Loading, Markdown, Note, useApp, useMedia } from './common';
import { ExecutionItems } from './ExecutionStatus';
import { FileIcon } from './FileIcon';
import { ModelIcon } from './ModelIcon';
import { InlinePicker, type PickerItem } from './InlinePicker';
import { ComposerPlan, ComposerQuestion } from './Interactions';
import { EditStrip, type Editing } from './EditResend';
import { UNCERTAIN_REWIND, rewindOutcome, rewound } from './Rewind';
import { Appear } from './ui/appear';
import { Button, rowClass } from './ui/button';
import { Chip } from './ui/chip';
import { AlertDialog, PHONE, useConfirm } from './ui/dialog';
import { Collapse, usePresence } from './ui/collapse';
import { Menu, type ActionItem } from './ui/menu';
import { PanelHead, PanelSection } from './ui/panel';
import { TaskList, useTaskActions } from './taskActions';
import { BottomSheet } from './ui/reader';
import { Textarea } from './ui/textarea';
import { Tip } from './ui/tooltip';

/** How freely the agent acts, from permissions and execution together (DESIGN.md Permissions and execution): safest to riskiest. */
const RISKS = [
  { Icon: ShieldCheck, tone: 'text-success', text: 'Safest: asks before risky actions and waits for each message.' },
  {
    Icon: ShieldHalf,
    tone: 'text-warning',
    text: 'Keeps working between turns by itself, but still asks before risky actions.',
  },
  { Icon: ShieldOff, tone: 'text-attention', text: 'Unsafe: allows permission requests without asking.' },
  {
    Icon: ShieldAlert,
    tone: 'text-error',
    text: 'Highly risky: allows every permission request and keeps working without you.',
  },
] as const;
/** Assisted sits between Safe and Yolo: a reviewer model decides, so it is never shown as safest. */
const ASSISTED_RISKS = [
  {
    Icon: ShieldHalf,
    tone: 'text-warning',
    text: 'A reviewer model allows the permission requests it approves; the rest ask you. Waits for each message.',
  },
  {
    Icon: ShieldHalf,
    tone: 'text-warning',
    text: 'Keeps working between turns by itself; a reviewer model allows the permission requests it approves.',
  },
] as const;
const PERMISSION_LABEL: Record<PermissionMode, string> = { safe: 'Safe', assisted: 'Assisted', yolo: 'Allow all' };
/** A failed change left the mode unread: it is never shown as the old one. */
const UNKNOWN_RISK = {
  Icon: ShieldAlert,
  tone: 'text-warning',
  text: 'The permission mode could not be confirmed. Nothing is allowed automatically until you choose a mode again.',
} as const;

export const MODE_TEXT = {
  safe: 'Asks first.',
  yolo: 'Allows requests without asking; questions still ask.',
  assisted:
    'gpt-6-luna reviews each permission request: the ones it approves are allowed, the rest ask you. Each review is a model call.',
} as const;

export function sizeLabel(id: string): string {
  if (id === 'long_context') return 'Long context';
  if (id === 'default') return 'Default';
  return id;
}

/** Why effort or context size cannot be chosen for this model and provider; empty when they can. */
export function effortReason(model?: Model): string {
  return (model?.efforts?.length ?? 0) === 0 ? 'Model default.' : '';
}
export function contextReason(model: Model | undefined, supported: boolean): string {
  if (!supported) return 'Context size selection is unavailable for this provider.';
  return model?.context_sizes?.some((s) => s.id !== 'default') ? '' : 'Model default.';
}

/** Whether the owner queued it, so they can reword it: not another Thread's message, nor a turn uam queued itself (the service's `isPeerRequest`, which refuses those). */
const ownQueued = (q: QueuedPrompt): boolean => !q.from && !/^uam-(peer|reply|wake)-/.test(q.request_id);

/** A queued prompt's name: its text, or for one without text what it carries. */
const queuedLabel = (q: QueuedPrompt): string =>
  q.text || [...(q.attachments ?? []).map((a) => a.name), ...(q.files ?? [])].join(', ');

const MAX_FILE_REFS = 20;
const LIST_ID = 'composer-picker';
const LIMITS_TEXT = 'Images up to 3 MiB, PDF up to 10 MiB, text up to 256 KiB · 5 per message';
/** Typing pauses this long before the draft is written. */
const DRAFT_DELAY = 250;
/** A touch screen: focusing the composer would raise the keyboard over the conversation (as App's select). */
const COARSE = '(pointer: coarse)';
/** What the turn-time actions are called, on the Send button and in its menu. */
const CHOICE_LABEL = { steer: 'Send now', queue: 'After this turn' } as const;
/** The Send button's glyph while a turn runs: up and away now, or onto the end of the waiting list (its strip's glyph). */
const CHOICE_ICON = { steer: ArrowUp, queue: ListEnd } as const;
/** The key that does the action Enter does not while a turn runs. */
const MODIFIED_KEY = navigator.platform.startsWith('Mac') ? '⌘+Enter' : 'Ctrl+Enter';

// Storage may be unavailable (private mode, quota): the composer works without a draft then.
function readDraft(key: string): Draft | null {
  try {
    return parseDraft(localStorage.getItem(key));
  } catch {
    return null;
  }
}
function writeDraft(key: string, draft: Draft) {
  const raw = serializeDraft(draft);
  try {
    if (raw) localStorage.setItem(key, raw);
    else localStorage.removeItem(key);
  } catch {
    /* The draft lives in state until the next write. */
  }
}

const sentence = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/** A stored upload back as a done chip (a draft's, or a past prompt's); an image shows its stored copy. */
const storedUpload = (
  api: ReturnType<typeof useApi>,
  sessionId: string,
  a: { id: string; name: string; size: number; kind: Kind },
): Pending => ({
  key: a.id,
  name: a.name,
  size: a.size,
  kind: a.kind,
  progress: 1,
  status: 'done',
  id: a.id,
  ...(a.kind === 'image' ? { preview: api.attachmentUrl(sessionId, a.id) } : {}),
});

interface Choice {
  value: string;
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  /** Choices with a group are listed after the others under its label, e.g. a custom model's provider. */
  group?: string;
}

/** The picker gives up width only once the lower-priority controls have folded away (on a phone they always have). */
const SHRINK = 'max-sm:min-w-0 max-sm:shrink in-data-[fold~=more]:min-w-0 in-data-[fold~=more]:shrink';

/**
 * One compact toolbar picker: the current value on a small ghost trigger, a radio menu to
 * change it (a bottom sheet on a phone, as the toolbar's other readers). When the value cannot be changed the trigger stays visible, disabled, and
 * says why on hover and focus, so the rule is visible instead of a missing control.
 * The value truncates no shorter than SQUEEZE_MIN and leaves at the `model` fold (lib/toolbarFold);
 * the glyph, the accessible name, the tooltip and the menu still carry it.
 */
function Picker({
  id,
  icon,
  label,
  heading,
  value,
  display,
  choices,
  disabled,
  reason,
  hint,
  lock,
  className,
  onChange,
}: Readonly<{
  id: string;
  icon: ReactNode;
  label: string;
  /** The menu's heading over the choices without a group (the provider's name); `label` when absent. */
  heading?: string;
  value: string;
  display: string;
  choices: Choice[];
  disabled: boolean;
  reason?: string;
  /** A second tooltip line (the model the latest turn was routed to). */
  hint?: string;
  /** Fixed for good (a subagent's): a lock in the chevron's place. */
  lock?: boolean;
  className?: string;
  onChange: (value: string) => void;
}>) {
  const face = (
    <>
      {icon}
      <span data-squeeze="" className="max-w-36 truncate max-sm:max-w-24 in-data-[fold~=model]:hidden">
        {display}
      </span>
      {lock ? (
        <Lock aria-hidden="true" className="!size-3 text-faint" />
      ) : (
        <ChevronDown aria-hidden="true" className="!size-3 text-faint" />
      )}
    </>
  );
  const item = (c: Choice) => (
    // A choice closes the menu, as it closes the phone's sheet.
    <Menu.RadioItem key={c.value} value={c.value} description={c.description} closeOnClick>
      {c.label}
    </Menu.RadioItem>
  );
  const line = (text?: string) => text && <span className="block text-on-primary/70">{text}</span>;
  // The value leads, since the trigger can be a bare glyph.
  const tip = (why?: string) => (
    <>
      {`${label}: ${display}`}
      {line(why)}
      {line(hint)}
    </>
  );
  const groups = [...new Set(choices.flatMap((c) => (c.group ? [c.group] : [])))];
  const phone = useMedia(PHONE);
  // The phone's sheet: mounted from its opening until its exit has run.
  const [sheet, setSheet] = useState<boolean | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const radios = useRef<HTMLDivElement>(null);
  // A choice locks the picker while it saves: the same trigger stays, so the menu or sheet runs its exit and focus returns to it.
  const why = disabled ? (reason ?? `${label} cannot change now`) : undefined;
  const name = disabled ? `${label}: ${display}. ${reason ?? ''}${hint ? ` ${hint}.` : ''}` : `${label}: ${display}`;
  // A lock reads as a value, not a control turned off.
  const tone = lock
    ? 'text-body aria-disabled:cursor-default aria-disabled:opacity-100'
    : disabled
      ? 'text-muted'
      : 'text-body';
  if (phone || sheet !== null) {
    const radio = (c: Choice) => (
      <Radio.Root
        key={c.value}
        value={c.value}
        disabled={c.disabled}
        className={cn(
          rowClass,
          'group/choice min-h-11 cursor-default items-start py-1.5 focus-visible:bg-fill-hover focus-visible:-outline-offset-2 data-disabled:pointer-events-none',
        )}
      >
        <Check
          aria-hidden="true"
          strokeWidth={2.5}
          className="invisible mt-0.5 size-3.5 shrink-0 text-accent group-data-checked/choice:visible"
        />
        <span className="flex min-w-0 flex-col">
          <span className="text-ui text-ink">{c.label}</span>
          {c.description && <span className="text-caption text-muted">{c.description}</span>}
        </span>
      </Radio.Root>
    );
    return (
      <>
        <Tip label={tip(why)}>
          <Button
            ref={trigger}
            id={id}
            size="sm"
            variant="subtle"
            aria-disabled={disabled || undefined}
            aria-label={name}
            aria-haspopup="dialog"
            aria-expanded={!!sheet}
            className={cn(SHRINK, tone, className)}
            onClick={() => !disabled && setSheet(true)}
          >
            {face}
          </Button>
        </Tip>
        {sheet !== null && (
          <BottomSheet
            open={sheet}
            onClose={() => setSheet(false)}
            onClosed={() => setSheet(null)}
            label={label}
            initialFocus={() => radios.current?.querySelector<HTMLElement>('[aria-checked="true"]') ?? true}
            finalFocus={trigger}
          >
            <PanelHead className="pt-2 pr-2 pl-4">
              <div className="flex min-h-7 min-w-0 items-center gap-2 [&_svg]:size-4 [&_svg]:shrink-0">
                {icon}
                <h2 className="min-w-0 flex-1 truncate text-title text-ink">{label}</h2>
                <Button size="icon-sm" aria-label="Close" className="text-muted" onClick={() => setSheet(false)}>
                  <X />
                </Button>
              </div>
            </PanelHead>
            <RadioGroup
              ref={radios}
              aria-label={label}
              value={value}
              onValueChange={(v) => {
                setSheet(false);
                onChange(v as string);
              }}
              className="flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain px-4 pt-1 pb-4"
            >
              <PanelSection label={heading ?? label}>
                <div className="-mx-2 flex flex-col">{choices.filter((c) => !c.group).map(radio)}</div>
              </PanelSection>
              {groups.map((group) => (
                <PanelSection key={group} label={group}>
                  <div className="-mx-2 flex flex-col">{choices.filter((c) => c.group === group).map(radio)}</div>
                </PanelSection>
              ))}
            </RadioGroup>
          </BottomSheet>
        )}
      </>
    );
  }
  return (
    // Not `disabled` on the trigger: a native disabled button drops focus and its reason's tooltip.
    <Menu.Root
      modal={false}
      onOpenChange={(open, details) => {
        if (open && disabled) details.cancel();
      }}
    >
      <Tip label={tip(why)}>
        <Menu.Trigger
          render={
            <Button
              id={id}
              size="sm"
              variant="subtle"
              aria-disabled={disabled || undefined}
              aria-label={name}
              className={cn(SHRINK, tone, className)}
            />
          }
        >
          {face}
        </Menu.Trigger>
      </Tip>
      <Menu.Content side="top" align="start" sideOffset={6} className={cn('min-w-52', PHONE_PICKER)}>
        <Menu.RadioGroup value={value} onValueChange={(v) => onChange(v as string)}>
          <Menu.Label>{heading ?? label}</Menu.Label>
          {choices.filter((c) => !c.group).map(item)}
          {groups.map((group) => [
            <Menu.Separator key={`separator-${group}`} />,
            <Menu.Group key={group}>
              <Menu.Label>{group}</Menu.Label>
              {choices.filter((c) => c.group === group).map(item)}
            </Menu.Group>,
          ])}
        </Menu.RadioGroup>
      </Menu.Content>
    </Menu.Root>
  );
}

/** The row's accessible name: the command, its aliases, and why it cannot run or what it does. */
function commandLabel(c: Command, live: boolean): string {
  const aliases = c.aliases?.length ? `, aliases ${c.aliases.map((name) => '/' + name).join(', ')}` : '';
  return `/${c.name}${aliases}. ${commandReason(c, live) || c.description}`;
}

function CommandRow({ c }: Readonly<{ c: Command }>) {
  return (
    <>
      <span className="shrink-0 text-caption font-medium text-ink">/{c.name}</span>
      {c.aliases?.length ? (
        <span className="truncate text-caption text-muted" title={c.aliases.map((name) => `/${name}`).join(', ')}>
          {c.aliases.map((name) => `/${name}`).join(', ')}
        </span>
      ) : null}
      {c.input_hint && (
        <span className="min-w-0 truncate text-caption text-muted" title={c.input_hint}>
          {c.input_hint}
        </span>
      )}
      {c.description && (
        <span className="min-w-0 flex-1 truncate text-caption text-muted" title={c.description}>
          {c.description}
        </span>
      )}
    </>
  );
}

function FileRow({ f }: Readonly<{ f: FileEntry }>) {
  const cut = f.path.lastIndexOf('/');
  const dir = cut >= 0 ? f.path.slice(0, cut + 1) : '';
  const base = f.path.slice(cut + 1);
  return (
    <>
      <FileIcon path={f.path} folder={f.type === 'directory'} />
      <span className="flex min-w-0 text-caption">
        {dir && (
          <span className="min-w-0 truncate text-muted" title={f.path}>
            {dir}
          </span>
        )}
        <span className="shrink-0 text-ink">
          {base}
          {f.type === 'directory' && '/'}
        </span>
      </span>
    </>
  );
}

const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');

/** A new Task's first message with the settings chosen for it; attachments are the files themselves, uploaded once the Task exists. */
export interface FirstMessage {
  settings: TaskSettings & { agent?: string; output_style?: string; skills?: string[] };
  text: string;
  files: string[];
  uploads: { file: File; kind: Kind }[];
  /** Where the Thread runs, when not on the Project folder's current branch. */
  place?: ThreadPlace;
}

/** A composer for a Task that does not exist yet: `send` creates it and delivers the message, and throws while nothing was created. */
export interface NewTask {
  projectId: string;
  /** The branch the `@` picker lists files from: a new worktree's base, whose files the Thread will hold. */
  filesBase?: string;
  send: (first: FirstMessage) => Promise<void>;
}

/** A new Task has no provider conversation yet, so no commands or skills; its execution mode shows once it exists. */
const NO_COMMANDS: Command[] = [];

/**
 * A pending question or native plan review answered from the composer's isolated buffer.
 */
export type Answering = (
  | { kind: 'question'; question: Question }
  | { kind: 'plan'; plan: import('../api').PlanReview }
) & {
  interaction: Interaction;
  onAnswered: (i: Interaction) => void;
};

/** No option chosen: one array, so nothing derived from it changes between renders. */
const NO_CHOICES: string[] = [];
/** Why files cannot be added while a question waits: an answer is an option or typed text, nothing else. */
const ANSWER_FIRST = 'Answer the question first.';
/** Why other files are left out of an answer whose question takes images. */
const IMAGES_ONLY = 'An answer takes images only.';

interface ComposerProps {
  session: SessionDetail;
  onRename: () => void;
  onSessionUpdate: (s: SessionSummary) => void;
  /** Set for a new Task: its settings are `session`'s, changed locally through `onSessionUpdate`. */
  newTask?: NewTask;
  /** Set while a question is answered from here. */
  answering?: Answering | null;
  /** Shows a command's longer output in the Task's side panel; without it, the output stays under the composer. */
  onCommandOutput?: (output: CommandOutput) => void;
  /** Set while a past owner prompt is edited here, to rewind to before it and send the edit. */
  editing?: Editing | null;
  /** A subagent fills the Conversation pane: the composer stays, read-only, showing its settings; `onThread` goes back to write. */
  subagent?: Subagent;
  onThread?: () => void;
  /** Text to add to the draft, e.g. an interrupted card's Run again; a new object adds it again. Never sent by itself. */
  seed?: { text: string } | null;
  /** The Thread's Project: with it, the branch sits on the control row, left of the actions. */
  project?: Project;
}

/**
 * The same rows as far as the composer reads them: the owner's prompts (Up-arrow history, Resend, an aside's turn) and
 * which row comes last (a suggested reply). Text streamed into any other row is not a change here.
 */
function sameRows(a: Item[] | undefined, b: Item[] | undefined): boolean {
  if (a === b) return true;
  if (a?.length !== b?.length) return false;
  return a!.every((x, i) => x === b![i] || (x.kind !== 'user' && x.id === b![i].id && x.kind === b![i].kind));
}

/** The composer reads everything on the Task but its transcript, so a streamed delta does not re-render it. */
function sameComposerProps(a: ComposerProps, b: ComposerProps): boolean {
  if (
    a.onRename !== b.onRename ||
    a.onSessionUpdate !== b.onSessionUpdate ||
    a.newTask !== b.newTask ||
    a.answering !== b.answering ||
    a.onCommandOutput !== b.onCommandOutput ||
    a.editing !== b.editing ||
    a.subagent !== b.subagent ||
    a.onThread !== b.onThread ||
    a.seed !== b.seed ||
    a.project !== b.project
  )
    return false;
  if (a.session === b.session) return true;
  // The composer never reads the index.
  return (
    sameOutsideTranscript(a.session, b.session) &&
    sameRows(a.session.items, b.session.items) &&
    sameRows(a.session.recent_items, b.session.recent_items)
  );
}

export const Composer = memo(ComposerView, sameComposerProps);

/**
 * With an AI-credit budget, the provider's estimate of a prompt's credits on the current model when it is more than
 * the budget has left; '' otherwise, while it is read, or when the provider has none. It never blocks a send.
 */
function useBudgetWarning(session: SessionDetail): string {
  const api = useApi();
  const b = session.budget;
  // left is the service's figure (budget.go); a peer that predates it gets no warning.
  const open = !!session.id && !!b?.credits && b.left !== undefined && !b.reached && !b.wrapping_up;
  const key = `${session.id}\u0000${session.model ?? ''}`;
  const [predicted, setPredicted] = useState<{ key: string; credits: number } | null>(null);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    api.budgetPrediction(session.id, controller.signal).then(
      (r) => {
        if (!controller.signal.aborted && r.credits) setPredicted({ key, credits: r.credits });
      },
      () => {},
    );
    return () => controller.abort();
  }, [api, session.id, key, open]);
  if (!open || predicted?.key !== key) return '';
  const left = b?.left ?? 0;
  return predicted.credits > left
    ? `Estimate: a whole prompt on this model often uses about ${formatCredits(predicted.credits)} AI credits; the budget has ${formatCredits(left)} left.`
    : '';
}

/** The service's refusal of a send at the Thread's budget (budget.go errBudgetReached). */
const BUDGET_REACHED = 'budget_reached';

/** Why a subagent's model and effort cannot change. */
const SPAWNED = 'Set when the Thread spawned it; a subagent cannot change it.';

function ComposerView({
  session,
  onRename,
  onSessionUpdate,
  newTask,
  answering = null,
  onCommandOutput,
  editing: editProp = null,
  subagent,
  onThread,
  seed = null,
  project,
}: Readonly<ComposerProps>) {
  const api = useApi();
  const answerFirst = answering?.kind === 'plan' ? 'Review the plan first.' : ANSWER_FIRST;
  // A question whose provider takes images lets its answer carry them; any other answer carries no files.
  const answerImages = answering?.kind === 'question' ? answering.question.images : undefined;
  const { meta, metaError, settings: appSettings, dispatch, refreshMeta, openUsage, openAccount } = useApp();
  const budgetWarning = useBudgetWarning(session);
  // A send the service refused at the budget before this client saw it reached; it holds until the budget changes.
  const budgetKey = `${session.id}\u0000${JSON.stringify(session.budget ?? null)}`;
  const [budgetRefused, setBudgetRefused] = useState('');
  const atBudget = !newTask && !subagent && (!!session.budget?.reached || budgetRefused === budgetKey);
  // The catalogs are still on their way: the pickers' slot holds a skeleton, since their values would be a guess.
  const catalogPending = !meta && !metaError;
  // The draft this Task left behind (text, `@` files, finished uploads); read once, on mount.
  const storageKey = newTask ? newTaskKey(newTask.projectId) : draftKey(session.id);
  const [draft] = useState(() => readDraft(storageKey));
  const [promptSettings, setPromptSettings] = useState<PromptSettings | null>(() => draft?.settings ?? null);
  const [text, setText] = useState(draft?.text ?? '');
  const [caret, setCaret] = useState(draft?.text.length ?? 0);
  /** Prompt history browsing (Up/Down/Escape); null until Up recalls an entry. */
  const [browsing, setBrowsing] = useState<Browsing | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** A warning, not a failure: the question was answered elsewhere or withdrawn after the note went. */
  const [notice, setNotice] = useState<string | null>(null);
  const [steerUnavailable, setSteerUnavailable] = useState('');
  const [outcome, setOutcome] = useState<Submission | null>(null);
  const resultStorageKey = `uam:command-result-dismissed:${session.id}`;
  const [dismissedResultIds, setDismissedResultIds] = useState<string[]>(() => {
    try {
      const saved: unknown = JSON.parse(sessionStorage.getItem(resultStorageKey) ?? '[]');
      return Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string').slice(-64) : [];
    } catch {
      return [];
    }
  });
  const [commandAction, setCommandAction] = useState<Extract<CommandResult, { kind: 'action' }>['action'] | null>(null);
  /** Says where a command's output went: the panel does not take focus, so nothing else would. */
  const [announced, setAnnounced] = useState('');
  const pending = useRef<{ key: string; id: string } | null>(null);
  const refocus = useRef(false);
  const live = LIVE.includes(session.state);
  // A stop the service took holds "Stopping…" until the turn ends: the provider may take seconds to wind down.
  const [stopping, setStopping] = useState(false);
  if (stopping && !live) setStopping(false);
  // A subagent takes no messages: everything the Thread's composer changes is locked while one is shown.
  const locked = readOnly(session) || !!subagent;
  // A settled or archived Thread's composer is one row (DESIGN.md Composer): no text field, no pickers.
  const settledRow = readOnly(session) && !subagent;
  const last =
    outcome && (!session.last_submission || outcome.time >= session.last_submission.time)
      ? outcome
      : session.last_submission;
  // A longer output goes to the side panel when it arrives; the strip keeps confirmations and choices.
  const stripResult =
    last?.status === 'accepted' && !dismissedResultIds.includes(last.request_id) ? last.command_result : null;
  const commandResult = onCommandOutput && isPanelOutput(stripResult) ? null : stripResult;
  const dismissResult = (id = last?.request_id ?? null) => {
    if (!id) return;
    const ids = [...dismissedResultIds.filter((previous) => previous !== id), id].slice(-64);
    setDismissedResultIds(ids);
    try {
      sessionStorage.setItem(resultStorageKey, JSON.stringify(ids));
    } catch {
      /* Dismissal still works when browser storage is unavailable. */
    }
  };
  const selection: PromptSettings = promptSettings ?? {
    model: session.model,
    effort: session.effort ?? '',
    context_size: session.context_size || 'default',
  };
  const selectionChanged =
    selection.model !== session.model ||
    selection.effort !== (session.effort ?? '') ||
    selection.context_size !== (session.context_size || 'default');
  const catalog = modelCatalog(meta, session.provider);
  const models = visibleModels(catalog, appSettings.hidden_models?.[session.provider]);
  const hiddenModel = appSettings.hidden_models?.[session.provider]?.includes(selection.model);
  const selectedModel = catalog.find((m) => m.id === selection.model);
  const modelLabel = modelName(meta, session.provider, selection.model);
  const routed =
    session.last_model && session.last_model !== session.model
      ? modelName(meta, session.provider, session.last_model)
      : null;
  const queue = session.queue ?? [];
  // Cancelling a queued prompt or clearing the queue loses its text, so each is confirmed first (DESIGN.md Confirmations).
  const riskConfirm = useConfirm<{ run: () => void }>();
  const discard = useConfirm<
    { kind: 'one'; id: string; text: string; label: string } | { kind: 'all'; count: number }
  >();
  function confirmDiscard() {
    const d = discard.target;
    if (!d) return;
    discard.close();
    void action('queue', () =>
      d.kind === 'one' ? api.cancelQueued(session.id, d.id) : api.queueAction(session.id, 'clear'),
    );
  }
  // The queue strip opens and closes through the shared height collapse: it stays mounted through its
  // exit, showing the last queue, and a strip present when the composer mounts (a Task switch) does not grow in.
  const queueStrip = usePresence(queue.length > 0);
  const [shownQueue, setShownQueue] = useState(queue);
  if (queue.length > 0 && queue !== shownQueue) setShownQueue(queue);
  const [queueAtMount] = useState(queue.length > 0);
  // One waiting message's text, edited in its row; it ends when the message leaves the queue.
  const [queueEdit, setQueueEdit] = useState<{ id: string; text: string } | null>(null);
  if (queueEdit && !queue.some((q) => q.request_id === queueEdit.id)) setQueueEdit(null);
  const effort = selection.effort;
  const contextSize = selection.context_size;
  const sizes = selectedModel?.context_sizes ?? [];
  const selectedSize = sizes.find((s) => s.id === contextSize);
  const contextLabel = selectedSize?.tokens ? formatCount(selectedSize.tokens) : sizeLabel(contextSize);
  const noEffort = effortReason(selectedModel);
  const noContext = contextReason(selectedModel, !!session.capabilities.context_size);
  // Neither can change (a model with no efforts and one context size): the picker shows one word and says why, instead of "Default · Default".
  const fixedTuning = !!noEffort && !!noContext;
  const tuningLabel = fixedTuning
    ? 'Default'
    : [noEffort ? '' : effortLabel(effort), noContext ? '' : contextLabel].filter(Boolean).join(' · ');
  const settingsLocked = !!busy || locked;
  const autopilot = session.execution?.mode === 'autopilot' || session.execution?.objective?.status === 'active';
  // Autopilot is offered only while its setting is on (docs/guide/approvals-and-safety.md, Execution mode); an instance too old to have the setting always offers it.
  const autopilotOffered = !!appSettings.autopilot;
  const mode = session.mode ?? 'safe';
  const modeUnknown = !newTask && !!session.mode_unknown;

  /* ---------- `/` and `@` pickers ---------- */

  const textarea = useRef<HTMLTextAreaElement>(null);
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
  const popup = useRef<HTMLDivElement>(null);
  const pendingCaret = useRef<number | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [highlight, setHighlight] = useState(0);
  const [files, setFiles] = useState<string[]>(draft?.files ?? []);
  const [commandVersion, setCommandVersion] = useState(0);
  const [executionOpen, setExecutionOpen] = useState(false);
  const pendingExecution = useRef<{ mode: 'interactive' | 'autopilot'; id: string } | null>(null);
  const commandKey = `${session.id}:${session.open}:${live}:${session.mode}:${session.execution?.mode}:${commandVersion}`;
  const [commandList, setCommandList] = useState<{
    key: string;
    commands: Command[] | null;
    error: string | null;
  } | null>(null);
  let commands: Command[] | null = null;
  if (newTask) commands = NO_COMMANDS;
  else if (commandList?.key === commandKey) commands = commandList.commands;
  // `/btw` asks aside (AskAside): first in the list wherever the old Ask aside button showed, and
  // offered even when the Task's own list failed to load, since it does not depend on it.
  const asideOK = !!session.capabilities.aside && !locked && !newTask;
  if (asideOK && (commands || commandList?.key === commandKey))
    commands = withAside(commands ?? NO_COMMANDS, !!session.open);
  const asides = useAsides(session, live);
  const [asideCard, setAsideCard] = useState<{ open: boolean; phone: boolean; task: string } | null>(null);
  if (asideCard && asideCard.task !== session.id) setAsideCard(null);
  const [formEl, setFormEl] = useState<HTMLFormElement | null>(null);
  const tools = useRef<ToolsHandle>(null);
  const commandsError = commandList?.key === commandKey ? commandList.error : null;
  const [fileList, setFileList] = useState<{ q: string; files: FileEntry[]; reason: string } | null>(null);
  const fileSeq = useRef(0);

  const argument = useMemo(
    () => (triggerAt(text, caret) ? null : argumentTrigger(text, caret, commands ?? [])),
    [text, caret, commands],
  );
  const rawTrigger = useMemo(() => triggerAt(text, caret) ?? argument?.trigger ?? null, [text, caret, argument]);
  const triggerKey = rawTrigger ? `${rawTrigger.kind}${rawTrigger.start}` : null;
  // An answer is plain text, never a command or a file: while answering no picker opens and `/`, `$` and `@` are text.
  const trigger = rawTrigger && dismissed !== triggerKey && !locked && !busy && !answering ? rawTrigger : null;
  const shapedCommand = !answering && /^[/$]\S/.test(text.trim());
  const pendingCommand = !answering && commandPending(text, commands, commandsError);
  const wantCommands = !locked && (executionOpen || trigger?.kind === '/' || trigger?.kind === '$' || pendingCommand);
  const autopilotCommand = commands?.find(
    (c) => c.kind === 'command' && (c.name === 'autopilot' || c.aliases?.includes('autopilot')),
  );
  /** Why the execution mode cannot change now; empty when it can. */
  function describeExecutionReason(): string {
    if (locked) return 'This thread is read-only.';
    if (session.state === 'starting') return WAIT_START;
    if (commandsError) return commandsError;
    if (!commands) return 'Loading execution controls…';
    if (!autopilotCommand) return 'Autopilot is unavailable for this provider.';
    return commandReason(autopilotCommand, LIVE.includes(session.state));
  }
  const executionReason = describeExecutionReason();

  // Fetching can reopen an exact closed conversation, but never submits a prompt.
  // Catalogue failures hold slash-shaped input instead of falling through to a prompt.
  useEffect(() => {
    if (newTask || !wantCommands || commands || commandsError) return;
    let current = true;
    api
      .commands(session.id)
      .then((list) => current && setCommandList({ key: commandKey, commands: list, error: null }))
      .catch((e) => current && setCommandList({ key: commandKey, commands: null, error: sentence(describeError(e)) }));
    return () => {
      current = false;
    };
  }, [newTask, wantCommands, commands, commandsError, commandKey, session.id, api]);

  // Open the same controls used by the toolbar after submission unlocks them.
  useEffect(() => {
    if (busy || !commandAction) return;
    const action = commandAction;
    const timer = window.setTimeout(() => {
      setCommandAction(null);
      if (action === 'rename') {
        onRename();
        return;
      }
      if (action === 'usage') {
        openUsage?.();
        return;
      }
      if (action === 'context') {
        if (!tools.current?.open('context')) setError('The context control is unavailable now.');
        return;
      }
      const target = document.getElementById({ model: 'composer-model', permissions: 'composer-mode' }[action]);
      if (!target || target.getAttribute('aria-disabled') === 'true' || target.hasAttribute('disabled')) {
        setError(`The ${action} control is unavailable now.`);
        return;
      }
      target.click();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [busy, commandAction, onRename, openUsage]);

  // Files: debounced search; a stale answer never overwrites a newer one.
  const fileQuery = trigger?.kind === '@' ? trigger.query : null;
  const projectId = newTask?.projectId;
  const filesBase = newTask?.filesBase;
  useEffect(() => {
    if (fileQuery === null) return;
    const seq = ++fileSeq.current;
    const timer = window.setTimeout(
      () => {
        (projectId ? api.projectFiles(projectId, fileQuery, 50, filesBase) : api.files(session.id, fileQuery))
          .then((r) => seq === fileSeq.current && setFileList({ q: fileQuery, files: r.files, reason: r.reason }))
          .catch((e) => seq === fileSeq.current && setFileList({ q: fileQuery, files: [], reason: describeError(e) }));
      },
      fileQuery === '' ? 0 : 120,
    );
    return () => window.clearTimeout(timer);
  }, [fileQuery, session.id, projectId, filesBase, api]);

  const items = useMemo<PickerItem[]>(() => {
    if (!trigger) return [];
    if (argument) {
      return (argument.command.input_choices ?? [])
        .filter((c) => c.name.toLowerCase().includes(trigger.query.toLowerCase()))
        .map((c) => ({
          key: c.name,
          label: `${c.name}. ${c.description}`,
          render: (
            <>
              <span className="text-caption">{c.name}</span>
              <span className="min-w-0 text-caption text-muted">{c.description}</span>
            </>
          ),
        }));
    }
    if (trigger.kind === '/' || trigger.kind === '$') {
      const matched = filterCommands(
        (commands ?? []).filter(
          (c) => (trigger.kind !== '$' || c.kind === 'skill') && (autopilotOffered || c.name !== 'autopilot'),
        ),
        trigger.query,
      );
      return [...matched.filter((c) => c.kind !== 'skill'), ...matched.filter((c) => c.kind === 'skill')].map((c) => ({
        key: c.name,
        group: c.kind === 'skill' ? 'Skills' : 'Commands',
        label: commandLabel(c, live),
        disabled: !!commandReason(c, live),
        render: <CommandRow c={c} />,
      }));
    }
    return (fileList?.files ?? []).map((f) => ({
      key: f.path,
      label: `${f.type === 'directory' ? 'Directory' : 'File'} ${f.path}`,
      render: <FileRow f={f} />,
    }));
  }, [trigger, argument, commands, fileList, live, autopilotOffered]);
  const hi = Math.min(highlight, Math.max(0, items.length - 1));
  const filesLoading = fileQuery !== null && fileList?.q !== fileQuery;
  const commandsLoading = !!wantCommands && !commands && !commandsError;

  // The textarea is disabled while a prompt is in flight, which drops focus; a send gives it back.
  useEffect(() => {
    if (busy || !refocus.current) return;
    refocus.current = false;
    textarea.current?.focus();
  }, [busy]);

  // Applies a caret position chosen by a pick once the new text is in the DOM.
  useLayoutEffect(() => {
    const c = pendingCaret.current;
    if (c === null) return;
    pendingCaret.current = null;
    textarea.current?.setSelectionRange(c, c);
  }, [text]);

  function updateText(next: string, nextCaret: number) {
    setText(next);
    setCaret(nextCaret);
    setHighlight(0);
    setFiles((f) => pruneFiles(next, f));
    if (!triggerAt(next, nextCaret)) setDismissed(null);
    // Typing an answer replaces the staged option(s): the answer is one or the other.
    if (answering && (answering.kind === 'plan' || answering.question.custom) && staged.length && next.trim())
      setChosen({ id: answering.interaction.id, choices: NO_CHOICES });
  }

  function pick(item: PickerItem) {
    if (!trigger) return;
    if (item.disabled) {
      setError(
        commandReason(
          commands?.find((c) => c.name === item.key),
          live,
        ),
      );
      return;
    }
    if (trigger.kind === '@' && !files.includes(item.key) && files.length >= MAX_FILE_REFS) {
      setError(`A message references at most ${MAX_FILE_REFS} files.`);
      return;
    }
    const next = applyPick(text, trigger, argument ? item.key : `${trigger.kind}${item.key}`);
    if (trigger.kind === '@') setFiles((f) => (f.includes(item.key) ? f : [...f, item.key]));
    pendingCaret.current = next.caret;
    setText(next.text);
    setCaret(next.caret);
    setHighlight(0);
    textarea.current?.focus();
  }

  // Go to file's Mention: `@path` at the end of the message, as an `@` pick would put it.
  function removeFile(path: string) {
    const next = removeToken(text, path);
    setFiles((f) => f.filter((x) => x !== path));
    updateText(next, Math.min(caret, next.length));
  }

  /* ---------- Attachments ---------- */

  const fileInput = useRef<HTMLInputElement>(null);
  // Finished uploads come back from the draft as done chips; an image shows its stored copy.
  const [uploads, setUploads] = useState<Pending[]>(() =>
    (draft?.attachments ?? []).map((a) => storedUpload(api, session.id, a)),
  );
  const [dragging, setDragging] = useState(0);
  const media = selectedModel?.media;
  const gateNote = mediaNote(media, modelLabel);
  const activeKinds = uploads.filter((u) => u.status !== 'error').map((u) => u.kind);
  const patch = (key: string, p: Partial<Pending>) =>
    setUploads((u) => u.map((x) => (x.key === key ? { ...x, ...p } : x)));
  // Uploads still in flight; leaving the Task (this composer unmounts) cancels them.
  const inflight = useRef(new Set<() => void>());
  // A new Task's attachments wait here, by chip key, until its first Send uploads them; leaving it drops them.
  const held = useRef(new Map<string, File>());
  useEffect(() => {
    const running = inflight.current;
    return () => {
      for (const abort of running) abort();
    };
  }, []);

  /** `text` is the paste a chip of a long paste holds, for Keep as text. */
  function addFiles(list: File[], text?: string) {
    if (locked || !list.length) return;
    // An answer carries no files unless its question takes images: a drop or paste is refused with the Attach button's reason.
    if (answering && !answerImages) {
      setNotice(answerFirst);
      return;
    }
    const picked = answerImages ? list.filter((f) => answerImages.mime_types.includes(f.type)) : list;
    if (picked.length < list.length) setNotice(IMAGES_ONLY);
    const kinds: Kind[] = [...activeKinds];
    const next: Pending[] = [];
    for (const file of picked) {
      const key = newRequestId();
      const sniffed = fileKind(file);
      const kind: Kind = sniffed === 'image' || sniffed === 'pdf' ? sniffed : 'text';
      const reason = checkUpload(file, media, kinds, modelLabel);
      if (reason) {
        next.push({ key, name: file.name, size: file.size, kind, progress: 0, status: 'error', error: reason });
        continue;
      }
      kinds.push(kind);
      if (kind === 'image') {
        const reader = new FileReader();
        // Only while the chip is still an image: the upload may have come back as text first.
        reader.onload = () => {
          const preview = reader.result;
          if (typeof preview === 'string')
            setUploads((u) => u.map((x) => (x.key === key && x.kind === 'image' ? { ...x, preview } : x)));
        };
        reader.readAsDataURL(file);
      }
      if (newTask) {
        held.current.set(key, file);
        next.push({ key, name: file.name, size: file.size, kind, progress: 1, status: 'done' });
        continue;
      }
      const up = api.upload(session.id, file, (p) => patch(key, { progress: p }), selection.model);
      next.push({ key, name: file.name, size: file.size, kind, progress: 0, status: 'uploading', abort: up.abort });
      inflight.current.add(up.abort);
      up.done
        .finally(() => inflight.current.delete(up.abort))
        .then((a) => {
          // The service sniffs the bytes: what it stored is the kind, whatever the name said (a text file named .png is text).
          // An image the name did not reveal has no thumbnail of its own yet; it shows the stored copy.
          const stored = kindOf(a.mime);
          setUploads((u) =>
            u.map((x) =>
              x.key === key
                ? {
                    ...x,
                    status: 'done',
                    id: a.id,
                    progress: 1,
                    name: a.name,
                    size: a.size ?? file.size,
                    kind: stored,
                    preview: stored === 'image' ? (x.preview ?? api.attachmentUrl(session.id, a.id)) : undefined,
                    abort: undefined,
                  }
                : x,
            ),
          );
        })
        .catch((e) => {
          if (isStatus(e, 0) && e.message === 'Upload cancelled') return;
          patch(key, { status: 'error', error: sentence(describeError(e)), abort: undefined });
        });
    }
    setUploads((u) => [...u, ...(text === undefined ? next : next.map((n) => ({ ...n, text })))]);
  }

  function removeUpload(key: string) {
    uploads.find((u) => u.key === key)?.abort?.();
    held.current.delete(key);
    setUploads((u) => u.filter((x) => x.key !== key));
  }

  /** Keep as text: the paste goes into the message at the caret, as the paste itself would have. */
  function keepAsText(u: Pending) {
    const pasted = u.text ?? '';
    removeUpload(u.key);
    pendingCaret.current = caret + pasted.length;
    updateText(text.slice(0, caret) + pasted + text.slice(caret), caret + pasted.length);
    textarea.current?.focus();
  }

  const uploadsFull = activeKinds.length >= LIMITS.count;
  const fullReason = uploadsFull ? `A message carries at most ${LIMITS.count} attachments.` : '';
  const attachReason = answering && !answerImages ? answerFirst : fullReason;
  const uploading = uploads.some((u) => u.status === 'uploading');
  const refused = uploads.some((u) => u.status === 'error');
  const attachmentIds = uploads.flatMap((u) => (u.status === 'done' && u.id ? [u.id] : []));
  const extras = {
    ...(files.length ? { files } : {}),
    ...(attachmentIds.length ? { attachments: attachmentIds } : {}),
  };

  /* ---------- Answer mode ---------- */

  // A question is answered from its own buffer: the Task's draft (text, `@` files, uploads) is parked
  // when the question arrives and comes back when it resolves, however it resolves. The parked draft
  // is what the storage keeps meanwhile. An answer left unsent stays only where the draft was empty.
  const answeringId = answering?.interaction.id ?? null;
  // The options chosen on the question, its own: another question starts with its recommended option
  // staged, else its first (a "choose any" question with none). Once per question, so a pick the owner changes or clears stays that way: the
  // tab's storage keeps it per Task (one question at a time), so leaving the Task or reloading restores it.
  const choicesKey = `uam:question-choices:${session.id}`;
  const [chosen, setChosen] = useState<{ id: string; choices: string[] }>(() => {
    try {
      const saved: unknown = JSON.parse(sessionStorage.getItem(choicesKey) ?? 'null');
      if (
        saved &&
        typeof saved === 'object' &&
        'id' in saved &&
        'choices' in saved &&
        typeof saved.id === 'string' &&
        Array.isArray(saved.choices)
      ) {
        return { id: saved.id, choices: saved.choices.filter((c): c is string => typeof c === 'string') };
      }
    } catch {
      /* Nothing kept: the question stages as it arrives. */
    }
    return { id: '', choices: NO_CHOICES };
  });
  useEffect(() => {
    if (!chosen.id) return;
    try {
      sessionStorage.setItem(choicesKey, JSON.stringify(chosen));
    } catch {
      /* The pick holds until the composer leaves. */
    }
  }, [chosen, choicesKey]);
  // Resolved here, the question's pick goes with it.
  const askedId = useRef(answeringId);
  useEffect(() => {
    if (askedId.current && !answeringId) {
      try {
        sessionStorage.removeItem(choicesKey);
      } catch {
        /* Overwritten by the next question. */
      }
    }
    askedId.current = answeringId;
  }, [answeringId, choicesKey]);
  if (answering && chosen.id !== answering.interaction.id) {
    const first =
      answering.kind === 'plan'
        ? answering.plan.actions?.includes(answering.plan.recommended!)
          ? answering.plan.recommended
          : undefined
        : initialChoice(answering.question);
    setChosen({ id: answering.interaction.id, choices: first ? [first] : NO_CHOICES });
  }
  const staged = answeringId && chosen.id === answeringId ? chosen.choices : NO_CHOICES;
  const [parked, setParked] = useState<{ id: string; text: string; files: string[]; uploads: Pending[] } | null>(null);
  // Editing a past prompt parks the draft the same way; the edit's buffer starts as that prompt.
  const editing = answering || newTask || !editProp || editProp.sessionId !== session.id ? null : editProp;
  const bufferOwner = answeringId ?? (editing ? `edit:${editing.userItemId}` : null);
  if (bufferOwner && parked?.id !== bufferOwner) {
    setParked(parked ? { ...parked, id: bufferOwner } : { id: bufferOwner, text, files, uploads });
    const t = answeringId ? '' : (editing?.text ?? '');
    setText(t);
    setCaret(t.length);
    setFiles([]);
    setUploads(
      answeringId || !editing
        ? []
        : editing.attachments.flatMap((a) =>
            a.id
              ? [storedUpload(api, session.id, { id: a.id, name: a.name, size: a.size ?? 0, kind: kindOf(a.mime) })]
              : [],
          ),
    );
    setBrowsing(null);
    setDismissed(null);
  } else if (!bufferOwner && parked) {
    setParked(null);
    // Leaving an edit always discards its buffer: the parked draft comes back as it was.
    if (
      parked.id.startsWith('edit:') ||
      parked.text ||
      parked.files.length ||
      parked.uploads.length ||
      !(text.trim() || files.length || uploads.length)
    ) {
      setText(parked.text);
      setCaret(parked.text.length);
      setFiles(parked.files);
      setUploads(parked.uploads);
    }
  }
  // The edit strip's preview: read-only, again whenever it went stale.
  const [editPreview, setEditPreview] = useState<{ key: string; preview: RewindPreview | null; error: string }>({
    key: '',
    preview: null,
    error: '',
  });
  const [editNote, setEditNote] = useState<{ tone: 'warn' | 'error' | 'muted'; text: string } | null>(null);
  const [editReads, setEditReads] = useState(0);
  const editTarget = editing?.userItemId ?? '';
  // Every edit starts as Conversation only: files are restored only when the owner chose that for this prompt.
  const [editChoice, setEditChoice] = useState<{ target: string; mode: RewindMode }>({
    target: '',
    mode: 'conversation',
  });
  const editMode = editChoice.target === editTarget ? editChoice.mode : 'conversation';
  const setEditMode = (mode: RewindMode) => setEditChoice({ target: editTarget, mode });
  // The choice lasts one edit: opening the same prompt again starts on Conversation only.
  if (editChoice.target && editChoice.target !== editTarget) setEditChoice({ target: '', mode: 'conversation' });
  const editKey = `${editTarget}:${editReads}`;
  useEffect(() => {
    if (!editTarget) return;
    const controller = new AbortController();
    api.rewindPreview(session.id, editTarget, controller.signal).then(
      (preview) => {
        if (controller.signal.aborted) return;
        setEditPreview({ key: editKey, preview, error: '' });
        if (!preview.files_available) setEditChoice({ target: editTarget, mode: 'conversation' });
      },
      (e: unknown) => {
        if (!controller.signal.aborted)
          setEditPreview({ key: editKey, preview: null, error: Array.from(describeError(e).slice(0, 512)).join('') });
      },
    );
    return () => controller.abort();
  }, [api, session.id, editTarget, editKey]);
  if (!editTarget && editNote) setEditNote(null);
  const shownPreview = editPreview.key === editKey ? editPreview : { key: editKey, preview: null, error: '' };
  // rewound: the rewind landed and this prompt was surely not sent, so a changed edit keeps the rewind and gets a new prompt ID.
  const editPending = useRef<{
    key: string;
    rewindKey: string;
    rewind: string;
    prompt: string;
    rewound?: boolean;
  } | null>(null);

  // A request that arrives over what the owner was writing takes no Enter for a moment: that key was for their own
  // message, not for an option staged before they could read it. A request arriving on an empty composer answers at once.
  const answerGuard = useArrivalGuard(answeringId, !!(text.trim() || files.length || uploads.length));

  // A question arriving on a desktop is an invitation to answer: the composer takes focus when nothing
  // else holds it. Never on a touch screen, where the keyboard would rise over the conversation.
  useEffect(() => {
    if (!answeringId || window.matchMedia(COARSE).matches) return;
    const active = document.activeElement;
    if (!active || active === document.body) textarea.current?.focus();
  }, [answeringId]);

  // When Stop leaves with the turn it ended, focus nothing else took since goes back to the text box.
  // Never on a touch screen, where the keyboard would rise over the conversation.
  const { sessions } = useContext(TaskList);
  const childrenRunning = sessions.some(
    (s) =>
      s.spawned_by === session.id &&
      (LIVE.includes(s.state) ||
        s.subagents_running > 0 ||
        (s.background_tasks_running ?? 0) > 0 ||
        s.execution?.mode === 'autopilot'),
  );
  const backgroundRunning =
    session.subagents_running > 0 || (session.background_tasks_running ?? 0) > 0 || childrenRunning;
  const stopShown = !subagent && (live || backgroundRunning || session.execution?.objective?.status === 'active');
  const stopRefocus = useRef(false);
  const stopButton = useRef<HTMLButtonElement>(null);
  // The text box is disabled while the cancel request runs, so the mark waits for both the turn's end and the request.
  // Stop can stay for background work (Stop thread); focus leaves it so a second press does not stop that too.
  useEffect(() => {
    if (!stopRefocus.current || live || busy) return;
    stopRefocus.current = false;
    const active = document.activeElement;
    if (
      window.matchMedia(COARSE).matches ||
      (active && active !== document.body && active !== stopButton.current && !active.closest('[inert]'))
    )
      return;
    textarea.current?.focus();
  }, [live, busy]);

  // The draft follows the text, the picked files and the finished uploads once typing pauses;
  // leaving the Task writes it at once. An accepted send clears it (see `send`).
  const buffer = useMemo(() => ({ text, files, uploads }), [text, files, uploads]);
  const kept = parked ?? buffer;
  const draftNow = useMemo<Draft>(
    () => ({
      text: kept.text,
      files: kept.files,
      ...(promptSettings ? { settings: promptSettings } : {}),
      attachments: kept.uploads.flatMap((u) =>
        u.status === 'done' && u.id ? [{ id: u.id, name: u.name, size: u.size, kind: u.kind }] : [],
      ),
    }),
    [kept, promptSettings],
  );
  const latestDraft = useRef(draftNow);
  useEffect(() => {
    latestDraft.current = draftNow;
    const timer = window.setTimeout(() => writeDraft(storageKey, draftNow), DRAFT_DELAY);
    return () => window.clearTimeout(timer);
  }, [draftNow, storageKey]);
  useEffect(() => () => writeDraft(storageKey, latestDraft.current), [storageKey]);

  /* ---------- Sending ---------- */

  // After a turn that failed, was stopped or was interrupted, the last prompt can come back into an empty
  // composer: its text and its stored uploads (file references are not recorded on the item). Never sent by itself.
  const failedTurn = session.state === 'failed' || session.state === 'interrupted' || session.state === 'cancelled';
  const lastSent =
    failedTurn && !locked && !text.trim() && !files.length && !uploads.length ? lastPrompt(session.items) : null;
  // Offered only when there is something to put back: its text or an upload with a stored copy. A prompt of
  // only file references, or of uploads without an ID, offers nothing rather than an older prompt.
  const resendable = !editing && (lastSent?.text?.trim() || lastSent?.attachments?.some((a) => a.id)) ? lastSent : null;
  const failure = !locked && !editing ? failureWords(session, session.recent_items ?? session.items) : null;
  const accountFix = failure?.recovery === 'account' && !!openAccount;
  function resend() {
    if (!resendable) return;
    const t = resendable.text ?? '';
    pendingCaret.current = t.length;
    updateText(t, t.length);
    setUploads(
      (resendable.attachments ?? []).flatMap((a) =>
        a.id
          ? [storedUpload(api, session.id, { id: a.id, name: a.name, size: a.size ?? 0, kind: kindOf(a.mime) })]
          : [],
      ),
    );
    textarea.current?.focus();
  }
  // A seed joins the draft once, after any text already there; a remount does not add it again.
  const [seeded, setSeeded] = useState(seed);
  if (seed !== seeded) {
    setSeeded(seed);
    if (seed) {
      const t = text.trim() ? `${text}\n\n${seed.text}` : seed.text;
      updateText(t, t.length);
    }
  }
  useEffect(() => {
    const el = textarea.current;
    if (!seeded || !el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [seeded]);

  const cmd = commands && !answering && !editing ? parseCommand(text, commands) : null;
  const descriptor = commands?.find((c) => c.name === cmd?.name);
  const commandBlocked =
    commandReason(descriptor, live) ||
    (descriptor?.input_required && !cmd?.args
      ? `/${descriptor.name} needs ${descriptor.input_hint || 'an argument'}.`
      : '');
  /** Why nothing can be sent now; empty when it can. */
  function describeBlocked(): string {
    // An aside is a model call too; a bare `/btw` only shows the kept ones.
    if (atBudget && !answering && (!cmd || (cmd.name === ASIDE_COMMAND && !!cmd.args))) return 'The budget is reached';
    if (uploading) return 'Wait for the upload to finish';
    if (refused) return 'Remove the attachment that was refused';
    if (pendingCommand) return 'Wait for the command list to load';
    if (shapedCommand && commandsError && cmd?.name !== ASIDE_COMMAND)
      return 'Commands could not be loaded. Retry the command list.';
    if (cmd?.name === ASIDE_COMMAND && cmd.args && asides.pending) return 'Wait for the aside answer first';
    return commandBlocked;
  }
  const blocked = describeBlocked();
  const settingsSteerReason =
    live && selectionChanged
      ? 'Model, effort and context changes apply to the next turn; Send now keeps the current turn’s settings.'
      : '';
  const steerBlocked = steerUnavailable || settingsSteerReason;
  // A message needs text, a file reference or a finished upload; blank text alongside them goes as none.
  const empty = answering
    ? answering.kind === 'plan'
      ? !(text.trim() || (!answering.plan.truncated && answering.plan.actions?.some((a) => staged.includes(a))))
      : !canAnswer(answering.question, staged, text) && !(answerImages && attachmentIds.length)
    : !text.trim() && !files.length && !uploads.some((u) => u.status === 'done');
  const cannotSubmit =
    !!busy || locked || session.state === 'starting' || empty || !!blocked || (!!editing && !shownPreview.preview);
  // Enter does the setting's action, Ctrl/Cmd+Enter the other (issue #183); when a steer is impossible both queue.
  const { enter, modified } = enterActions(live, appSettings.send_default, !!steerBlocked);
  // While a turn runs a message has one Send for Enter's action, named and drawn for it, and a menu beside it with the other.
  const twoChoices = live && !cmd && !answering && !locked && !newTask;
  const primary = enter === 'steer' ? 'steer' : 'queue';
  const other = primary === 'steer' ? 'queue' : 'steer';
  const PrimaryIcon = CHOICE_ICON[primary];

  /** A new Task's first Send: the text stays here, with the reason, unless the Task was created. */
  async function sendFirst(t: string) {
    if (!newTask) return;
    const heldUploads = uploads.flatMap((u) => {
      const file = held.current.get(u.key);
      return u.status === 'done' && file ? [{ file, kind: u.kind }] : [];
    });
    refocus.current = true;
    setBusy('send');
    setError(null);
    try {
      await newTask.send({
        settings: {
          provider: session.provider,
          model: session.model,
          effort,
          context_size: contextSize,
          mode,
          agent: session.agent,
          output_style: session.output_style,
          skills: session.skills,
        },
        text: t,
        files,
        uploads: heldUploads,
      });
      // The Task exists and holds the message now (or its composer does); this draft is done.
      latestDraft.current = { text: '', files: [], attachments: [] };
      writeDraft(storageKey, latestDraft.current);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(null);
    }
  }

  /** What an accepted send leaves behind: nothing (a command's prefill aside). */
  function clearBuffer(prefill = '') {
    setText(prefill);
    setCaret(prefill.length);
    setFiles([]);
    setUploads([]);
    setDismissed(null);
  }

  /** Answer mode's send: the staged options or the typed text, and nothing else. */
  async function sendAnswer(confirmed = false) {
    if (!answering || cannotSubmit) return;
    const answer =
      answering.kind === 'plan'
        ? {
            plan: text.trim()
              ? { feedback: text.trim() }
              : { action: answering.plan.actions?.find((a) => staged.includes(a)) },
          }
        : {
            answers:
              answerFromComposer(answering.question, text, staged) ??
              (answerImages && attachmentIds.length ? [[]] : undefined),
            ...(answerImages && attachmentIds.length ? { attachments: attachmentIds } : {}),
          };
    if (!answer.plan && !answer.answers) return;
    // A plan approved into autopilot on an Allow all Thread lands on the riskiest pair: confirmed first, as every other way in.
    if (
      !confirmed &&
      answer.plan &&
      'action' in answer.plan &&
      autopilotAction(answer.plan.action) &&
      mode === 'yolo' &&
      !autopilot
    ) {
      riskConfirm.ask({ run: () => void sendAnswer(true) });
      return;
    }
    refocus.current = true;
    setBusy('answer');
    setError(null);
    setNotice(null);
    try {
      const answered = await api.respond(session.id, answering.interaction.id, answer);
      // The live stream can settle the question before this response does: the parked draft is back then, and only a typed answer left in its place goes.
      if (askedId.current === answering.interaction.id) clearBuffer();
      else setText((now) => (now === text ? '' : now));
      answering.onAnswered(answered);
    } catch (e) {
      // Answered from another tab or withdrawn: the card's wording, as a note.
      if (isStatus(e, 409)) setNotice('This request was already answered elsewhere.');
      else if (isStatus(e, 410)) setNotice('This request expired before it was answered.');
      else setError(describeError(e));
    } finally {
      setBusy(null);
    }
  }

  /** Declines the question (or cancels a form) from the action row; the card's rules (a 409 or 410 is a note, not a failure). */
  async function decline(how: 'decline' | 'cancel' = 'decline') {
    if (!answering || answering.kind !== 'question' || busy) return;
    setBusy(how);
    setError(null);
    setNotice(null);
    try {
      answering.onAnswered(
        await api.respond(session.id, answering.interaction.id, how === 'cancel' ? { cancel: true } : { reject: true }),
      );
    } catch (e) {
      if (isStatus(e, 409)) setNotice('This request was already answered elsewhere.');
      else if (isStatus(e, 410)) setNotice('This request expired before it was answered.');
      else setError(describeError(e));
    } finally {
      setBusy(null);
    }
  }

  /** Edit and resend: one confirmed rewind, then the edit as one ordinary send. The edit stays here unless it was sent. */
  async function sendEdited() {
    const preview = shownPreview.preview;
    if (!editing || !preview || cannotSubmit) return;
    const t = text.trim();
    const rewindKey = JSON.stringify([editing.userItemId, editMode, preview.token]);
    const key = JSON.stringify([rewindKey, t, files, attachmentIds, selection]);
    let ids = editPending.current;
    if (ids?.key !== key)
      ids = editPending.current =
        ids?.rewound && ids.rewindKey === rewindKey
          ? { ...ids, key, prompt: newRequestId(), rewound: false }
          : { key, rewindKey, rewind: newRequestId(), prompt: newRequestId() };
    refocus.current = true;
    setBusy('send');
    setError(null);
    setEditNote(null);
    try {
      const r = await api.resend(session.id, {
        rewind: { user_item_id: editing.userItemId, mode: editMode, token: preview.token, request_id: ids.rewind },
        prompt: { text: t, request_id: ids.prompt, ...extras, settings: selection },
      });
      if (r.submission) setOutcome(r.submission);
      if (r.submission?.status === 'accepted' || r.submission?.status === 'queued') {
        editPending.current = null;
        clearBuffer();
        setPromptSettings(null);
        editing.onDone();
        return;
      }
      if (rewound(r.rewind) && (!r.submission || r.submission.status === 'rejected'))
        editPending.current = { ...ids, rewound: true };
      if (r.rewind.state === 'uncertain' || r.rewind.state === 'pending')
        setEditNote({ tone: 'warn', text: `${UNCERTAIN_REWIND} Your edited prompt was not sent.` });
      else if (r.submission)
        setEditNote({
          tone: 'error',
          text: 'The conversation was rewound, but your edited prompt was not accepted. It is still here; nothing is resent automatically.',
        });
      else
        setEditNote({
          tone: r.send_error ? 'error' : 'muted',
          text: `${rewindOutcome(r.rewind)} Your edited prompt was not sent${r.send_error ? `: ${r.send_error}` : '.'}`,
        });
    } catch (e) {
      if (errorCode(e) === 'rewind_stale') {
        editPending.current = null;
        setEditReads((n) => n + 1);
        setError('The conversation or its files changed. Check the strip, then send again.');
        return;
      }
      if (errorCode(e) === BUDGET_REACHED) {
        setBudgetRefused(budgetKey);
        return;
      }
      setError(
        `${describeError(e)}. Nothing will be retried automatically. Sending this edit again uses the same requests (${ids.rewind.slice(0, 8)}).`,
      );
    } finally {
      setBusy(null);
    }
  }

  /** `/btw <question>`: the aside goes to the open conversation, never to the agent; the composer clears and the Task's asides open on it. A bare `/btw` only opens them. */
  function askAside(question: string) {
    asides.ask(question);
    setText('');
    setCaret(0);
    setDismissed(null);
    setAsideCard({ open: true, phone: window.matchMedia(PHONE).matches, task: session.id });
  }

  async function send(promptMode: PromptMode, confirmed = false) {
    if (answering) return sendAnswer();
    if (editing) return sendEdited();
    const t = text.trim();
    if (cannotSubmit || (!cmd && promptMode === 'send' && live)) return;
    if (cmd?.name === ASIDE_COMMAND && asideOK) return askAside(cmd.args);
    if (newTask) return sendFirst(t);
    if (
      cmd &&
      !confirmed &&
      entersRiskiest(cmd.name, cmd.args, { yolo: mode === 'yolo', autopilot, offered: autopilotOffered })
    ) {
      riskConfirm.ask({ run: () => void send(promptMode, true) });
      return;
    }
    if (!cmd && promptMode === 'steer' && steerBlocked) {
      setError(steerBlocked);
      return;
    }
    const key = JSON.stringify([t, files, attachmentIds, cmd?.name ?? '', cmd ? null : selection]);
    if (pending.current?.key !== key) pending.current = { key, id: newRequestId() };
    const id = pending.current.id;
    refocus.current = true;
    setBusy(promptMode);
    setError(null);
    try {
      const sub = cmd
        ? await api.command(session.id, cmd.name, cmd.args, id, extras)
        : await api.prompt(session.id, t, id, promptMode, { ...extras, settings: selection });
      setOutcome(sub);
      if (sub.status === 'accepted' || sub.status === 'queued') {
        pending.current = null;
        const result = sub.command_result;
        const prefill = result?.kind === 'text' ? (result.prefill_input ?? '') : '';
        clearBuffer(prefill);
        if (cmd) {
          if (result?.kind === 'action') setCommandAction(result.action);
          if (onCommandOutput && isPanelOutput(result)) {
            onCommandOutput(panelOutput(sub.request_id, cmd.name, result));
            setAnnounced(`Output of /${cmd.name} is in the side panel.`);
          }
          setCommandVersion((v) => v + 1);
        }
        setPromptSettings(null);
        // Gone at once, not after the debounce: a reload right after sending must not bring the prompt back.
        writeDraft(storageKey, { text: prefill, files: [], attachments: [] });
      }
    } catch (e) {
      if (!cmd && promptMode === 'steer' && isStatus(e, 409) && e.message.includes('cannot steer a running turn')) {
        setSteerUnavailable('This agent cannot take a message during a turn');
        setError(
          'This agent cannot take a message during a turn. Your message is still here; Enter sends it after this turn.',
        );
        return;
      }
      if (errorCode(e) === BUDGET_REACHED) {
        setBudgetRefused(budgetKey);
        return;
      }
      if (errorCode(e) === SIGNED_OUT || errorCode(e) === ACCOUNT_NOT_LINKED) {
        // The plain reason; the banner above the pane, or the block over the app, says it too.
        setError(`${describeError(e)} Your message is still here.`);
        refreshMeta();
        return;
      }
      setError(
        `${describeError(e)}. Nothing will be retried automatically. Repeating this action with unchanged message and settings uses the same request (${id.slice(0, 8)}).`,
      );
    } finally {
      setBusy(null);
    }
  }

  async function action(label: string, op: () => Promise<unknown>) {
    if (busy) return;
    setBusy(label);
    setError(null);
    try {
      await op();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(null);
    }
  }
  const settings = (body: Parameters<typeof api.settings>[1]) => {
    const changed = changeSettings(
      { provider: session.provider, ...selection, mode },
      body,
      catalog.find((m) => m.id === body.model),
    );
    if (newTask) return onSessionUpdate({ ...session, ...changed });
    if (body.mode === undefined && (live || promptSettings)) {
      setPromptSettings({ model: changed.model, effort: changed.effort, context_size: changed.context_size });
      return;
    }
    return action('settings', async () => onSessionUpdate(await api.settings(session.id, body)));
  };

  /** The custom agent changes between turns only; a new Task keeps it for its create. */
  function chooseStyle(output_style: string) {
    if (newTask) onSessionUpdate({ ...session, output_style });
  }

  function chooseSkills(skills: string[] | undefined) {
    if (newTask) onSessionUpdate({ ...session, skills });
  }

  function chooseAgent(agent: string) {
    if (newTask) return onSessionUpdate({ ...session, agent });
    return action('settings', async () => onSessionUpdate(await api.settings(session.id, { agent })));
  }

  async function changeExecution(next: 'interactive' | 'autopilot') {
    if (busy || executionReason || !autopilotCommand || (session.execution?.known && session.execution.mode === next))
      return;
    if (pendingExecution.current?.mode !== next) pendingExecution.current = { mode: next, id: newRequestId() };
    const { id } = pendingExecution.current;
    // A toolbar setting has no success banner, including after SSE or a page reload.
    // Errors and uncertain outcomes still use the existing submission feedback.
    dismissResult(id);
    await action('execution', async () => {
      const sub = await api.command(session.id, autopilotCommand.name, next === 'autopilot' ? 'on' : 'off', id);
      setOutcome(sub);
      if (sub.status === 'accepted' || sub.status === 'rejected') pendingExecution.current = null;
      if (sub.status === 'accepted') {
        setCommandVersion((v) => v + 1);
        // Only the summary changes: a whole detail would rebuild the conversation at its tail.
        const detail = await api.session(session.id);
        dispatch({
          type: 'upsert_session',
          session: Object.fromEntries(SUMMARY_KEYS.map((key) => [key, detail[key]])) as unknown as SessionSummary,
        });
      }
    });
  }

  // A settled Task reopens from its notice (the same action as the Task menu's Reopen); the composer then takes focus.
  const taskActions = useTaskActions();
  const reopening = useRef(false);
  function reopen() {
    reopening.current = true;
    taskActions.reopen(session.id);
  }
  useEffect(() => {
    if (locked || !reopening.current) return;
    reopening.current = false;
    textarea.current?.focus();
  }, [locked]);

  // The reply the owner would likely send next, as ghost text in the empty composer (Assist.tsx).
  const suggestion = useSuggestion(session, !!newTask || !!answering || locked || !!busy || text !== '');
  /** Puts the suggestion in the composer, the caret at its end; nothing is sent. */
  function takeSuggestion() {
    updateText(suggestion, suggestion.length);
    pendingCaret.current = suggestion.length;
    textarea.current?.focus();
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing) return;
    if (
      suggestion &&
      (e.key === 'ArrowRight' || e.key === 'End') &&
      !e.shiftKey &&
      !e.altKey &&
      !e.ctrlKey &&
      !e.metaKey
    ) {
      e.preventDefault();
      takeSuggestion();
      return;
    }
    if (trigger) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setDismissed(triggerKey);
        return;
      }
      if (items.length > 0) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          setHighlight(e.key === 'ArrowDown' ? (hi + 1) % items.length : (hi - 1 + items.length) % items.length);
          return;
        }
        if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
          e.preventDefault();
          pick(items[hi]);
          return;
        }
      }
      // An empty list (no match, a reason, still loading): Enter closes it rather than sending a half-typed token.
      if (e.key === 'Enter' && !e.shiftKey && enterInPicker(items.length, !!argument) === 'close') {
        e.preventDefault();
        setDismissed(triggerKey);
        return;
      }
    }
    // Terminal-style history: Up from the first line recalls earlier prompts, Down from the last
    // line comes back, Escape restores the draft. Only the text changes; chips and uploads stay.
    if (!e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      const step = historyKey(browsing, historyEntries(session.items, queue), text, caret, e.key);
      if (step) {
        e.preventDefault();
        setBrowsing(step.browsing);
        pendingCaret.current = step.text.length;
        setText(step.text);
        setCaret(step.text.length);
        return;
      }
    }
    if (e.key === 'Escape' && editing && !busy) {
      e.preventDefault();
      editing.onDone();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void send(e.ctrlKey || e.metaKey ? modified : enter);
    }
  }

  /** The send button's name: what Enter does now. */
  function describeSend(): string {
    if (answering) {
      if (busy === 'answer') return 'Submitting…';
      if (answering.kind === 'question') return 'Answer';
      if (text.trim()) return 'Send plan feedback';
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
  // Send looks disabled but stays hoverable and focusable (`aria-disabled`), so its tooltip can say why.
  const sendOff = cannotSubmit || (!answering && !cmd && enter === 'steer' && !!settingsSteerReason);
  /** The line under the picker's rows: a reason, an error; none when there is nothing to say. */
  function describePickerNote(): string | null {
    if (trigger?.kind === '/' || trigger?.kind === '$') {
      if (newTask && !argument)
        return `${trigger.kind === '$' ? 'Skills are' : 'Commands are'} available after the first message.`;
      if (commandsError) return commandsError;
      return items[hi]?.disabled
        ? commandReason(
            commands?.find((c) => c.name === items[hi].key),
            live,
          )
        : null;
    }
    if (trigger?.kind === '@' && fileList?.q === trigger.query && fileList.reason) return sentence(fileList.reason);
    return null;
  }
  const pickerNote = describePickerNote();
  /** What the picker says instead of rows when there are none. */
  function describePickerEmpty(): string | null {
    if (trigger?.kind === '/' || trigger?.kind === '$') {
      if (argument) return 'Type arguments, then press Enter to run.';
      if (newTask) return null;
      if (commands?.length === 0) return 'This thread has no commands.';
      return trigger.query
        ? `No command matches “/${trigger.query}”. Enter closes the list; Enter again sends it as text.`
        : null;
    }
    if (trigger?.kind === '@') return trigger.query ? `No file matches “${trigger.query}”.` : 'No files to reference.';
    return null;
  }
  const pickerEmpty = describePickerEmpty();
  /** The picker's heading: the command's arguments, skills, commands or files. */
  function describePickerTitle(): string {
    if (argument) return `/${argument.command.name} arguments`;
    if (trigger?.kind === '$') return 'Skills';
    if (trigger?.kind === '/') return 'Commands';
    return 'Files';
  }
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
    { value: 'yolo', label: 'Allow all', description: MODE_TEXT.yolo },
  ];
  // Yolo with autopilot is the riskiest pair: every way into it is confirmed first.
  const chooseMode = (next: PermissionMode) => {
    if (next === 'yolo' && mode !== 'yolo' && autopilot) riskConfirm.ask({ run: () => void settings({ mode: next }) });
    else void settings({ mode: next });
  };
  const chooseExecution = (next: 'interactive' | 'autopilot') => {
    if (next === 'autopilot' && mode === 'yolo' && !autopilot)
      riskConfirm.ask({ run: () => void changeExecution(next) });
    else void changeExecution(next);
  };
  // The permission group, shared by the toolbar's permissions and execution menu and the phone's More menu.
  const permissionItems = (
    <Menu.RadioGroup value={modeUnknown ? '' : mode} onValueChange={(v) => chooseMode(v as PermissionMode)}>
      <Menu.Label>Permissions</Menu.Label>
      {modeChoices.map((c) => (
        <Menu.RadioItem key={c.value} value={c.value} description={c.description} disabled={!!busy || c.disabled}>
          {c.label}
        </Menu.RadioItem>
      ))}
    </Menu.RadioGroup>
  );
  const executionSupported = !newTask && !!session.capabilities.execution_modes;
  // The execution choice shows only while Autopilot is offered; a Thread still in Autopilot keeps it, to leave.
  const executionChoice = executionSupported && (autopilotOffered || autopilot);
  const executionKnown = executionSupported && session.execution?.known === true && !!session.execution.mode;
  const executionMode = executionKnown ? session.execution!.mode! : '';
  const permission = modeUnknown ? 'Permissions unknown' : PERMISSION_LABEL[mode];
  // A reading that is no longer current says so wherever the mode can be chosen: the glyph still rates the last reported mode, and the label must not read as plain permissions beside it.
  const execution =
    executionChoice && session.execution && !executionKnown
      ? 'Execution unknown'
      : executionMode.charAt(0).toUpperCase() + executionMode.slice(1);
  const runLabel = [permission, execution].filter(Boolean).join(' · ');
  // The toolbar's folds shorten it to the permission, then to the glyph alone.
  const runFace = (
    <span className="max-w-40 truncate in-data-[fold~=permissions]:hidden">
      {permission}
      {execution && <span className="in-data-[fold~=execution]:hidden"> · {execution}</span>}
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
        onChange={chooseExecution}
        onRetry={commandsError ? () => setCommandVersion((v) => v + 1) : undefined}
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
          <Menu.RadioGroup value={effort} onValueChange={(v) => void settings({ effort: v as string })}>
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
          <Menu.RadioGroup value={contextSize} onValueChange={(v) => void settings({ context_size: v as string })}>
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
  /** Why effort and context cannot change now, or that this model has nothing to change. */
  function describeTuningReason(): string {
    if (busy) return 'Wait for the current action to finish.';
    return 'Model default.';
  }
  const tuningReason = describeTuningReason();
  const objectiveSuffix =
    executionKnown && session.execution?.objective ? ` · ${session.execution.objective.status}` : '';
  /** The textarea's placeholder: what Enter does while a turn runs, else the invitation. */
  function describePlaceholder(): string {
    if (locked) return '';
    if (answering)
      return answering.kind === 'plan'
        ? 'Type feedback to revise this plan…'
        : answerPlaceholder(answering.question, staged.length > 0);
    if (editing) return 'Edit your prompt';
    if (!live) return 'Ask anything, @ files, $ skills, / commands';
    return enter === 'steer'
      ? 'Send now to guide this turn, or after it…'
      : 'Send after this turn, or now to guide it…';
  }
  /** The send button's tip: why it is blocked, or what Enter and Ctrl+Enter do. */
  function describeSendTip(): ReactNode {
    if (blocked) return blocked;
    if (session.state === 'starting') return WAIT_START;
    if (empty)
      return answering ? 'Choose an option or type an answer first.' : 'Type a message or attach a file first.';
    if (sendOff && settingsSteerReason) return settingsSteerReason;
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
            : 'Send (Enter)'}
        <span className="block text-on-primary/70">Shift+Enter adds a line</span>
      </>
    );
  }
  /** A turn-time action's tip: what it does and its key, or why Send now cannot. */
  function describeChoiceTip(mode: 'queue' | 'steer'): ReactNode {
    if (blocked) return blocked;
    if (mode === 'steer' && steerBlocked) return steerBlocked;
    const shortcut = mode === enter ? 'Enter' : modified === mode ? MODIFIED_KEY : '';
    return (
      <>
        {mode === 'steer'
          ? 'Send now: the agent reads it before its next step'
          : 'After this turn: sent when the current turn ends'}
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
    onSelect: () => void send(other),
  };
  /** The confirmation for a discard: the one prompt, or the whole queue. */
  function describeDiscard(): string {
    if (discard.target?.kind !== 'all') return 'Cancel this waiting message?';
    return discard.target.count === 1
      ? 'Clear the waiting message?'
      : `Clear ${discard.target.count} waiting messages?`;
  }
  /** What cancelling loses: the text, or for a prompt of only attachments or files, just its sending. */
  function describeDiscardLoss(): string {
    if (discard.target?.kind === 'all') return 'Their text is not kept; nothing else changes.';
    return discard.target?.text
      ? 'Its text is not kept; nothing else changes.'
      : 'It will not be sent; nothing else changes.';
  }
  // A command's result under the composer: choices to pick from, Markdown, or plain text.
  let resultBody: ReactNode = null;
  if (commandResult?.kind === 'select') {
    resultBody = (
      <>
        <p className="text-caption text-muted">{commandResult.title}</p>
        <div className="max-h-40 overflow-y-auto overflow-x-hidden">
          {commandResult.options.map((choice) => (
            <Button
              key={choice.name}
              size="sm"
              variant="subtle"
              disabled={!!busy || locked}
              className="h-auto min-h-8 w-full justify-start whitespace-normal text-left pointer-coarse:min-h-11"
              onClick={() => {
                const next = `/${commandResult.command} ${choice.name} `;
                updateText(next, next.length);
                pendingCaret.current = next.length;
                dismissResult();
                textarea.current?.focus();
              }}
            >
              <span>{choice.name}</span>
              <span className="text-caption text-muted">{choice.description}</span>
            </Button>
          ))}
        </div>
      </>
    );
  } else if (commandResult?.kind === 'text' && commandResult.markdown) {
    resultBody = <Markdown text={commandResult.text} />;
  } else if (commandResult && commandResult.kind !== 'action') {
    resultBody = (
      <p className="whitespace-pre-wrap" role="status">
        {commandResult.text || 'Command completed.'}
      </p>
    );
  }
  const combo = trigger
    ? {
        role: 'combobox' as const,
        'aria-expanded': true,
        'aria-haspopup': 'listbox' as const,
        'aria-autocomplete': 'list' as const,
        'aria-controls': LIST_ID,
        'aria-activedescendant': items[hi] ? `${LIST_ID}-${items[hi].key}` : undefined,
      }
    : {};

  return (
    <form
      ref={setFormEl}
      // `data-draft` marks unsent work (text, picked files, uploads, a parked draft); an update waits while it is set.
      data-draft={
        text.trim() ||
        files.length ||
        uploads.length ||
        parked?.text.trim() ||
        parked?.files.length ||
        parked?.uploads.length
          ? ''
          : undefined
      }
      className={cn(
        // The composer keeps its normal surface and shadow while typing.
        'relative isolate flex flex-col rounded-lg bg-raised shadow-float',
        subagent && 'bg-surface',
      )}
      onSubmit={(e) => {
        e.preventDefault();
        void send(enter);
      }}
      onKeyDownCapture={answerGuard}
      onKeyUpCapture={answerGuard}
      onDragEnter={(e) => {
        if (locked || !hasFiles(e)) return;
        e.preventDefault();
        setDragging((d) => d + 1);
      }}
      onDragOver={(e) => {
        if (locked || !hasFiles(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      }}
      onDragLeave={(e) => {
        if (locked || !hasFiles(e)) return;
        setDragging((d) => Math.max(0, d - 1));
      }}
      onDrop={(e) => {
        if (locked || !hasFiles(e)) return;
        e.preventDefault();
        setDragging(0);
        addFiles(Array.from(e.dataTransfer.files));
      }}
    >
      {dragging > 0 && (!answering || answerImages) && <DropOverlay note={gateNote || LIMITS_TEXT} />}
      {asideCard && (
        <TaskAsideReader
          asides={asides}
          at={{ open: asideCard.open, phone: asideCard.phone, anchor: formEl }}
          // A question still waiting goes on: its turn's chip shows it, and its answer is kept.
          onClose={() => setAsideCard((c) => c && { ...c, open: false })}
          onClosed={() => setAsideCard(null)}
          finalFocus={() => textarea.current}
        />
      )}
      {trigger && (
        <InlinePicker
          id={LIST_ID}
          title={describePickerTitle()}
          items={items}
          highlighted={hi}
          loading={trigger.kind !== '@' ? commandsLoading : filesLoading && !fileList}
          empty={pickerEmpty}
          note={pickerNote}
          onHighlight={setHighlight}
          onPick={pick}
          popupRef={popup}
        />
      )}
      {editing && (
        <EditStrip
          workdir={session.workdir}
          editing={editing}
          preview={shownPreview.preview}
          error={shownPreview.error}
          mode={editMode}
          onMode={setEditMode}
          disabled={!!busy}
          note={editNote}
        />
      )}
      {answering?.kind === 'question' && (
        // Answer mode (DESIGN.md Composer): the question is the composer's extension, above what answers it.
        // Choosing an option replaces a typed answer, as typing replaces the option.
        <ComposerQuestion
          interaction={answering.interaction}
          question={answering.question}
          chosen={staged}
          disabled={!!busy || locked}
          onChoose={(choices) => {
            setChosen({ id: answering.interaction.id, choices });
            if (choices.length && answering.question.custom && text) updateText('', 0);
          }}
          onAnswer={() => void sendAnswer()}
        />
      )}
      {answering?.kind === 'plan' && (
        <ComposerPlan
          plan={answering.plan}
          sessionId={session.id}
          planVersion={session.plan_version}
          chosen={staged}
          disabled={!!busy || locked}
          onChoose={(choices) => {
            setChosen({ id: answering.interaction.id, choices });
            if (choices.length && text) updateText('', 0);
          }}
          onAnswer={() => void sendAnswer()}
        />
      )}
      {subagent && (
        <p className="flex items-start gap-2 px-3.5 pt-3 pb-1 text-chat text-muted max-sm:text-chat-lg">
          <Lock aria-hidden="true" className="mt-1.5 size-3.5 shrink-0 text-faint" />
          <span className="min-w-0">
            Subagents take no messages.{' '}
            <button
              type="button"
              className="text-left text-body underline decoration-hairline-strong underline-offset-2 hover:text-ink"
              onClick={onThread}
            >
              Write to {taskName(session) || 'the thread'} ↖
            </button>
          </span>
        </p>
      )}
      {!subagent &&
        (accountFix ||
          resendable ||
          (!locked && (budgetWarning || atBudget)) ||
          last?.status === 'uncertain' ||
          last?.status === 'rejected' ||
          error ||
          notice ||
          commandBlocked ||
          (shapedCommand && commandsError) ||
          (live && steerBlocked && !answering) ||
          selectionChanged) && (
          <div className="flex flex-col gap-1 px-3.5 pt-2 pb-1">
            {last?.status === 'uncertain' && (
              <Note tone="warn" role="alert">
                Your last submission may have changed the provider state. Check the conversation and settings before
                retrying; it will not be resent automatically.
              </Note>
            )}
            {last?.status === 'rejected' && (
              <Note tone="error" role="alert">
                Last submission rejected{last.error ? `: ${last.error}` : '.'}
              </Note>
            )}
            {error && (
              <Note tone="error" role="alert">
                {error}
              </Note>
            )}
            {notice && (
              <Note tone="warn" role="alert">
                {notice}
              </Note>
            )}
            {budgetWarning && !locked && (
              <Note tone="warn" role="status">
                {budgetWarning}
              </Note>
            )}
            {atBudget && !locked && (
              <Note tone="warn" role="status">
                {session.budget?.wrapping_up
                  ? 'Budget reached: the Thread is wrapping up and writing its handoff.'
                  : 'Budget reached.'}{' '}
                Your draft is kept; raise or remove the budget to send it.{' '}
                <Button
                  size="sm"
                  variant="subtle"
                  onClick={() => {
                    if (!tools.current?.open('usage')) setError('The usage control is unavailable now.');
                  }}
                >
                  Change budget
                </Button>
              </Note>
            )}
            {commandBlocked && <Note role="status">{commandBlocked}</Note>}
            {shapedCommand && commandsError && (
              <Note tone="error" role="alert">
                {commandsError}{' '}
                <Button
                  size="sm"
                  variant="subtle"
                  onClick={() => {
                    setCommandVersion((v) => v + 1);
                    setDismissed(null);
                    textarea.current?.focus();
                  }}
                >
                  Retry commands
                </Button>
              </Note>
            )}
            {live && steerUnavailable && !cmd && !answering && (
              <Note>{steerUnavailable}. Enter sends your message after this turn.</Note>
            )}
            {selectionChanged && (
              <Note>
                Current model: {modelName(meta, session.provider, session.model)} · {effortLabel(session.effort ?? '')}{' '}
                effort · {sizeLabel(session.context_size || 'default')} context. Draft settings apply when its next turn
                starts.
              </Note>
            )}
            {settingsSteerReason && !cmd && !answering && <Note>{settingsSteerReason}</Note>}
            {(accountFix || resendable) && (
              <div className="flex flex-wrap items-center gap-1.5">
                {accountFix && (
                  <Button
                    size="sm"
                    variant="primary"
                    className="animate-rise"
                    onClick={() => openAccount(session.provider || 'copilot')}
                  >
                    {failure.recoveryLabel ?? 'Sign in again'}
                  </Button>
                )}
                {resendable && (
                  <Tip label="Puts the last prompt back here to edit or send again. Nothing is sent until you do.">
                    <Button size="sm" variant="secondary" className="animate-rise" onClick={resend}>
                      <RotateCcw />
                      Resend last prompt
                    </Button>
                  </Tip>
                )}
              </div>
            )}
          </div>
        )}
      {onCommandOutput && (
        <p role="status" className="sr-only">
          {announced}
        </p>
      )}
      {!subagent && commandResult && commandResult.kind !== 'action' && (
        <div className="px-3.5 py-2 text-ui text-body">
          <div className="flex items-center gap-2 pb-1">
            <span className="text-caption text-muted">Command result</span>
            <span className="flex-1" />
            <Button size="icon-sm" variant="subtle" aria-label="Dismiss command result" onClick={() => dismissResult()}>
              <X />
            </Button>
          </div>
          {resultBody}
        </div>
      )}
      {!subagent && queueStrip.mounted && (
        <Collapse open={queue.length > 0} appear={!queueAtMount} onClosed={queueStrip.onClosed}>
          <details className="group/queue px-3.5 py-1.5" open>
            <summary className="flex h-6 list-none items-center gap-2 text-caption text-muted select-none [&::-webkit-details-marker]:hidden">
              <ListEnd aria-hidden="true" className="size-3.5" />
              <span className="tabular-nums">{shownQueue.length} waiting</span>
              <span aria-hidden="true">·</span>
              <span>{session.queue_paused ? 'Paused' : 'Sent after this turn'}</span>
              <span className="flex-1" />
              {session.queue_paused && (
                <Button
                  size="sm"
                  variant="secondary"
                  className="h-6"
                  disabled={!!busy || locked}
                  onClick={() => void action('queue', () => api.queueAction(session.id, 'resume'))}
                >
                  Resume
                </Button>
              )}
              <Button
                size="sm"
                variant="subtle"
                className="h-6 text-muted"
                disabled={!!busy || locked}
                onClick={() => discard.ask({ kind: 'all', count: shownQueue.length })}
              >
                Clear
              </Button>
            </summary>
            <ol className="flex flex-col gap-0.5 pb-1">
              {shownQueue.map((q, i) => (
                <li key={q.request_id} className="flex items-start gap-2 text-ui text-body">
                  <span className="mt-0.5 w-4 shrink-0 text-right text-caption tabular-nums text-muted">{i + 1}</span>
                  <span className="flex min-w-0 flex-1 flex-col gap-1">
                    {q.from && (
                      <span className="text-caption text-accent">
                        {q.from.reply ? 'Reply from ' : 'From '}
                        {q.from.from_name || 'another thread'}
                      </span>
                    )}
                    {/* Edited where it waits: its place, files and settings stay; only the words change. */}
                    {queueEdit?.id === q.request_id ? (
                      <>
                        <Textarea
                          // eslint-disable-next-line jsx-a11y/no-autofocus -- The owner just pressed Edit on this row.
                          autoFocus
                          rows={2}
                          aria-label="Edit waiting message"
                          value={queueEdit.text}
                          readOnly={!!busy}
                          onChange={(e) => setQueueEdit({ id: q.request_id, text: e.target.value })}
                        />
                        <span className="flex justify-end gap-2">
                          <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => setQueueEdit(null)}>
                            Cancel edit
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            loading={busy === 'queue-edit'}
                            disabled={
                              !!busy || locked || (!queueEdit.text.trim() && !q.files?.length && !q.attachments?.length)
                            }
                            onClick={() =>
                              void action('queue-edit', async () => {
                                await api.editQueued(session.id, q.request_id, queueEdit.text);
                                setQueueEdit(null);
                              })
                            }
                          >
                            Save
                          </Button>
                        </span>
                      </>
                    ) : (
                      q.text && (
                        <span className="truncate" title={q.text}>
                          {q.from ? peerText(q.text) : q.text}
                        </span>
                      )
                    )}
                    {q.settings && !q.from && (
                      <span className="text-caption text-muted">
                        {modelName(meta, session.provider, q.settings.model)} · {effortLabel(q.settings.effort)} effort
                        · {sizeLabel(q.settings.context_size)} context
                      </span>
                    )}
                    <QueuedExtras files={q.files} attachments={q.attachments} />
                  </span>
                  {ownQueued(q) && queueEdit?.id !== q.request_id && (
                    <Button
                      size="icon-sm"
                      variant="subtle"
                      className="text-muted"
                      aria-label={`Edit waiting message: ${queuedLabel(q)}`}
                      disabled={!!busy || locked}
                      onClick={() => setQueueEdit({ id: q.request_id, text: q.text })}
                    >
                      <Pencil />
                    </Button>
                  )}
                  <Button
                    size="icon-sm"
                    variant="subtle"
                    className="text-muted"
                    aria-label={`Cancel waiting message: ${queuedLabel(q)}`}
                    disabled={!!busy || locked}
                    onClick={() => discard.ask({ kind: 'one', id: q.request_id, text: q.text, label: queuedLabel(q) })}
                  >
                    <X />
                  </Button>
                </li>
              ))}
            </ol>
          </details>
        </Collapse>
      )}
      {(riskConfirm.target || riskConfirm.props.open) && (
        <AlertDialog
          {...riskConfirm.props}
          title="Switch to Allow all with Autopilot?"
          description="The agent will allow every permission request itself and keep working between turns without waiting for you."
          confirmLabel="Switch"
          onConfirm={() => {
            const run = riskConfirm.target?.run;
            riskConfirm.close();
            run?.();
          }}
        />
      )}
      {(discard.target || discard.props.open) && (
        <AlertDialog
          {...discard.props}
          title={describeDiscard()}
          description={describeDiscardLoss()}
          confirmLabel={discard.target?.kind === 'all' ? 'Clear all' : 'Cancel message'}
          cancelLabel="Keep"
          onConfirm={confirmDiscard}
        >
          {discard.target?.kind === 'one' && (
            <p
              className="mt-3 line-clamp-3 rounded-sm bg-sunken px-3 py-2 text-ui text-ink"
              title={discard.target.label}
            >
              {discard.target.label}
            </p>
          )}
        </AlertDialog>
      )}

      {(uploads.length > 0 || files.length > 0) && (
        <div className="flex flex-wrap items-center gap-1.5 px-3.5 pt-3">
          {uploads.map((u) => (
            <UploadChip
              key={u.key}
              item={u}
              onRemove={() => removeUpload(u.key)}
              onKeepText={u.text === undefined ? undefined : () => keepAsText(u)}
            />
          ))}
          {files.map((f) => (
            <FileRefChip key={f} path={f} onRemove={() => removeFile(f)} />
          ))}
        </div>
      )}

      {!settledRow && (
        <>
          <label className="sr-only" htmlFor="composer-text">
            {answering ? 'Your answer' : 'Message'}
          </label>
          <div className="relative">
            <textarea
              ref={textarea}
              id="composer-text"
              rows={2}
              value={subagent ? '' : text}
              placeholder={suggestion ? '' : describePlaceholder()}
              aria-describedby={suggestion ? SUGGESTION_ID : undefined}
              onChange={(e) => updateText(e.target.value, e.target.selectionStart ?? e.target.value.length)}
              onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
              onKeyDown={onKeyDown}
              onBlur={(e) => {
                if (popup.current?.contains(e.relatedTarget as Node | null)) return;
                if (triggerKey) setDismissed(triggerKey);
              }}
              onPaste={(e) => {
                if (locked) return;
                const pasted = Array.from(e.clipboardData.files);
                if (pasted.length) {
                  e.preventDefault();
                  addFiles(pasted);
                  return;
                }
                // A long paste goes as a file the agent reads in parts; an answer carries no files, so it keeps the text.
                const t = e.clipboardData.getData('text/plain');
                const file = new File([t], 'pasted-text.txt', { type: 'text/plain' });
                if (answering || file.size <= LIMITS.pasteFile) return;
                e.preventDefault();
                addFiles([file], t);
              }}
              disabled={!!busy || locked}
              {...combo}
              className={cn(
                'max-h-[40dvh] min-h-14 in-data-keyboard:max-h-[calc(var(--app-height)*0.3)] w-full resize-none bg-transparent px-3.5 pt-3 pb-1 text-chat text-ink outline-hidden [field-sizing:content] disabled:text-muted max-sm:text-chat-lg',
                locked && 'min-h-0 h-2 pt-0',
              )}
            />
            {suggestion && <SuggestionGhost text={suggestion} onUse={takeSuggestion} />}
          </div>
        </>
      )}

      {/* One control row (DESIGN.md D3): Attach and the pickers at left, the actions at right. On a phone the effort,
          context, permissions and execution pickers fold into a More menu; a narrow row folds its labels in priority order
          (lib/toolbarFold), the model's last. The actions are glyphs, named for screen readers and in their tooltips;
          while a turn runs they stay on the row and wrap under it only when the pickers cannot keep their touch targets
          beside them. The branch sits left of the actions (owner, 2026-11-09, revamp mock 2); the time split is on Tools > Usage.
          A settled or archived Thread has this row alone, 44px (revamp mock 1): its state, Reopen, the model and mode
          as text, then Tools and the branch. */}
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
            {session.stage === 'settled' ? (
              <Button size="sm" variant="secondary" loading={!!taskActions.busy[session.id]} onClick={reopen}>
                <ArchiveRestore />
                Reopen
              </Button>
            ) : (
              <span className="text-caption text-muted">This thread is read-only.</span>
            )}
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
              accept={answerImages ? answerImages.mime_types.join(',') : acceptFor(media)}
              onChange={(e) => {
                addFiles(Array.from(e.target.files ?? []));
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
                  className="flex h-7 min-w-0 cursor-default items-center rounded-sm text-caption text-muted"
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
                choices={models.map((m) => {
                  const estimate = estimateTurnCost(m, session.context, contextSize);
                  const prices = session.capabilities.usage ? modelCostLine(m, false) : '';
                  const group = appSettings.custom_models?.find((c) => `${c.name}/${c.model_id}` === m.id)?.name;
                  return {
                    value: m.id,
                    label: (
                      <span className="flex items-center gap-2">
                        <ModelIcon
                          model={m.id}
                          fallback={<span aria-hidden="true" className="size-4 shrink-0" />}
                          className="size-4 shrink-0"
                        />
                        {m.name}
                      </span>
                    ),
                    group,
                    description: [
                      prices,
                      session.capabilities.usage && estimate !== null
                        ? `Estimate: ≈ ${formatCredits(estimate)} AI credits per model request, input only`
                        : '',
                    ]
                      .filter(Boolean)
                      .join(' · '),
                  };
                })}
                disabled={settingsLocked}
                // On a phone it wraps the row by its 44px target, not its label, and grows back to the label where there is room.
                className="pointer-coarse:min-w-11 max-sm:max-w-max max-sm:grow max-sm:basis-11"
                reason={subagent ? SPAWNED : undefined}
                hint={routed && !subagent ? `Latest turn ran on ${routed}` : undefined}
                lock={!!subagent}
                onChange={(v) => void settings({ model: v })}
              />
            )}
            {hiddenModel && <span className="text-caption text-muted max-sm:hidden">Hidden in Settings</span>}
            <ComposerTools
              ref={tools}
              session={session}
              model={catalog.find((m) => m.id === session.model)}
              agentReason={
                locked ? 'This thread is read-only.' : live || busy ? 'The agent changes between turns.' : undefined
              }
              subagent={subagent}
              onAgent={(agent) => void chooseAgent(agent)}
              onStyle={subagent ? undefined : chooseStyle}
              onSkills={subagent ? undefined : chooseSkills}
              styleReason={newTask ? undefined : 'Fixed when the Thread started.'}
            />
            {!settledRow && (
              <span
                aria-hidden="true"
                className={cn(
                  'mx-1 h-4 w-px bg-hairline-strong max-sm:hidden',
                  !locked && 'in-data-[fold~=more]:hidden',
                )}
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
                <Menu.Root modal={false} onOpenChange={setExecutionOpen}>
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
              <Menu.Root modal={false} onOpenChange={setExecutionOpen}>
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
            <Appear show={stopShown}>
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
                  variant="ink"
                  aria-label={!live && backgroundRunning ? 'Stop thread' : autopilot ? 'Stop autopilot' : 'Stop turn'}
                  className="rounded-full"
                  loading={busy === 'stop'}
                  disabled={!!busy || locked || !session.capabilities.cancel}
                  onClick={() =>
                    void action('stop', async () => {
                      // Marked at the press: the turn's end can arrive before the cancel request answers.
                      stopRefocus.current = true;
                      try {
                        onSessionUpdate(await api.cancel(session.id));
                      } catch (err) {
                        stopRefocus.current = false;
                        throw err;
                      }
                      setStopping(true);
                    })
                  }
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
                  onClick={() => void decline('cancel')}
                >
                  <Undo2 aria-hidden="true" strokeWidth={2.25} />
                </Button>
              </Tip>
            </Appear>
            <Appear show={answering?.kind === 'question'}>
              <Tip label="Decline to answer this question">
                <Button
                  size="icon-md"
                  variant="danger"
                  aria-label="Decline"
                  className="ml-1 rounded-full"
                  loading={busy === 'decline'}
                  disabled={!!busy || locked}
                  onClick={() => void decline()}
                >
                  <X aria-hidden="true" strokeWidth={2.25} />
                </Button>
              </Tip>
            </Appear>
            {/* While a turn runs, one Send named and drawn for Enter's action, and a menu beside it holding the other. */}
            {twoChoices ? (
              <span className="ml-1 flex items-center max-sm:ml-0.5">
                <Tip label={describeChoiceTip(primary)}>
                  <Button
                    size="icon-md"
                    variant="primary"
                    aria-label={blocked ? `${CHOICE_LABEL[primary]}. ${blocked}` : CHOICE_LABEL[primary]}
                    className="rounded-l-full rounded-r-none"
                    loading={busy === primary}
                    aria-disabled={cannotSubmit || undefined}
                    onClick={() => void send(primary)}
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
                          variant="primary"
                          aria-label="More send options"
                          className="rounded-l-none rounded-r-full border-l border-on-primary/25"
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
                  variant="primary"
                  aria-disabled="true"
                  aria-label="Send. Subagents take no messages"
                  className="ml-1 rounded-full aria-disabled:opacity-30"
                >
                  <ArrowUp aria-hidden="true" strokeWidth={2.25} />
                </Button>
              </Tip>
            ) : (
              !locked && (
                <Tip label={describeSendTip()}>
                  <Button
                    type="submit"
                    size="icon-md"
                    variant="primary"
                    aria-label={blocked ? `${sendLabel}. ${blocked}` : sendLabel}
                    className="ml-1 rounded-full"
                    loading={busy === (answering ? 'answer' : enter)}
                    aria-disabled={sendOff || undefined}
                    onClick={(e) => sendOff && e.preventDefault()}
                  >
                    <ArrowUp aria-hidden="true" strokeWidth={2.25} />
                  </Button>
                </Tip>
              )
            )}
          </span>
        </span>
      </div>
      {busy && busy !== 'settings' && <output className="sr-only">Updating {busy}…</output>}
    </form>
  );
}
