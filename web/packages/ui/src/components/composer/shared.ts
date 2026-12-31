import { ArrowUp, ListEnd, ShieldAlert, ShieldCheck, ShieldHalf, ShieldOff } from 'lucide-react';
import { type ReactNode } from 'react';
import { useApi } from '../../ApiContext';
import {
  describeError,
  isStatus,
  type Command,
  type Interaction,
  type Item,
  type Model,
  type PermissionMode,
  type PlanReview,
  type PromptMode,
  type Project,
  type Question,
  type QueuedPrompt,
  type SessionDetail,
  type SessionSummary,
  type SpecFeature,
  type SpecKitChoice,
  type Subagent,
  type TaskSettings,
  type ThreadPlace,
} from '../../api';
import { type Kind } from '../../lib/attachments';
import { isConstitution, splitSpecKit } from '../../lib/specKit';
import { peerText } from '../../lib/transcript';
import { sameData } from '../../lib/sameProps';
import type { WorkCounts, WorkSection } from '../StatusLine';
import type { LiveDock } from '../transcript/liveLine';
import { sameOutsideTranscript } from '../../state/same';
import { type Pending } from '../Attachments';
import { type CommandOutput } from '../../lib/commandOutput';
import { type Editing } from '../EditResend';

/** Why the send button and the execution mode wait while the Thread starts. */
export const WAIT_START = 'Wait for this thread to start.';
export const AFTER_SETUP = 'Sent after the setup (Enter)';

/** How freely the agent acts, from permissions and execution together (DESIGN.md Permissions and execution): safest to riskiest. */
export const RISKS = [
  { Icon: ShieldCheck, tone: 'text-success', text: 'Safest: asks before risky actions and waits for each message.' },
  {
    Icon: ShieldHalf,
    tone: 'text-warning',
    text: 'Keeps working between turns by itself, but still asks before risky actions.',
  },
  {
    Icon: ShieldOff,
    tone: 'text-attention',
    text: 'High risk. UAM approves eligible permission requests automatically.',
  },
  {
    Icon: ShieldAlert,
    tone: 'text-error',
    text: 'High risk. The agent automatically approves eligible requests and continues across turns.',
  },
] as const;

/** Assisted sits between Safe and Yolo: a reviewer model decides, so it is never shown as safest. */
export const ASSISTED_RISKS = [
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

export const PERMISSION_LABEL: Record<PermissionMode, string> = {
  safe: 'Safe',
  assisted: 'Assisted',
  yolo: 'Allow all',
};

/** A failed change left the mode unread: it is never shown as the old one. */
export const UNKNOWN_RISK = {
  Icon: ShieldAlert,
  tone: 'text-warning',
  text: 'The permission mode could not be confirmed. Nothing is allowed automatically until you choose a mode again.',
} as const;

/** What each permission lets through, wherever a mode is chosen; the guide says the rest (docs/guide/approvals-and-safety.md). */
export const MODE_TEXT = {
  safe: 'Asks before risky actions',
  assisted: 'A small model approves; the rest ask you',
  yolo: 'Approves by itself, within spending limits; in threads you start, the agent can also work in other projects and start threads',
} as const;

export function sizeLabel(id: string): string {
  if (id === 'long_context') return 'Long context';
  if (id === 'default') return 'Default';
  return id;
}

/** A context size in a sentence: "Long context" as it is, "Default context" and a raw id with "context" after it. */
export function sizeWords(id: string): string {
  const label = sizeLabel(id);
  return label.endsWith('context') ? label : `${label} context`;
}

/** Why effort or context size cannot be chosen for this model and provider; empty when they can. */
export function effortReason(model?: Model): string {
  return (model?.efforts?.length ?? 0) === 0 ? 'Model default.' : '';
}

export function contextReason(model: Model | undefined, supported: boolean): string {
  if (!supported) return 'Context size selection is unavailable for this provider.';
  return model?.context_sizes?.some((s) => s.id !== 'default') ? '' : 'Model default.';
}

/** Whether the owner queued it, so they can reword it: not another Thread's message, nor a turn uam queued itself (the service refuses those). */
export const ownQueued = (q: QueuedPrompt): boolean =>
  !q.from && !q.request_id.startsWith('uam-') && !isConstitution(q.text);

/** The owner's own words of a queued message: what its row shows and edits, without the part for Spec Kit. */
export const queuedWords = (q: QueuedPrompt): string => splitSpecKit(q.text)?.own ?? q.text;

/** Another Thread's message or reply that waits: from whom it is. */
export const queuedFrom = (from: NonNullable<QueuedPrompt['from']>): string =>
  `${from.reply ? 'Reply' : 'Message'} from ${from.from_name || 'New thread'}`;

/** A queued prompt's name: who another Thread's is from, then its text as its row shows it, or for one without text what it carries. */
export const queuedLabel = (q: QueuedPrompt): string =>
  (q.from ? `${queuedFrom(q.from)}: ${peerText(q.text)}` : queuedWords(q)) ||
  [...(q.attachments ?? []).map((a) => a.name), ...(q.files ?? [])].join(', ');

export const MAX_FILE_REFS = 20;
/** The composer's form: Try again on the new thread page sends it. */
export const COMPOSER_FORM = 'composer-form';
export const LIMITS_TEXT =
  'Images up to 3 MiB (larger ones are made smaller), any other file up to 10 MiB · 5 per message';
/** Typing pauses this long before the draft is written. */
export const DRAFT_DELAY = 250;
/** A touch screen: focusing the composer would raise the keyboard over the conversation (as App's select). */
export const COARSE = '(pointer: coarse)';
/** What the turn-time actions are called, on the Send button and in its menu. */
export const CHOICE_LABEL = { steer: 'Send now', queue: 'After this turn' } as const;
/** The Send button's glyph while a turn runs: up and away now, or onto the end of the waiting list (its strip's glyph). */
export const CHOICE_ICON = { steer: ArrowUp, queue: ListEnd } as const;
/** The key that does the action Enter does not while a turn runs. */
export const MODIFIED_KEY = navigator.platform.startsWith('Mac') ? '⌘+Enter' : 'Ctrl+Enter';

export const sentence = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/** A stored upload back as a done chip (a draft's, or a past prompt's); an image shows its stored copy. */
export const storedUpload = (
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

export interface Choice {
  value: string;
  label: ReactNode;
  icon?: ReactNode;
  description?: ReactNode;
  /** Its values in the picker's columns (a model's prices); null for one that is not known. */
  cells?: [string | null, string | null];
  disabled?: boolean;
  /** Choices with a group are listed after the others under its label, e.g. a custom model's provider. */
  group?: string;
}

/** A new Task's first message with the settings chosen for it; attachments are the files themselves, uploaded once the Task exists. */
export interface FirstMessage {
  /** `budget` and `autopilot` are the draft's Tools > Usage budget and Execution mode, set at the launch. */
  settings: TaskSettings & {
    agent?: string;
    output_style?: string;
    skills?: string[];
    budget?: { credits: number; quota_percent: number };
    autopilot?: boolean;
  };
  text: string;
  /** `/plan` typed as the first message: once the Thread exists its arguments go through the command, not as a prompt. */
  command?: { name: string; args: string };
  files: string[];
  uploads: { file: File; kind: Kind }[];
  /** Where the Thread runs, when not on the Project folder's current branch. */
  place?: ThreadPlace;
  /** The Thread it starts after; absent to start now. */
  startAfter?: string;
  /** The service puts Spec Kit in the Thread's folder first, and adds what to do to the message. */
  specKit?: SpecKitChoice;
}

/** A composer for a Task that does not exist yet: `send` creates it and delivers the message, and throws while nothing was created. */
export interface NewTask {
  projectId: string;
  /** The branch the `@` picker lists files from: a new worktree's base, whose files the Thread will hold. */
  filesBase?: string;
  /** No Project: there is no file for `@` to add. */
  noFiles?: boolean;
  /** False when nothing more is to be said here: the page names what did not start, and the draft stays. */
  send: (first: FirstMessage) => Promise<boolean>;
  /** How many open issues are ticked: Send starts a Thread from each, with the text as its instruction. */
  issues?: number;
  /** The message can be built with Spec Kit (Settings → Features, a project with Git). */
  specKit?: boolean;
  /** Leaves the draft for Home: Esc in an empty composer with no files. */
  onLeave?: () => void;
}

/** A new Task has no provider conversation yet, so no commands or skills; its execution mode is chosen in the draft and set at the launch. */
export const NO_COMMANDS: Command[] = [];

/**
 * A pending question or native plan review answered from the composer's isolated buffer. A question's form has one
 * or more questions; the composer shows one at a time, with a tab for each when there are several.
 */
export type Answering = ({ kind: 'question'; questions: Question[] } | { kind: 'plan'; plan: PlanReview }) & {
  interaction: Interaction;
  onAnswered: (i: Interaction) => void;
};

/** The password or token a command waits for (`ComposerSecret`), when that is what is asked. */
export const secretOf = (answering: Answering | null) =>
  answering?.kind === 'question' ? answering.interaction.secret : undefined;

/** The card that waits for the owner's browser (`ComposerBrowser`), which UAM itself asks for. */
export const asksBrowser = (answering: Answering | null) =>
  answering?.kind === 'question' && answering.interaction.id.startsWith('uam-browser-');

/** The question whether a command can run on the owner's computer (`ComposerComputer`), which UAM itself asks. */
export const asksComputer = (answering: Answering | null) =>
  answering?.kind === 'question' && answering.interaction.id.startsWith('uam-computer-');

/** Whether the composer shows a question with options or fields (`ComposerQuestion`), which has its own scroll area. */
export const asksOptions = (answering: Answering | null, secret: boolean) =>
  answering?.kind === 'question' && !secret && !asksBrowser(answering) && !asksComputer(answering);

/** No option chosen: one array, so nothing derived from it changes between renders. */
export const NO_CHOICES: string[] = [];
/** Why files cannot be added while a question waits: an answer is an option or typed text, nothing else. */
export const ANSWER_FIRST = 'Answer the question first.';
/** While a form card waits (a form with its own actions, or a question while a plan holds the composer): the card is where it is answered. */
export const CARD_FIRST = 'Answer in the card above';
/** Why other files are left out of an answer whose question takes images. */
export const IMAGES_ONLY = 'An answer takes images only.';

/** The Task the composer is for, and what is true of it now: what every part of the composer reads. */
export interface ComposerTask {
  session: SessionDetail;
  /** Set for a new Task's draft. */
  newTask?: NewTask;
  /** Set while a question or plan is answered from here. */
  answering: Answering | null;
  /** The subagent on screen: it takes no messages. */
  subagent?: Subagent;
  /** A turn runs. */
  live: boolean;
  /** The composer changes nothing: the Task is read-only, or a subagent is on screen. */
  locked: boolean;
  /**
   * The composer takes no message: the Task is archived, or a subagent is on screen. A settled one is `locked` but takes
   * one, which reopens it as it is sent.
   */
  shut: boolean;
  /** The Task is a copy from before a switch: the composer takes text, and sends nothing. */
  waiting: boolean;
}

/**
 * Text for the message box, one per press (`n`): the start of a reply ("Tell the agent why" after a Deny), or, with
 * `how`, text selected in a reply (QuoteBar), to quote in the message or to ask aside about, or text that goes after the
 * draft as it is (a command with its output).
 */
export interface Fill {
  text: string;
  n: number;
  how?: 'quote' | 'aside' | 'text';
}

export interface ComposerProps {
  session: SessionDetail;
  onRename: () => void;
  onSessionUpdate: (s: SessionSummary) => void;
  /** Set for a new Task: its settings are `session`'s, changed locally through `onSessionUpdate`. */
  newTask?: NewTask;
  /** What else is fixed at the start of a new Task, beside the model: where it runs, when it starts, and its agent. */
  startControls?: ReactNode;
  /** Set while a question is answered from here. */
  answering?: Answering | null;
  /** Shows a command's longer output in the Task's side panel; without it, the output stays under the composer. */
  onCommandOutput?: (output: CommandOutput) => void;
  /** Set while a past owner prompt is edited here, to rewind to before it and send the edit. */
  editing?: Editing | null;
  /** A subagent fills the Conversation pane: the composer stays, read-only, showing its settings; `onThread` goes back to write. */
  subagent?: Subagent;
  onThread?: () => void;
  /** The Thread's Project: with it, the branch sits on the control row, left of the actions. */
  project?: Project;
  /** A prompt the service accepted or queued, in the mode it went. */
  onSent?: (mode: PromptMode) => void;
  /** Text to put in the composer, each time `n` changes. */
  fill?: Fill;
  /** The Task is a copy from before a switch, its present state on the way: the composer takes text, and sends nothing. */
  waiting?: boolean;
  /** The feature the Thread builds with Spec Kit, when it has one. */
  spec?: SpecFeature | null;
  /** What the turn does now, for the live head of the field; absent for a new Task. */
  liveDock?: LiveDock;
  /** What the live head counts where the work column is not on screen. */
  counts?: WorkCounts;
  /** Opens the work column, or its sheet, at a section. */
  onOpenSection?: (section: WorkSection) => void;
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
export function sameComposerProps(a: ComposerProps, b: ComposerProps): boolean {
  if (
    a.onRename !== b.onRename ||
    a.onSessionUpdate !== b.onSessionUpdate ||
    a.newTask !== b.newTask ||
    a.startControls !== b.startControls ||
    a.answering !== b.answering ||
    a.onCommandOutput !== b.onCommandOutput ||
    a.editing !== b.editing ||
    a.subagent !== b.subagent ||
    a.onThread !== b.onThread ||
    a.project !== b.project ||
    a.onSent !== b.onSent ||
    a.fill !== b.fill ||
    a.spec !== b.spec ||
    a.waiting !== b.waiting ||
    a.liveDock !== b.liveDock ||
    a.onOpenSection !== b.onOpenSection ||
    !sameData(a.counts, b.counts)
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

/** The service's refusal of a send at the Thread's budget (budget.go errBudgetReached). */
export const BUDGET_REACHED = 'budget_reached';

/** Why a subagent's model and effort cannot change. */
export const SPAWNED = 'Set when the thread spawned it; a subagent cannot change it.';

/** Answered from another tab or withdrawn: the card's wording, as a note rather than an error. */
export function reportRespondError(
  e: unknown,
  setNotice: (value: string | null) => void,
  setError: (value: string | null) => void,
) {
  if (isStatus(e, 409)) setNotice('This request was already answered elsewhere.');
  else if (isStatus(e, 410)) setNotice('This request expired before it was answered.');
  else setError(describeError(e));
}
