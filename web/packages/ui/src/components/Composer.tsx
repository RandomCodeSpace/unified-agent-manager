import {
  memo,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { useApi } from '../ApiContext';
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
  readOnly,
  type CommandResult,
  type PermissionMode,
  type PromptMode,
  type PromptSettings,
  type SessionSummary,
  type Submission,
} from '../api';
import { answerPlaceholder, formAnswers } from '../lib/answer';
import { kindOf } from '../lib/attachments';
import { cn } from '../lib/cn';
import {
  DRAFT_COMMANDS,
  commandReason,
  enterActions,
  enterInPicker,
  entersRiskiest,
  parseCommand,
  pruneFiles,
  triggerAt,
} from '../lib/composer';
import { NO_DRAFT, changeSettings, draftKey, draftSent, newTaskKey, readDraft } from '../lib/drafts';
import { failureWords } from '../lib/failure';
import { historyEntries, historyKey, lastPrompt, type Browsing } from '../lib/history';
import { visibleModels } from '../lib/models';
import {
  issueStart,
  issueStep,
  issueTurn,
  leadsWithSpecCommand,
  specCommand,
  specPlaceholder,
  specRow,
  stepTurn,
  stepWord,
} from '../lib/spec';
import { awaitsUser } from '../lib/transcript';
import { SUMMARY_KEYS } from '../state';
import { ASIDE_COMMAND, TaskAsideReader, useAsides } from './AskAside';
import { SUGGESTION_ID, SuggestionGhost, useSuggestion } from './Assist';
import { DropOverlay, FileRefChip, UploadChip } from './Attachments';
import { isPanelOutput, panelOutput } from './CommandOutput';
import { ComposerSecret } from './ComposerSecret';
import { type ToolsHandle } from './ComposerTools';
import { EditStrip } from './EditResend';
import { InlinePicker } from './InlinePicker';
import { ComposerPlan, ComposerQuestion } from './Interactions';
import { useApp } from './common';
import { SpecTopRow } from './spec/SpecRow';
import { SpecContext } from './spec/useSpec';
import { usePassed } from './composer/CompactFirst';
import { ComposerNotices } from './composer/ComposerNotices';
import { ComposerQueue } from './composer/ComposerQueue';
import { ComposerToolbar } from './composer/ComposerToolbar';
import { UamMentions } from './composer/UamMentions';
import {
  AFTER_SETUP,
  ANSWER_FIRST,
  CARD_FIRST,
  COMPOSER_FORM,
  BUDGET_REACHED,
  COARSE,
  LIMITS_TEXT,
  LIST_ID,
  NO_CHOICES,
  sameComposerProps,
  storedUpload,
  useBudgetWarning,
  type ComposerProps,
} from './composer/shared';
import { useComposerAttachments } from './composer/useComposerAttachments';
import { useComposerModes } from './composer/useComposerModes';
import { useComposerPickers } from './composer/useComposerPickers';
import { TaskList, useTaskActions } from './taskActions';
import { Button } from './ui/button';
import { AlertDialog, PHONE, useConfirm } from './ui/dialog';

export {
  MODE_TEXT,
  contextReason,
  effortReason,
  sizeLabel,
  type Answering,
  type FirstMessage,
  type NewTask,
} from './composer/shared';

export const Composer = memo(ComposerView, sameComposerProps);

type Handler = (...args: never[]) => unknown;

/**
 * Functions that keep their identity across renders and call the latest of `handlers`, so a memoized child can skip
 * a keystroke's render without calling a stale closure. The set of names is fixed at the first render.
 */
function useStableHandlers<T extends Record<string, Handler>>(handlers: T): T {
  const latest = useRef(handlers);
  useLayoutEffect(() => {
    latest.current = handlers;
  });
  const [stable] = useState(() => {
    const out: Record<string, Handler> = {};
    for (const name of Object.keys(handlers)) out[name] = (...args: never[]) => latest.current[name](...args);
    return out as T;
  });
  return stable;
}

/** Whether a Thread works now: its turn, a subagent or background task, or its open conversation's active objective. */
function working(
  s: Pick<SessionSummary, 'state' | 'open' | 'subagents_running' | 'background_tasks_running' | 'execution'>,
): boolean {
  return (
    LIVE.includes(s.state) ||
    s.subagents_running > 0 ||
    (s.background_tasks_running ?? 0) > 0 ||
    (s.open && !!s.execution?.known && s.execution.objective?.status === 'active')
  );
}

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
  project,
  onSent,
  fill,
  waiting = false,
}: Readonly<ComposerProps>) {
  const api = useApi();
  const answerFirst = answering?.kind === 'plan' ? 'Review the plan first.' : ANSWER_FIRST;
  // A question whose provider takes images lets its answer carry them; any other answer carries no files. A form
  // of several questions takes none: an image would answer no one question.
  const answerImages =
    answering?.kind === 'question' && answering.questions.length === 1 ? answering.questions[0].images : undefined;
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
  const [files, setFiles] = useState<string[]>(draft?.files ?? []);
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
  /** This composer has left the screen: an answer to its send finds what was typed on the Task since (lib/drafts). */
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);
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
  // Kept across keystrokes, with the catalog and models below, so the memoized toolbar skips a key's render.
  const selection: PromptSettings = useMemo(
    () =>
      promptSettings ?? {
        model: session.model,
        effort: session.effort ?? '',
        context_size: session.context_size || 'default',
      },
    [promptSettings, session.model, session.effort, session.context_size],
  );
  const selectionChanged =
    selection.model !== session.model ||
    selection.effort !== (session.effort ?? '') ||
    selection.context_size !== (session.context_size || 'default');
  const catalog = useMemo(() => modelCatalog(meta, session.provider), [meta, session.provider]);
  const hiddenModels = appSettings.hidden_models?.[session.provider];
  const models = useMemo(() => visibleModels(catalog, hiddenModels), [catalog, hiddenModels]);
  const hiddenModel = appSettings.hidden_models?.[session.provider]?.includes(selection.model);
  const selectedModel = catalog.find((m) => m.id === selection.model);
  const modelLabel = modelName(meta, session.provider, selection.model);
  const routed =
    session.last_model && session.last_model !== session.model
      ? modelName(meta, session.provider, session.last_model)
      : null;
  const queue = session.queue ?? [];
  const cacheExpired = usePassed(session.compact_first_at);
  const riskConfirm = useConfirm<{ run: () => void }>();
  const settingsLocked = !!busy || locked;
  const autopilot = session.execution?.mode === 'autopilot' || session.execution?.objective?.status === 'active';
  // Autopilot is offered only while its setting is on (docs/guide/approvals-and-safety.md, Execution mode); an instance too old to have the setting always offers it.
  const autopilotOffered = !!appSettings.autopilot;
  const mode = session.mode ?? 'safe';
  const modeUnknown = !newTask && !!session.mode_unknown;

  const textarea = useRef<HTMLTextAreaElement>(null);
  // A kept draft opens with the caret after it, as `caret` says: what is typed next goes on from there.
  const pendingCaretRef = useRef<number | null>(draft?.text.length || null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [highlight, setHighlight] = useState(0);
  const [executionOpen, setExecutionOpen] = useState(false);
  const pendingExecution = useRef<{ mode: 'interactive' | 'autopilot'; id: string } | null>(null);
  const asides = useAsides(session, live);
  const [asideCard, setAsideCard] = useState<{ open: boolean; phone: boolean; task: string } | null>(null);
  if (asideCard && asideCard.task !== session.id) setAsideCard(null);
  const [formEl, setFormEl] = useState<HTMLFormElement | null>(null);
  const tools = useRef<ToolsHandle>(null);

  const attachments = useComposerAttachments({
    session,
    newTask,
    draft,
    selectedModel,
    modelLabel,
    selection,
    locked,
    answering,
    answerFirst,
    answerImages,
    files,
    text,
    caret,
    pendingCaretRef,
    textarea,
    setNotice,
  });

  const { attachmentIds, extras } = attachments;

  /** What an accepted send leaves behind: nothing (a command's prefill aside). */
  function clearBuffer(prefill = '') {
    setText(prefill);
    setCaret(prefill.length);
    setFiles([]);
    attachments.setUploads([]);
    setDismissed(null);
  }

  const modes = useComposerModes({
    session,
    newTask,
    answering,
    answerImages,
    editProp,
    storageKey,
    promptSettings,
    setPromptSettings,
    text,
    setText,
    setCaret,
    files,
    setFiles,
    uploads: attachments.uploads,
    setUploads: attachments.setUploads,
    restoreUploads: attachments.restoreUploads,
    setBrowsing,
    setDismissed,
    textarea,
    refocusRef: refocus,
    busy,
    setBusy,
    setError,
    setNotice,
    setOutcome,
    setBudgetRefused,
    budgetKey,
    selection,
    mode,
    autopilot,
    attachmentIds: attachments.attachmentIds,
    extras: attachments.extras,
    askRiskConfirm: (run) => riskConfirm.ask({ run }),
    clearBuffer,
  });
  /**
   * A command waits for a password or a token. Its value lives here, bound to that request, and never in `text`: the
   * message box is kept in the tab's storage, and its text can become a message to the agent.
   */
  const secret = answering?.kind === 'question' ? answering.interaction.secret : undefined;
  const secretId = secret ? answering!.interaction.id : '';
  const [typedSecret, setTypedSecret] = useState({ id: '', value: '' });
  if (typedSecret.id !== secretId) setTypedSecret({ id: secretId, value: '' });
  const secretValue =
    !secret || typedSecret.id !== secretId ? '' : secret.input === 'confirm' ? 'yes' : typedSecret.value;
  /** The question the composer shows: a form's open tab. */
  const asked = answering?.kind === 'question' ? answering.questions[modes.tab] : undefined;

  // "Tell the agent why": the start of a reply goes first in the text box, once per press, with the caret at its end;
  // a draft already there stays after it.
  const [filled, setFilled] = useState(fill?.n);
  if (fill && fill.n !== filled) {
    setFilled(fill.n);
    const next = text.startsWith(fill.text) ? text : text.trim() ? `${fill.text}\n\n${text}` : fill.text;
    setText(next);
    setCaret(next === text ? text.length : fill.text.length);
  }
  // Focus alone leaves the caret after a kept draft: it goes where the fill put it, after the start of the reply.
  const placeFillCaret = useEffectEvent(() => {
    textarea.current?.focus();
    textarea.current?.setSelectionRange(caret, caret);
  });
  useEffect(() => {
    if (fill?.n) placeFillCaret();
  }, [fill?.n]);

  function updateText(next: string, nextCaret: number) {
    setText(next);
    setCaret(nextCaret);
    setHighlight(0);
    setFiles((f) => pruneFiles(next, f));
    if (!triggerAt(next, nextCaret)) setDismissed(null);
    // Typing an answer replaces the open question's staged option(s): the answer is one or the other.
    if (answering && (answering.kind === 'plan' || asked?.custom) && modes.staged.length && next.trim())
      modes.choose(NO_CHOICES);
    // Typing keeps the owner on the open question; choosing an option clears the text without that.
    if (next.trim() && next !== text) modes.stay();
  }

  const pickers = useComposerPickers({
    session,
    newTask,
    answering,
    locked,
    busy,
    live,
    autopilotOffered,
    executionOpen,
    text,
    caret,
    files,
    setFiles,
    setText,
    setCaret,
    updateText,
    setError,
    pendingCaretRef,
    textarea,
    dismissed,
    setDismissed,
    highlight,
    setHighlight,
  });

  // Open the same controls used by the toolbar after submission unlocks them.
  useEffect(() => {
    if (busy || !commandAction) return;
    const targetAction = commandAction;
    const timer = window.setTimeout(() => {
      setCommandAction(null);
      if (targetAction === 'rename') {
        onRename();
        return;
      }
      if (targetAction === 'usage') {
        openUsage?.();
        return;
      }
      if (targetAction === 'context') {
        if (!tools.current?.open('context')) setError('The context control is unavailable now.');
        return;
      }
      const target = document.getElementById(
        { model: 'composer-model', permissions: 'composer-settings' }[targetAction],
      );
      if (!target || target.getAttribute('aria-disabled') === 'true' || target.hasAttribute('disabled')) {
        setError(`The ${targetAction} control is unavailable now.`);
        return;
      }
      target.click();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [busy, commandAction, onRename, openUsage]);

  // The textarea is disabled while a prompt is in flight, which drops focus; a send gives it back.
  useEffect(() => {
    if (busy || !refocus.current) return;
    refocus.current = false;
    // A secret has its own field in the text's place.
    (textarea.current ?? document.getElementById('composer-secret'))?.focus();
  }, [busy]);

  // Applies a caret position chosen by a pick once the new text is in the DOM.
  useLayoutEffect(() => {
    const c = pendingCaretRef.current;
    if (c === null) return;
    pendingCaretRef.current = null;
    textarea.current?.setSelectionRange(c, c);
  }, [text]);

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
  // A message waiting for its compaction (Compact first) can be stopped: it stays in the queue, paused.
  const compactingFirst = !!queue[0]?.compact_first && !session.queue_paused;
  const stopShown =
    !subagent && (live || backgroundRunning || compactingFirst || session.execution?.objective?.status === 'active');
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

  // After a turn that failed, was stopped or was interrupted, the last prompt can come back into an empty
  // composer: its text and its stored uploads (file references are not recorded on the item). Never sent by itself. Not
  // while UAM tries a failed turn again.
  const failedTurn = !session.retry && ['failed', 'interrupted', 'cancelled'].includes(session.state);
  const lastSent =
    failedTurn && !locked && !text.trim() && !files.length && !attachments.uploads.length
      ? lastPrompt(session.items)
      : null;
  // Offered only when there is something to put back: its text or an upload with a stored copy. A prompt of
  // only file references, or of uploads without an ID, offers nothing rather than an older prompt.
  const resendable =
    !modes.editing && (lastSent?.text?.trim() || lastSent?.attachments?.some((a) => a.id)) ? lastSent : null;
  const failure =
    !locked && !modes.editing
      ? failureWords(session, session.recent_items ?? session.items, appSettings.custom_models)
      : null;
  const accountFix = !!failure?.recovery && !!openAccount;
  function resend() {
    if (!resendable) return;
    const t = resendable.text ?? '';
    pendingCaretRef.current = t.length;
    updateText(t, t.length);
    attachments.setUploads(
      (resendable.attachments ?? []).flatMap((a) =>
        a.id
          ? [storedUpload(api, session.id, { id: a.id, name: a.name, size: a.size ?? 0, kind: kindOf(a.mime) })]
          : [],
      ),
    );
    textarea.current?.focus();
  }

  const cmd = pickers.commands && !answering && !modes.editing ? parseCommand(text, pickers.commands) : null;
  const descriptor = pickers.commands?.find((c) => c.name === cmd?.name);
  // A draft has no command list: `/plan` starts the Thread in Plan, another known name waits for the Thread.
  const draftCmd = newTask && !answering ? parseCommand(text, DRAFT_COMMANDS) : null;
  const commandBlocked =
    commandReason(descriptor, live) ||
    (descriptor?.input_required && !cmd?.args
      ? `/${descriptor.name} needs ${descriptor.input_hint || 'an argument'}.`
      : '') ||
    (draftCmd && draftCmd.name !== 'plan'
      ? `/${draftCmd.name} runs once the Thread has started. Send a message first.`
      : '') ||
    (draftCmd && !draftCmd.args ? '/plan needs a task as the first message.' : '');
  // A form with its own actions is answered in its card: the one way to answer it, so no message competes.
  const cardWaits =
    !answering &&
    !newTask &&
    !!session.capabilities.questions &&
    session.interactions.some((i) => awaitsUser(i) && i.kind === 'question' && !!i.options?.length);
  // The spec tool's row on top (Spec Kit, OpenSpec): not for a subagent's view, a past prompt's edit or a read-only Thread.
  const spec = useContext(SpecContext);
  // Not while issues are ticked either: each Thread starts from its issue, not from a step.
  const issues = newTask?.issues ?? 0;
  const shownSpec =
    spec && !subagent && !modes.editing && !locked && !issues
      ? specRow(spec.state, { draft: !!newTask, choice: spec.choice, setup: spec.setup })
      : null;
  // From issue: the first step's issue, which its Run (or Send) sends with the typed text as the owner's notes.
  const firstStep = issueStep(shownSpec);
  const firstIssue = firstStep && spec?.issue ? spec.issue : null;
  /** The issue a step turn `t` starts from, to record on the Thread once it went. */
  const turnIssue = (t: string) =>
    spec?.issue && issueStart(specCommand(t)?.rest ?? '')?.iid === spec.issue.iid ? spec.issue : null;
  /** Why nothing can be sent now; empty when it can. */
  function describeBlocked(): string {
    if (waiting) return 'Wait for the thread to load';
    if (cardWaits && !cmd) return CARD_FIRST;
    // An aside is a model call too; a bare `/btw` only shows the kept ones.
    if (atBudget && !answering && (!cmd || (cmd.name === ASIDE_COMMAND && !!cmd.args))) return 'The budget is reached';
    if (attachments.uploading) return 'Wait for the upload to finish';
    if (attachments.refused) return 'Remove the attachment that was refused';
    if (attachments.modelRefusal) return attachments.modelRefusal;
    if (pickers.pendingCommand) return 'Wait for the command list to load';
    if (pickers.shapedCommand && pickers.commandsError && cmd?.name !== ASIDE_COMMAND)
      return 'Commands could not be loaded. Retry the command list.';
    if (cmd?.name === ASIDE_COMMAND && cmd.args && asides.pending) return 'Wait for the aside answer first';
    return commandBlocked;
  }
  const blocked = describeBlocked();
  const settingsSteerReason =
    live && selectionChanged
      ? 'Model, effort and context changes apply to the next turn; Send now keeps the current turn’s settings.'
      : '';
  // A new worktree's setup runs: there is no turn to join, and what is sent waits behind the first message.
  const settingUp = !!session.setup_started_at;
  const steerBlocked = steerUnavailable || settingsSteerReason || (settingUp ? AFTER_SETUP : '');
  // A message needs text, a file reference or a finished upload; blank text alongside them goes as none.
  const empty = answering
    ? answering.kind === 'plan'
      ? !(text.trim() || (!answering.plan.truncated && answering.plan.actions?.some((a) => modes.staged.includes(a))))
      : secret
        ? !secretValue
        : !formAnswers(answering.questions, modes.formPicks) && !(answerImages && attachments.attachmentIds.length)
    : !issues && !text.trim() && !files.length && !attachments.uploads.some((u) => u.status === 'done');
  const cannotSubmit =
    !!busy ||
    locked ||
    (session.state === 'starting' && !settingUp) ||
    empty ||
    !!blocked ||
    (!!modes.editing && !modes.shownPreview.preview);
  // A spec step's Run needs no typed text: its command alone is a turn. It waits for the turn, an upload, the budget and a card.
  // The Thread still works after its turn while a subagent, a background task, a compaction, a queue that is not paused,
  // an open conversation's active objective or a working child Thread is left.
  const stepBlocked =
    !!busy ||
    waiting ||
    locked ||
    working(session) ||
    !!session.compacting ||
    (queue.length > 0 && !session.queue_paused) ||
    sessions.some((s) => s.spawned_by === session.id && working(s)) ||
    session.state === 'starting' ||
    attachments.uploading ||
    !!attachments.refused ||
    !!attachments.modelRefusal ||
    cardWaits ||
    atBudget;
  // Offered once the prompt cache has expired, for a plain message to a quiet Thread (the service leaves the time out otherwise).
  const compactOffered =
    cacheExpired && !session.compacting && !live && !newTask && !answering && !cmd && !modes.editing && !locked;
  // Enter does the setting's action, Ctrl/Cmd+Enter the other (issue #183); when a steer is impossible both queue.
  const { enter, modified } = enterActions(live, appSettings.send_default, !!steerBlocked);
  // While a turn runs a message has one Send for Enter's action, named and drawn for it, and a menu beside it with the other.
  const twoChoices = live && !settingUp && !cmd && !answering && !locked && !newTask && !cardWaits;
  const primary = enter === 'steer' ? 'steer' : 'queue';
  const other = primary === 'steer' ? 'queue' : 'steer';
  // Send looks disabled but stays hoverable and focusable (`aria-disabled`), so its tooltip can say why.
  const sendOff = cannotSubmit || (!answering && !cmd && enter === 'steer' && !!settingsSteerReason);

  /**
   * A new Task's first Send: the text stays here, with the reason, unless the Task was created; true once it was.
   * `step`: the text is a spec step's turn (a Run), which accepts the offer; a plain Send of an accepted draft runs its
   * first step too, unless the text is a step command already.
   */
  async function sendFirst(typed: string, step = false) {
    if (!newTask) return false;
    // With issues ticked the spec row waits, and so do the draft's answer to it and its issue.
    const choice = issues ? undefined : step ? 'accept' : spec?.choice;
    const startsStep = !step && choice === 'accept' && shownSpec?.kind === 'start' && !leadsWithSpecCommand(typed);
    const t = startsStep
      ? firstIssue
        ? issueTurn(shownSpec.command, firstIssue, typed)
        : stepTurn(shownSpec.command, typed)
      : typed;
    // The issue goes with the step it starts, or waits on the new Thread for Specify (Propose) after a setup's first step.
    const issue = issues ? null : (turnIssue(t) ?? (choice === 'accept' ? (spec?.issue ?? null) : null));
    const heldUploads = attachments.uploads.flatMap((u) => {
      const file = attachments.held.current.get(u.key);
      return u.status === 'done' && file ? [{ file, kind: u.kind }] : [];
    });
    refocus.current = true;
    setBusy('send');
    setError(null);
    const ended = draftSent(storageKey, modes.draftNow);
    try {
      const sent = await newTask.send({
        settings: {
          provider: session.provider,
          model: session.model,
          effort: selection.effort,
          context_size: selection.context_size,
          mode,
          agent: session.agent,
          output_style: session.output_style,
          skills: session.skills,
          ...(session.budget && {
            budget: { credits: session.budget.credits ?? 0, quota_percent: session.budget.quota_percent ?? 0 },
          }),
          // The setting turned off since the choice: the Thread starts Interactive rather than be refused.
          ...(autopilot && autopilotOffered && { autopilot: true }),
        },
        text: t,
        ...(!step && draftCmd?.name === 'plan' && { command: draftCmd }),
        // Not now hides the row, and still goes along: the Thread is not offered the tool again.
        ...(choice && spec?.state?.enabled && { spec: choice }),
        ...((step || startsStep) && { spec_step: true }),
        ...(issue && choice === 'accept' && { specIssue: { iid: issue.iid, url: issue.url } }),
        files,
        uploads: heldUploads,
      });
      if (!sent) {
        // The page names the issues that did not start; the instruction is a draft again for them.
        ended(gone.current, { why: 'some issues did not start' });
        return false;
      }
      // The Task exists and holds the message now (or its composer does); this draft is done.
      ended(gone.current, { left: NO_DRAFT });
      if (issues) clearBuffer();
      if (!gone.current) modes.clearLatestDraft();
      if (issue) spec?.dropIssue();
      return true;
    } catch (e) {
      ended(gone.current, { why: describeError(e) });
      setError(describeError(e));
      return false;
    } finally {
      setBusy(null);
    }
  }

  /** `/btw <question>`: the aside goes to the open conversation, never to the agent; the composer clears and the Task's asides open on it. A bare `/btw` only opens them. */
  function askAside(question: string) {
    asides.ask(question);
    setText('');
    setCaret(0);
    pickers.setDismissed(null);
    setAsideCard({ open: true, phone: window.matchMedia(PHONE).matches, task: session.id });
  }

  /**
   * `step`: a spec step's Run, whose turn is the step command and the typed text, never a command of the CLI's; it
   * never answers a question or sends an edit. `compact`: while Compact first is offered, whether the conversation is
   * compacted before the message goes; on unless the Send menu's Send without compacting sent it. True once the message went.
   */
  async function send(promptMode: PromptMode, confirmed = false, runStep?: string, compact = true) {
    // With an issue on the first step, a plain Send runs that step too: the typed text is the notes.
    const step =
      runStep ?? (firstIssue && firstStep && !cmd && !answering && !modes.editing ? firstStep.command : undefined);
    if (step !== undefined && (answering || modes.editing)) return false;
    if (answering) return modes.sendAnswer(cannotSubmit, false, secret && secretValue);
    if (modes.editing) return modes.sendEdited(cannotSubmit);
    const t =
      step === undefined
        ? text.trim()
        : firstIssue && step === firstStep?.command
          ? issueTurn(step, firstIssue, text)
          : stepTurn(step, text);
    const asCommand = step === undefined ? cmd : null;
    if (step === undefined ? cannotSubmit : stepBlocked) return;
    if (!asCommand && promptMode === 'send' && live) return;
    if (asCommand?.name === ASIDE_COMMAND && pickers.asideOK) return askAside(asCommand.args);
    if (newTask) return sendFirst(t, step !== undefined);
    if (
      asCommand &&
      !confirmed &&
      entersRiskiest(asCommand.name, asCommand.args, { yolo: mode === 'yolo', autopilot, offered: autopilotOffered })
    ) {
      riskConfirm.ask({ run: () => void send(promptMode, true) });
      return;
    }
    const compacts = compactOffered && compact;
    if (!asCommand && promptMode === 'steer' && steerBlocked) {
      setError(steerBlocked);
      return;
    }
    const key = JSON.stringify([
      t,
      files,
      attachmentIds,
      asCommand?.name ?? '',
      asCommand ? null : selection,
      compacts,
    ]);
    if (pending.current?.key !== key) pending.current = { key, id: newRequestId() };
    const id = pending.current.id;
    refocus.current = true;
    setBusy(promptMode);
    setError(null);
    const ended = draftSent(storageKey, modes.draftNow);
    try {
      const sub = asCommand
        ? await api.command(session.id, asCommand.name, asCommand.args, id, extras)
        : await api.prompt(session.id, t, id, promptMode, {
            ...extras,
            settings: selection,
            ...(compacts && { compact_first: true }),
            ...(step !== undefined && { spec_step: true }),
          });
      setOutcome(sub);
      if (sub.status === 'accepted' || sub.status === 'queued') {
        pending.current = null;
        const result = sub.command_result;
        const prefill = result?.kind === 'text' ? (result.prefill_input ?? '') : '';
        clearBuffer(prefill);
        if (asCommand) {
          if (result?.kind === 'action') setCommandAction(result.action);
          if (onCommandOutput && isPanelOutput(result)) {
            onCommandOutput(panelOutput(sub.request_id, asCommand.name, result));
            setAnnounced(`Output of /${asCommand.name} is in the side panel.`);
          }
          pickers.setCommandVersion((v) => v + 1);
        }
        setPromptSettings(null);
        // Gone at once, not after the debounce: a reload right after sending must not bring the prompt back.
        ended(gone.current, { left: { ...NO_DRAFT, text: prefill } });
        if (!asCommand) onSent?.(promptMode);
        const sentIssue = asCommand ? null : turnIssue(t);
        if (sentIssue) void spec?.recordIssue(session.id, sentIssue);
        return true;
      }
      ended(gone.current, { why: sub.error || `it was ${sub.status}` });
    } catch (e) {
      ended(gone.current, { why: describeError(e) });
      if (
        !asCommand &&
        promptMode === 'steer' &&
        isStatus(e, 409) &&
        e.message.includes('cannot steer a running turn')
      ) {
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
      const expired = attachments.expireRestored(e);
      if (expired) {
        setError(expired);
        return;
      }
      // A reason that ends its own sentence, as the service's do, gets no second period.
      const reason = describeError(e);
      setError(
        `${reason}${/[.!?]$/.test(reason) ? '' : '.'} Nothing will be retried automatically. Repeating this action with unchanged message and settings uses the same request (${id.slice(0, 8)}).`,
      );
    } finally {
      setBusy(null);
    }
  }

  /** A spec step's Run, from the row or the Feature panel: the step command and the typed text go as the turn. */
  const { onRun: runStep } = useStableHandlers({
    onRun: async (command: string) => (await send('send', false, command)) === true,
  });
  const registerRun = spec?.onRun;
  useLayoutEffect(() => {
    if (!registerRun) return;
    registerRun(runStep);
    return () => registerRun(null);
  }, [registerRun, runStep]);
  // A question or an edit waiting, a turn, an upload or a card first: the row's and the panel's Run and Skip wait.
  const runBlocked = !!answering || !!modes.editing || stepBlocked;
  const blockRun = spec?.blockRun;
  useEffect(() => {
    if (!blockRun) return;
    blockRun(runBlocked);
    return () => blockRun(false);
  }, [blockRun, runBlocked]);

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

  /** A new Thread's budget, held in its draft until the launch sets it; both limits zero is none. */
  function chooseBudget(budget: { credits: number; quota_percent: number }) {
    if (!newTask) return;
    const none = !budget.credits && !budget.quota_percent;
    onSessionUpdate({
      ...session,
      budget: none ? undefined : { credits: budget.credits, quota_percent: budget.quota_percent, spent: 0 },
    });
  }

  async function changeExecution(next: 'interactive' | 'autopilot') {
    // A draft holds the choice until its launch turns autopilot on before the first message.
    if (newTask) return onSessionUpdate({ ...session, execution: { known: true, mode: next } });
    if (
      busy ||
      pickers.executionReason ||
      !pickers.autopilotCommand ||
      (session.execution?.known && session.execution.mode === next)
    )
      return;
    if (pendingExecution.current?.mode !== next) pendingExecution.current = { mode: next, id: newRequestId() };
    const { id } = pendingExecution.current;
    // A toolbar setting has no success banner, including after SSE or a page reload.
    // Errors and uncertain outcomes still use the existing submission feedback.
    dismissResult(id);
    await action('execution', async () => {
      const sub = await api.command(
        session.id,
        pickers.autopilotCommand!.name,
        next === 'autopilot' ? 'on' : 'off',
        id,
      );
      setOutcome(sub);
      if (sub.status === 'accepted' || sub.status === 'rejected') pendingExecution.current = null;
      if (sub.status === 'accepted') {
        pickers.setCommandVersion((v) => v + 1);
        // Only the summary changes: a whole detail would rebuild the conversation at its tail.
        const detail = await api.session(session.id);
        dispatch({
          type: 'upsert_session',
          session: Object.fromEntries(SUMMARY_KEYS.map((key) => [key, detail[key]])) as unknown as SessionSummary,
        });
      }
    });
  }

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

  // A settled Task reopens from its notice (the same action as the Task menu's Reopen), an archived one unarchives
  // (the menu's Unarchive); the composer then takes focus.
  const taskActions = useTaskActions();
  const reopening = useRef(false);
  function reopen() {
    reopening.current = true;
    if (session.stage === 'archived') taskActions.unarchive?.(session.id);
    else taskActions.reopen(session.id);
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
    pendingCaretRef.current = suggestion.length;
    textarea.current?.focus();
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    pickers.wakeCommands();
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
    if (pickers.trigger) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        pickers.setDismissed(pickers.triggerKey);
        return;
      }
      if (pickers.items.length > 0) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          pickers.setHighlight(
            e.key === 'ArrowDown'
              ? (pickers.hi + 1) % pickers.items.length
              : (pickers.hi - 1 + pickers.items.length) % pickers.items.length,
          );
          return;
        }
        if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
          e.preventDefault();
          pickers.pick(pickers.items[pickers.hi]);
          return;
        }
      }
      // An empty list (no match, a reason, still loading): Enter closes it rather than sending a half-typed token.
      if (e.key === 'Enter' && !e.shiftKey && enterInPicker(pickers.items.length, !!pickers.argument) === 'close') {
        e.preventDefault();
        pickers.setDismissed(pickers.triggerKey);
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
        pendingCaretRef.current = step.text.length;
        setText(step.text);
        setCaret(step.text.length);
        return;
      }
    }
    if (e.key === 'Escape' && modes.editing && !busy) {
      e.preventDefault();
      modes.editing.onDone();
      return;
    }
    // Esc in an empty new-Thread draft goes back Home; typed text, a held file or a ticked issue keeps it open.
    if (e.key === 'Escape' && newTask?.onLeave && !issues && !text.trim() && !attachments.uploads.length) {
      e.preventDefault();
      newTask.onLeave();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (modes.enterAnswer(e.repeat)) return;
      void send(e.ctrlKey || e.metaKey ? modified : enter);
    }
  }

  /** The textarea's placeholder: what Enter does while a turn runs, else the invitation. */
  function describePlaceholder(): string {
    if (locked) return '';
    if (answering?.kind === 'plan') return 'Type feedback to revise this plan…';
    // A question with options and a free answer: the options are above, the text field is the other way.
    if (answering)
      return asked!.custom && asked!.choices?.length ? 'Or type your own answer…' : answerPlaceholder(asked!, false);
    if (modes.editing) return 'Edit your prompt';
    if (cardWaits) return `${CARD_FIRST}…`;
    if (issues) return `Instruction for ${issues === 1 ? 'the' : 'each'} issue (optional)`;
    if (firstStep && !live && spec?.issues) {
      const thing = firstStep.tool === 'speckit' ? 'feature' : 'change';
      return firstIssue
        ? `Add notes for ${stepWord(firstStep.tool, firstStep.step)} (optional)`
        : `Describe the ${thing}, or start from a GitLab issue`;
    }
    const step = specPlaceholder(shownSpec, !!newTask);
    if (step && !live) return step;
    return live && !settingUp ? 'Guide this turn…' : 'Message…';
  }

  // In the answer row the text's line sits level with Decline and Answer.
  const pad = answering ? 'min-h-0 pt-2 pb-1 pointer-coarse:min-h-11' : 'pt-3 pb-2';

  const toolbarHandlers = useStableHandlers({
    onReopen: reopen,
    onAddFiles: attachments.addFiles,
    onSettings: (body: Parameters<typeof settings>[0]) => void settings(body),
    onChooseAgent: (agent: string) => void chooseAgent(agent),
    onChooseStyle: chooseStyle,
    onChooseSkills: chooseSkills,
    onChooseBudget: chooseBudget,
    onRetryCommands: () => pickers.setCommandVersion((v) => v + 1),
    onChooseMode: chooseMode,
    onChooseExecution: chooseExecution,
    onStop: () =>
      void action('stop', async () => {
        // Marked at the press: the turn's end can arrive before the cancel request answers.
        stopRefocus.current = true;
        try {
          // The reply is not applied: the live stream carries every change the stop made. A reply read before a later
          // frame, such as a background subagent's end, which leaves updated_at alone, would bring back its old state.
          await api.cancel(session.id);
        } catch (err) {
          stopRefocus.current = false;
          throw err;
        }
        setStopping(true);
      }),
    onDecline: (how?: 'decline' | 'cancel') => void modes.decline(how),
    onSend: (m: PromptMode) => void send(m),
    onSendWithoutCompacting: () => void send('send', false, undefined, false),
    onSendPress: pickers.wakeCommands,
  });

  return (
    <form
      ref={setFormEl}
      id={COMPOSER_FORM}
      // `data-draft` marks unsent work (text, picked files, uploads, a parked draft, ticked issues); an update waits while it is set.
      data-draft={
        text.trim() ||
        issues ||
        files.length ||
        attachments.uploads.length ||
        modes.parked?.text.trim() ||
        modes.parked?.files.length ||
        modes.parked?.uploads.length ||
        modes.picks.typed.some((t) => t.trim()) ||
        typedSecret.value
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
      onKeyDownCapture={modes.answerGuard}
      onKeyUpCapture={modes.answerGuard}
      {...attachments.dragProps}
    >
      {attachments.dragging > 0 && (!answering || answerImages) && (
        <DropOverlay note={attachments.gateNote || LIMITS_TEXT} />
      )}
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
      {pickers.trigger && (
        <InlinePicker
          id={LIST_ID}
          title={pickers.pickerTitle}
          items={pickers.items}
          highlighted={pickers.hi}
          loading={pickers.trigger.kind !== '@' ? pickers.commandsLoading : pickers.filesLoading}
          empty={pickers.pickerEmpty}
          note={pickers.pickerNote}
          onHighlight={pickers.setHighlight}
          onPick={pickers.pick}
          popupRef={pickers.popup}
        />
      )}
      {spec && shownSpec && (
        <SpecTopRow row={shownSpec} control={spec} answering={!!answering} disabled={!!busy || locked} />
      )}
      {modes.editing && (
        <EditStrip
          workdir={session.workdir}
          editing={modes.editing}
          preview={modes.shownPreview.preview}
          error={modes.shownPreview.error}
          mode={modes.editMode}
          onMode={modes.setEditMode}
          disabled={!!busy}
          note={modes.editNote}
        />
      )}
      {secret && answering && (
        <ComposerSecret
          key={secretId}
          interaction={answering.interaction}
          secret={secret}
          value={typedSecret.value}
          disabled={!!busy || locked}
          onChange={(value) => setTypedSecret({ id: secretId, value })}
        />
      )}
      {answering?.kind === 'question' && !secret && (
        // Answer mode (DESIGN.md Composer): the question is the composer's extension, above what answers it.
        // Choosing an option replaces a typed answer, as typing replaces the option.
        <ComposerQuestion
          interaction={answering.interaction}
          questions={answering.questions}
          tab={modes.tab}
          picks={modes.formPicks}
          seen={modes.seen}
          chosen={modes.staged}
          disabled={!!busy || locked}
          onChoose={(choices) => {
            modes.choose(choices);
            if (choices.length && asked?.custom && text) updateText('', 0);
          }}
          onTab={modes.openTab}
          onPicked={modes.picked}
          onConfirm={() => {
            if (!modes.confirm()) void modes.sendAnswer(cannotSubmit);
          }}
          onEnter={modes.enterAnswer}
        />
      )}
      {answering?.kind === 'question' &&
        modes.parked &&
        !modes.parked.id.startsWith('edit:') &&
        (modes.parked.text.trim() || modes.parked.files.length > 0 || modes.parked.uploads.length > 0) && (
          // The draft typed before the question came is kept for after it; it can wait in the queue instead.
          <div className="flex min-w-0 items-center gap-2 px-3.5 pt-1.5 text-caption text-muted">
            <span className="min-w-0 truncate" title={modes.parked.text}>
              Draft kept{modes.parked.text.trim() ? `: ${modes.parked.text.trim().split('\n')[0]}` : ''}
            </span>
            <Button
              size="xs"
              variant="secondary"
              className="shrink-0"
              loading={busy === 'queue'}
              disabled={!!busy || locked}
              onClick={() => void modes.queueParked()}
            >
              Queue it
            </Button>
          </div>
        )}
      {answering?.kind === 'plan' && (
        <ComposerPlan
          plan={answering.plan}
          sessionId={session.id}
          planVersion={session.plan_version}
          chosen={modes.staged}
          disabled={!!busy || locked}
          onChoose={(choices) => {
            modes.choose(choices);
            if (choices.length && text) updateText('', 0);
          }}
        />
      )}
      <ComposerNotices
        session={session}
        meta={meta}
        subagent={subagent}
        onThread={onThread}
        locked={locked}
        busy={busy}
        live={live}
        answering={!!answering}
        hasCmd={!!cmd}
        accountFix={accountFix}
        failureRecoveryLabel={failure?.recoveryLabel}
        resendable={resendable}
        budgetWarning={budgetWarning}
        atBudget={atBudget}
        last={last}
        error={error}
        notice={notice}
        commandBlocked={commandBlocked}
        shapedCommand={pickers.shapedCommand}
        commandsError={pickers.commandsError}
        steerUnavailable={steerUnavailable}
        settingsSteerReason={settingsSteerReason}
        steerBlocked={steerBlocked}
        selectionChanged={selectionChanged}
        onOpenUsage={() => {
          if (!tools.current?.open('usage')) setError('The usage control is unavailable now.');
        }}
        onRetryCommands={() => {
          pickers.setCommandVersion((v) => v + 1);
          pickers.setDismissed(null);
          textarea.current?.focus();
        }}
        onOpenAccount={() =>
          openAccount?.(failure?.recovery === 'providers' ? 'providers' : session.provider || 'copilot')
        }
        onResend={resend}
        onCommandOutput={!!onCommandOutput}
        announced={announced}
        commandResult={commandResult}
        onDismissResult={() => dismissResult()}
        onPickCommandOption={(command, choiceName) => {
          const next = `/${command} ${choiceName} `;
          updateText(next, next.length);
          pendingCaretRef.current = next.length;
          dismissResult();
          textarea.current?.focus();
        }}
      />
      <ComposerQueue
        session={session}
        meta={meta}
        queue={queue}
        subagent={!!subagent}
        busy={busy}
        locked={locked}
        action={action}
      />
      {(riskConfirm.target || riskConfirm.props.open) && (
        <AlertDialog
          {...riskConfirm.props}
          title="Switch to Allow all with Autopilot?"
          description="The agent will approve eligible permission requests and continue across turns. Spending limits and required confirmations still apply."
          confirmLabel="Switch"
          onConfirm={() => {
            const run = riskConfirm.target?.run;
            riskConfirm.close();
            run?.();
          }}
        />
      )}
      {(attachments.uploads.length > 0 || files.length > 0) && (
        <div className="flex flex-wrap items-center gap-1.5 px-3.5 pt-3">
          {attachments.uploads.map((u) => (
            <UploadChip
              key={u.key}
              item={u}
              onRemove={() => attachments.removeUpload(u.key)}
              onKeepText={u.text === undefined ? undefined : () => attachments.keepAsText(u, updateText)}
            />
          ))}
          {files.map((f) => (
            <FileRefChip key={f} path={f} onRemove={() => pickers.removeFile(f)} />
          ))}
        </div>
      )}

      {/* A question, a plan or a secret: its text field and its buttons share one row (the answer row). */}
      <div className={cn(answering && 'flex min-w-0 flex-wrap items-end gap-x-2 gap-y-1 pr-2 pb-2')}>
        {!settledRow && !secret && (
          <>
            <label className="sr-only" htmlFor="composer-text">
              {answering ? 'Your answer' : 'Message'}
            </label>
            <div className={cn('relative', answering && 'min-w-[min(100%,12rem)] flex-1')}>
              <UamMentions
                textarea={textarea}
                text={subagent ? '' : text}
                enabled={!busy && !locked}
                className={cn('px-3.5 text-chat text-ink max-sm:text-chat-lg', pad)}
              />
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
                onFocus={pickers.wakeCommands}
                onBlur={(e) => {
                  if (pickers.popup.current?.contains(e.relatedTarget as Node | null)) return;
                  if (pickers.triggerKey) pickers.setDismissed(pickers.triggerKey);
                }}
                onPaste={attachments.onPaste}
                disabled={!!busy || locked}
                {...pickers.combo}
                className={cn(
                  'relative max-h-[40dvh] min-h-11 in-data-keyboard:max-h-[calc(var(--app-height)*0.3)] w-full resize-none bg-transparent px-3.5 text-chat text-ink caret-ink outline-hidden [field-sizing:content] disabled:text-muted data-uam-marks:text-transparent forced-colors:data-uam-marks:text-[CanvasText] max-sm:text-chat-lg',
                  pad,
                  locked && 'min-h-0 h-2 pt-0',
                )}
              />
              {suggestion && <SuggestionGhost text={suggestion} onUse={takeSuggestion} />}
            </div>
          </>
        )}

        {/* One control row (DESIGN.md Composer): Attach, the model chip and the settings chip at left; the branch, Stop and
          Send at right. A settled or archived Thread has this row alone, 44px: its state and Reopen first. While a
          question, a plan or a secret waits, the row holds only its buttons, beside the answer's text field. */}
        <ComposerToolbar
          session={session}
          meta={meta}
          appSettings={appSettings}
          project={project}
          newTask={newTask}
          subagent={subagent}
          answering={answering}
          unopened={modes.unopened}
          editing={!!modes.editing}
          hasText={!!text.trim()}
          staged={modes.staged}
          cmdName={cmd?.name ?? ''}
          cmdArgs={!!cmd?.args}
          asideOK={pickers.asideOK}
          locked={locked}
          settledRow={settledRow}
          live={live}
          busy={busy}
          stopping={stopping}
          stopShown={stopShown}
          backgroundRunning={backgroundRunning}
          reopenBusy={!!taskActions.busy[session.id]}
          onReopen={toolbarHandlers.onReopen}
          fileInput={attachments.fileInput}
          answerImages={answerImages}
          attachReason={attachments.attachReason}
          gateNote={attachments.gateNote}
          onAddFiles={toolbarHandlers.onAddFiles}
          catalogPending={catalogPending}
          catalog={catalog}
          models={models}
          selectedModel={selectedModel}
          selection={selection}
          hiddenModel={hiddenModel}
          modelLabel={modelLabel}
          routed={routed}
          settingsLocked={settingsLocked}
          tools={tools}
          onSettings={toolbarHandlers.onSettings}
          onChooseAgent={toolbarHandlers.onChooseAgent}
          onChooseStyle={toolbarHandlers.onChooseStyle}
          onChooseSkills={toolbarHandlers.onChooseSkills}
          onChooseBudget={toolbarHandlers.onChooseBudget}
          mode={mode}
          modeUnknown={modeUnknown}
          autopilot={autopilot}
          autopilotOffered={autopilotOffered}
          executionReason={pickers.executionReason}
          commandsError={pickers.commandsError}
          onRetryCommands={toolbarHandlers.onRetryCommands}
          onExecutionOpenChange={setExecutionOpen}
          onChooseMode={toolbarHandlers.onChooseMode}
          onChooseExecution={toolbarHandlers.onChooseExecution}
          stopButton={stopButton}
          onStop={toolbarHandlers.onStop}
          onDecline={toolbarHandlers.onDecline}
          twoChoices={twoChoices}
          enter={enter}
          modified={modified}
          primary={primary}
          other={other}
          blocked={blocked}
          empty={empty}
          cannotSubmit={cannotSubmit}
          sendOff={sendOff}
          settingsSteerReason={settingsSteerReason}
          steerBlocked={steerBlocked}
          onSend={toolbarHandlers.onSend}
          compactOffered={compactOffered}
          onSendWithoutCompacting={toolbarHandlers.onSendWithoutCompacting}
          onSendPress={toolbarHandlers.onSendPress}
        />
      </div>
      {busy && busy !== 'settings' && <output className="sr-only">Updating {busy}…</output>}
    </form>
  );
}
