import { DirectoryAccess } from './DirectoryAccess';
import { useApi } from '../ApiContext';
import { Tabs } from '@base-ui/react/tabs';
import {
  Check,
  ChevronDown,
  Circle,
  MessageCircleQuestion,
  Shield,
  Sparkles,
  ShieldCheck,
  ShieldQuestion,
  ShieldX,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react';
import {
  useCallback,
  lazy,
  Suspense,
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type SubmitEvent,
} from 'react';
import {
  describeError,
  isStatus,
  modelDisplayName,
  type Answer,
  type Interaction,
  type Meta,
  type Option,
  type PlanReview,
  type Question,
  type SessionDetail,
} from '../api';
import { cn } from '../lib/cn';
import { answered, choiceParts, fieldHint, type QuestionPick } from '../lib/answer';
import { subagentName } from '../lib/subagents';
import { hintPath } from '../lib/fileReferences';
import { useArrivalGuard } from '../lib/arrivalGuard';
import { shellRisk } from '../lib/shellRisk';
import { approvalMark, rememberFormAnswers } from '../lib/transcript';
import { Markdown, Note, Summary, useApp, useScrolled } from './common';
import { Button, rowClass } from './ui/button';
import { Checkbox, Radio, RadioGroup } from './ui/checkbox';
import { Chip } from './ui/chip';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';
import { Tip } from './ui/tooltip';
import { PLAN_ACTION_LABEL, ReadPlan } from './Plan';
import { ToolText, UamMark, uamText } from './ui/uam';
import { CodeText } from './transcript/question';
import { SubagentTag, useScope } from './Subagents';

/** A touch screen, where focusing a field would raise the keyboard over the conversation. */
const COARSE = '(pointer: coarse)';

const InlinePatch = lazy(() => import('./changes/fileView').then((m) => ({ default: m.InlinePatch })));

/** A write request's detail is the path, a blank line and the CLI's git patch (CLI 1.0.113 starts it with a blank line of its own): those two parts, or null for any other detail. */
function writePatch(detail?: string): { path: string; patch: string } | null {
  const cut = detail?.indexOf('\n\n') ?? -1;
  const patch = !detail || cut < 0 ? '' : detail.slice(cut + 2).replace(/^\n+/, '');
  if (!detail || !patch.startsWith('diff --git ')) return null;
  return { path: detail.slice(0, cut), patch };
}

/**
 * A decided request that no tool row claims: one quiet row of the tool rows' kind, in its
 * turn at its time. The title, the first line of the request, and the outcome word; the
 * full resolution in the tooltip and the accessible name.
 */
/** The shield for a decided permission: crossed when denied, plain when it lapsed, checked otherwise. */
export const APPROVAL_ICONS: Record<'ok' | 'denied' | 'gone', LucideIcon> = {
  ok: ShieldCheck,
  denied: ShieldX,
  gone: Shield,
};

// Managed requests omit the automatic approval flag. Only known one-time choices can be primary.
function oneTimeOption(options: readonly Option[]): Option | undefined {
  return (
    options.find((o) => !o.reject && o.allow_once) ??
    options.find((o) => !o.reject && !o.hint && (o.id === 'approve_once' || o.id === 'once'))
  );
}

/** Keep the one-time choice last regardless of provider order. Risky requests have no primary action. */
export function permissionButtons(
  options: readonly Option[],
  risky: boolean,
): { option: Option; variant: 'primary' | 'warning' | 'secondary' }[] {
  const once = oneTimeOption(options);
  const ordered = [
    ...options.filter((o) => o.reject),
    ...options.filter((o) => !o.reject && o.hint && o !== once),
    ...options.filter((o) => !o.reject && !o.hint && o !== once),
    ...(once ? [once] : []),
  ];
  return ordered.map((option) => ({
    option,
    variant: option.reject
      ? 'secondary'
      : option.hint && option !== once
        ? 'warning'
        : option === once && !risky
          ? 'primary'
          : 'secondary',
  }));
}

/** Why an assisted Task still asks: the reviewer's outcome, in words. */
const REVIEW_TEXT: Record<string, string> = {
  approve: 'approved it',
  requireApproval: 'asks for your decision',
  excluded: 'did not review it',
  error: 'could not review it',
};
function assistedNote(review: NonNullable<Interaction['assisted']>, meta: Meta | null): string {
  const outcome = REVIEW_TEXT[review.recommendation] ?? 'did not approve it';
  return `Assisted review${review.model ? ` (${modelDisplayName(meta, review.model)})` : ''} ${outcome}${review.reason ? `: ${review.reason}` : '.'}`;
}

export function DecidedRow({ interaction, className }: Readonly<{ interaction: Interaction; className?: string }>) {
  const { word, full, tone } = approvalMark(interaction);
  const Icon = interaction.kind === 'question' ? MessageCircleQuestion : APPROVAL_ICONS[tone];
  const detail = interaction.detail
    ?.split('\n')
    .map((l) => l.trim())
    .find(Boolean);
  return (
    <div className={cn('flex h-6 items-center gap-2 rounded-sm pl-1 text-code-sm text-muted', className)} title={full}>
      <span className="flex size-4 shrink-0 items-center justify-center">
        <Icon aria-hidden="true" className="size-3.5 text-faint" strokeWidth={2} />
      </span>
      <span className="shrink-0 text-ui text-body">
        {interaction.kind === 'permission' ? <ToolText text={interaction.title} /> : uamText(interaction.title)}
      </span>
      {detail && (
        <span className="min-w-0 truncate font-mono" title={detail}>
          {detail}
        </span>
      )}
      <span className="ml-auto shrink-0 pr-1 text-caption">{word}</span>
      <span className="sr-only">: {full}</span>
    </div>
  );
}

/**
 * Permission or question card. The first answer from any tab wins: a 409 means someone
 * else answered, a 410 means the provider withdrew the request. While pending the title
 * carries the request's glyph in `attention`; that is the only orange on the card. A question with one
 * question is not a card: it is the composer's extension (`ComposerQuestion`).
 */
export function InteractionCard({
  session,
  interaction,
  onUpdate,
  active = true,
}: Readonly<{
  session: SessionDetail;
  interaction: Interaction;
  onUpdate: (i: Interaction) => void;
  active?: boolean;
}>) {
  const { meta } = useApp();
  const api = useApi();
  /** The action in flight: a permission option's id, `answer`, `decline` or `cancel`. */
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const inFlight = useRef(false);
  const titleId = useId();
  // A card that just appeared takes no Enter or Space: the key was pressed before it could be read.
  const guard = useArrivalGuard(interaction.id);
  const pending = interaction.state === 'pending';
  const permission = interaction.kind === 'permission';
  const permitted = permission ? session.capabilities.permissions : session.capabilities.questions;
  const Icon = permission ? ShieldQuestion : MessageCircleQuestion;
  const elicitation = interaction.elicitation;
  // A link is shown for the user to open; only an https one, as the service sends it.
  const link = elicitation?.mode === 'url' && elicitation.url?.startsWith('https://') ? elicitation.url : undefined;
  // A write shows its change as the Changes diff: the path once, as its caption, and no git headers.
  const write = permission ? writePatch(interaction.detail) : null;
  // A path in the Thread's folder reads relative to it.
  const inFolder = (path: string) =>
    [session.workdir, session.real_workdir].map((root) => root && hintPath(path, root)).find(Boolean) ?? path;
  const detail =
    permission && interaction.title === 'Read file' && interaction.detail
      ? inFolder(interaction.detail)
      : interaction.detail;

  async function respond(answer: Answer, action: string) {
    // The closing animation keeps a copy of the pending card. A key already in flight must not answer it.
    if (!active) return;
    // One decision per request: a second press that lands before the first one's render (a double click) is dropped.
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(action);
    setNote(null);
    try {
      const next = await api.respond(session.id, interaction.id, answer);
      rememberFormAnswers(interaction, answer.answers);
      onUpdate(next);
    } catch (e) {
      if (isStatus(e, 409)) setNote('This request was already answered elsewhere.');
      else if (isStatus(e, 410)) setNote('This request expired before it was answered.');
      else setNote(describeError(e));
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }

  // A question with options is uam's own form (`uam_form`): they are its actions.
  const actions = permission ? [] : (interaction.options ?? []);
  // A path request a shell command raised lists the paths, a blank line, then the command (permission.go);
  // only the command is checked, since its paths are outside the project by definition.
  const command =
    interaction.title === 'Run shell command'
      ? interaction.detail
      : interaction.title === 'Access paths outside the workspace'
        ? interaction.detail?.split('\n\n').slice(1).join('\n\n')
        : '';
  const risk =
    permission && command
      ? shellRisk(
          command,
          [session.workdir, session.real_workdir].filter((r): r is string => !!r),
        )
      : '';
  // Footer order: Deny at the left, a wider grant next, Allow once last as the primary (see permissionButtons).
  const buttons = permission ? permissionButtons(interaction.options ?? [], !!risk) : [];
  const once = permission ? oneTimeOption(interaction.options ?? []) : undefined;
  const wider = buttons.filter((b) => b.variant === 'warning').map((b) => b.option);

  // Decided requests live in the transcript, on their tool row or as a quiet row of their own.
  if (!pending) return <DecidedRow interaction={interaction} />;

  return (
    <section
      className={cn(
        'min-w-0 rounded-sm border border-hairline-strong bg-raised px-4 py-3 [overflow-wrap:anywhere] animate-rise',
        // A permission spans the column, so every card puts Deny and the allow options in the same places.
        permission ? 'w-full' : 'w-fit max-w-full',
      )}
      role="group"
      aria-labelledby={titleId}
      onKeyDownCapture={guard}
      onKeyUpCapture={guard}
    >
      <h3 id={titleId} className="flex items-start gap-2 text-title text-ink">
        {interaction.kind === 'question' &&
        (interaction.id.startsWith('uam-confirm-') || interaction.id.startsWith('uam-approval-')) ? (
          <UamMark className="mt-0.5 size-4" />
        ) : (
          <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-attention" />
        )}
        <span>
          {interaction.kind === 'permission' ? <ToolText text={interaction.title} /> : uamText(interaction.title)}
        </span>
      </h3>
      {!permission && interaction.agent_id && <AskedBy agentId={interaction.agent_id} className="mt-1" />}
      {interaction.kind === 'question' && interaction.id.startsWith('uam-approval-') ? (
        <ApprovalDetails detail={interaction.detail} />
      ) : write ? (
        <div role="region" aria-label="Proposed change" className="mt-2 overflow-x-auto rounded-sm bg-sunken">
          {/^@@ /m.test(write.patch) ? (
            <Suspense
              fallback={
                <p role="status" className="p-2 text-caption text-muted">
                  Loading the diff viewer…
                </p>
              }
            >
              <InlinePatch path={inFolder(write.path)} text={write.patch} />
            </Suspense>
          ) : (
            <p className="px-3 py-2 text-caption text-muted">
              <span className="font-mono text-ink">{inFolder(write.path)}</span>: no text change to show.
            </p>
          )}
        </div>
      ) : interaction.detail && actions.length > 0 ? (
        // A form's body is the agent's plain text, never markdown.
        <p className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere] text-ui text-body">{interaction.detail}</p>
      ) : (
        detail && (
          <pre
            translate="no"
            className="mt-2 overflow-x-auto whitespace-pre-wrap rounded-sm bg-sunken px-3 py-2 font-mono text-code-sm text-ink"
          >
            {/* A permission's lines wrap at spaces only: a break after a hyphen ("rm -" / "f") would misstate what is allowed. A word wider than the card scrolls. */}
            {permission
              ? detail.split(/(\s+)/).map((part, i) =>
                  i % 2 || !part ? (
                    part
                  ) : (
                    <span key={i} className="whitespace-nowrap">
                      {part}
                    </span>
                  ),
                )
              : detail}
          </pre>
        )
      )}
      {permission && interaction.intention && (
        <p className="mt-1 [overflow-wrap:anywhere] text-caption text-muted">{interaction.intention}</p>
      )}
      {risk && (
        <p className="mt-1 flex items-center gap-1.5 text-caption text-warning">
          <TriangleAlert aria-hidden="true" className="size-3.5 shrink-0" />
          {risk}
        </p>
      )}
      {link && (
        <div className="mt-2 text-ui">
          <a
            href={link}
            target="_blank"
            rel="noopener noreferrer"
            className="break-all text-link underline underline-offset-2"
          >
            {link}
          </a>
          <p className="mt-1 text-caption text-muted">
            UAM does not open this link. Open it yourself, then choose Done.
          </p>
        </div>
      )}
      {permission ? (
        <>
          {interaction.assisted && <Note className="mt-2">{assistedNote(interaction.assisted, meta)}</Note>}
          {interaction.hold && <Note className="mt-2">{interaction.hold}</Note>}
          {!permitted && <Note className="mt-2">This agent does not take decisions from here.</Note>}
          {permitted && wider.length > 0 && (
            // Keep the scope visible even when a risky request gives all actions equal weight.
            <div className="mt-2 flex flex-col gap-0.5 text-caption text-muted">
              {once && <p>{once.label} applies to this request only.</p>}
              {wider.map((o) => (
                <p key={o.id}>
                  <span className="font-medium text-warning">{o.label}</span>: {o.hint}
                </p>
              ))}
            </div>
          )}
          {permitted && session.capabilities.directory_grants && interaction.path_access && once?.allow_once && (
            <DirectoryAccess key={session.id} id={session.id} collapsed pending />
          )}
          {permitted && buttons.length > 0 && (
            <div className="mt-3 flex flex-wrap justify-end gap-2 max-sm:[&>button]:flex-1">
              {buttons.map(({ option: o, variant }) => {
                const button = (
                  <Button
                    key={o.id}
                    variant={risk && variant === 'warning' ? 'secondary' : variant}
                    className={o.reject ? 'sm:mr-auto' : undefined}
                    loading={busy === o.id}
                    disabled={!!busy}
                    onClick={() => respond({ decision: o.id }, o.id)}
                  >
                    {o.label}
                  </Button>
                );
                return o.hint ? (
                  <Tip key={o.id} label={o.hint}>
                    {button}
                  </Tip>
                ) : (
                  button
                );
              })}
            </div>
          )}
        </>
      ) : actions.length > 0 ? (
        <ActionForm
          questions={interaction.questions ?? []}
          actions={actions}
          disabled={!permitted}
          sending={busy}
          onSubmit={(decision, answers) => respond({ decision, answers }, decision)}
          onDismiss={() => respond({ cancel: true }, 'cancel')}
        />
      ) : (
        <QuestionForm
          interactionId={interaction.id}
          questions={interaction.questions ?? []}
          disabled={!permitted}
          sending={busy === 'answer' || busy === 'decline' || busy === 'cancel' ? busy : null}
          submitLabel={elicitation?.mode === 'url' ? 'Done' : 'Answer'}
          onSubmit={(answers) => respond({ answers }, 'answer')}
          onDecline={() => respond({ reject: true }, 'decline')}
          onCancel={elicitation ? () => respond({ cancel: true }, 'cancel') : undefined}
          agentChoices={!!elicitation && elicitation.mode === 'form' && !elicitation.source}
        />
      )}
      {!permission && !permitted && <Note className="mt-2">This agent does not take answers from here.</Note>}
      {note && (
        <Note tone="warn" role="alert" className="mt-2">
          {note}
        </Note>
      )}
    </section>
  );
}

/** Enter in a radio submits its form through the form's default button, as a native radio does; Base UI's takes the key. */
function submitOnEnter(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== 'Enter') return;
  const form = event.currentTarget.closest('form');
  const button = form?.querySelector<HTMLButtonElement>('[type="submit"]');
  if (button) button.click();
  else form?.requestSubmit();
}

/**
 * The fieldset around a question's ChoiceRows. With one answer it is their RadioGroup too, which reports the choice
 * (`onPick`); it keeps a fieldset's `group` role. Base UI controls ignore a fieldset's `disabled`, so each row takes it.
 */
function ChoiceSet({
  multiple,
  name,
  value,
  onPick,
  disabled,
  ...props
}: Pick<ComponentProps<'fieldset'>, 'className' | 'children' | 'disabled' | 'aria-labelledby' | 'aria-describedby'> & {
  onKeyDownCapture?: (event: KeyboardEvent<HTMLElement>) => void;
  'data-field'?: number;
  multiple: boolean;
  name: string;
  value: string | undefined;
  onPick: (choice: string) => void;
}) {
  if (multiple) return <fieldset disabled={disabled} {...props} />;
  return (
    <RadioGroup
      render={<fieldset disabled={disabled} />}
      role="group"
      name={name}
      value={value ?? ''}
      disabled={disabled}
      onValueChange={(v) => onPick(v as string)}
      {...props}
    />
  );
}

/**
 * One choice as a selectable row inside a ChoiceSet: a radio (`value`, the choice unless given) or a checkbox per
 * `multiple`, 44px on a coarse pointer. A checkbox toggles through `onToggle`; a radio turns on through its set. A
 * click only chooses. On the composer a radio row also reports a pointer's press (`onPress`) and a double click
 * (`onConfirm`), which confirms the choice as Answer does (owner, 2026-12-17).
 */
function ChoiceRow({
  name,
  choice,
  value = choice,
  multiple,
  on,
  describedBy,
  disabled,
  code = false,
  compact = false,
  onToggle,
  onPress,
  onConfirm,
  ignoreClick,
}: Readonly<{
  name: string;
  choice: string;
  value?: string;
  multiple: boolean;
  on: boolean;
  describedBy?: string;
  disabled?: boolean;
  /** The agent's Markdown choice (a question's, not a form's plain text): its `inline code` shows as code. */
  code?: boolean;
  /** The composer's row: the label and its effect on one line, "Recommended" and "Destructive" in the effect's words. */
  compact?: boolean;
  onToggle?: () => void;
  /** A pointer's click on a radio row (never a key's). */
  onPress?: () => void;
  onConfirm?: () => void;
  /** While true, a pointer's click chooses nothing; keys still choose. */
  ignoreClick?: () => boolean;
}>) {
  const control = { 'aria-label': choice, 'aria-describedby': describedBy };
  const confirms = !multiple && !disabled && !!onConfirm;
  // An agent's choice reads as its label, what the agent recommends and what destroys something marked, and what picking it changes.
  const parts = code ? choiceParts(choice) : null;
  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/click-events-have-key-events -- The row is its radio's label: a click on it chooses, as Space does, and a double click confirms, as Enter does; its radio takes the keys.
    <label
      data-selected={on || undefined}
      data-disabled={disabled || undefined}
      className={cn(
        rowClass,
        'min-h-8 cursor-pointer py-0 pointer-coarse:min-h-11 data-disabled:pointer-events-none',
        compact && 'items-start data-selected:shadow-none',
      )}
      onClickCapture={
        ignoreClick
          ? (e) => {
              // A key's click (Space, an arrow) has no count: only a pointer's is ignored.
              if (e.detail === 0 || !ignoreClick()) return;
              e.preventDefault();
              e.stopPropagation();
            }
          : undefined
      }
      onClick={confirms && onPress ? (e) => e.detail === 1 && onPress() : undefined}
      // A double click confirms; its second press selects no words.
      onMouseDown={confirms ? (e) => e.detail > 1 && e.preventDefault() : undefined}
      onDoubleClick={confirms ? onConfirm : undefined}
    >
      <span className={cn('flex shrink-0 items-center', compact && 'h-7.5 pointer-coarse:h-11')}>
        {multiple ? (
          <Checkbox name={name} checked={on} disabled={disabled} onCheckedChange={onToggle} {...control} />
        ) : (
          <Radio value={value} onKeyDown={submitOnEnter} {...control} />
        )}
      </span>
      {parts && compact ? (
        // One line that wraps only when it must: the label, then what picking it does in muted words.
        <span className="min-w-0 flex-1 py-1.5 [overflow-wrap:anywhere] pointer-coarse:py-3">
          <span className={cn('text-ink', parts.destructive && 'text-warning')}>
            <CodeText text={parts.label} />
          </span>
          {(parts.recommended || parts.destructive || parts.consequence) && (
            <span className="ml-2 text-caption text-muted">
              {parts.destructive && <span className="text-warning">Destructive. </span>}
              {parts.recommended && (parts.consequence ? 'Recommended. ' : 'Recommended')}
              {parts.consequence && <CodeText text={parts.consequence} />}
            </span>
          )}
        </span>
      ) : parts ? (
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 py-1">
          <span className={cn(parts.destructive && 'text-warning')}>
            <CodeText text={parts.label} />
          </span>
          {parts.recommended && (
            <Chip tone="success" fill="well" className="self-center">
              <Sparkles aria-hidden="true" className="size-3" />
              Recommended
            </Chip>
          )}
          {parts.destructive && (
            <Chip tone="warning" fill="well" className="self-center">
              <TriangleAlert aria-hidden="true" className="size-3" />
              Destructive
            </Chip>
          )}
          {parts.consequence && (
            <span className="text-caption text-muted">
              <CodeText text={parts.consequence} />
            </span>
          )}
        </span>
      ) : (
        <span className={cn('min-w-0 flex-1', compact && 'py-1.5 pointer-coarse:py-3')}>{choice}</span>
      )}
    </label>
  );
}

/** The subagent that asks, as its row names it: its dot and its name. */
function AskedBy({ agentId, className }: Readonly<{ agentId: string; className?: string }>) {
  const agent = useScope((d) => d.subagents.find((s) => s.id === agentId));
  return (
    <span className={cn('flex min-w-0 items-center gap-1 text-caption text-muted', className)}>
      Asked by
      <SubagentTag
        id={agentId}
        name={agent ? subagentName(agent) : 'a subagent'}
        still
        className="min-w-0 truncate text-accent"
      />
    </span>
  );
}

/** After another question of a form opens, clicks wait this long: a late second click of a double click lands on nothing. */
export const LATE_CLICK_MS = 300;

/**
 * A pending request's questions as the composer's extension (DESIGN.md Composer, answer mode): who asks and how
 * to choose, the question as markdown and its choices as rows that choose the answer in place. A form of several
 * questions shows one at a time, with a tab for each that says whether it is answered (owner, 2026-12-17). The text,
 * the files, Decline and Answer are the composer's. A long question or many options scroll inside a capped box, so
 * the surface never outgrows the pane.
 */
export function ComposerQuestion({
  interaction,
  questions,
  tab,
  picks,
  seen,
  chosen,
  disabled,
  onChoose,
  onTab,
  onPicked,
  onConfirm,
  onEnter,
}: Readonly<{
  interaction: Interaction;
  questions: Question[];
  /** The open question. */
  tab: number;
  /** What each question holds now. */
  picks: QuestionPick[];
  /** The questions the owner has opened. */
  seen: readonly boolean[];
  /** The open question's picked options. */
  chosen: string[];
  disabled: boolean;
  onChoose: (choices: string[]) => void;
  onTab: (i: number) => void;
  /** A pointer pressed a single-choice option. */
  onPicked: () => void;
  /** A double click confirmed a single-choice option. */
  onConfirm: () => void;
  /** Enter on an option, `held` when the key repeats: true when it opened another question instead of sending. */
  onEnter: (held: boolean) => boolean;
}>) {
  const labelId = useId();
  const interactionId = interaction.id;
  const question = questions[tab] ?? questions[0];
  const several = questions.length > 1;
  const hint = fieldHint(question.field);
  // A server's form or a link names who sent it. Copilot's own ask_user form (no source) reads as
  // a legacy question: its message (the reason) and its field's question as one Markdown text.
  const fromLine =
    !!interaction.elicitation && (!!interaction.elicitation.source || interaction.elicitation.mode === 'url');
  const agentForm = !!interaction.elicitation && !fromLine;
  const reason = interaction.detail?.trim() ?? '';
  const text = agentForm && !several && reason ? `${reason} ${question.text}` : question.text;
  // `more`: the list's end is below the box's foot.
  const [more, end] = useScrolled();
  // A question whose tab already reads as its words, whole, does not say them again under the tabs.
  const [tabWhole, setTabWhole] = useState(false);
  const measureTab = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    const read = () => setTabWhole(el.scrollWidth <= el.clientWidth);
    read();
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const saidByTab = several && tabWhole && (question.header || question.text) === question.text;
  const anyThatApply = question.multiple && (!question.field || agentForm);
  const aside = interaction.agent_id || anyThatApply || hint;
  const marks = questions.map((q, i) =>
    answered(q, picks[i]) ? (seen[i] ? 'answered' : 'recommended') : ('empty' as const),
  );
  // A press is a pointer's, not a key's: only a pointer's pick moves on to the next question.
  const openedAt = useRef({ tab, at: -Infinity });
  useEffect(() => {
    if (openedAt.current.tab !== tab) openedAt.current = { tab, at: performance.now() };
  }, [tab]);
  // When a click was ignored: the click after it would end a double click the owner never made.
  const ignoredAt = useRef(-Infinity);
  const tooSoon = () => {
    const soon = several && performance.now() - openedAt.current.at < LATE_CLICK_MS;
    if (soon) ignoredAt.current = performance.now();
    return soon;
  };
  const afterIgnored = () => performance.now() - ignoredAt.current < LATE_CLICK_MS * 2;
  // One choice: a click chooses it. Several: clicks toggle. Answer (or Enter) sends either way.
  function toggle(choice: string) {
    if (question.multiple) onChoose(chosen.includes(choice) ? chosen.filter((c) => c !== choice) : [...chosen, choice]);
    else if (!chosen.includes(choice)) onChoose([choice]);
  }
  const body = (
    <>
      {/* The header and the Thread row say Needs answer; the card says only who asks and how to choose. */}
      {aside && (
        <div className="flex shrink-0 items-center gap-2">
          {interaction.agent_id && <AskedBy agentId={interaction.agent_id} />}
          {anyThatApply && <span className="text-caption text-muted">Choose any that apply</span>}
          {hint && <span className="text-caption text-muted">{hint}</span>}
        </div>
      )}
      {/* While options are below the box's foot, a fade sits on it: the list scrolls. */}
      <div className="relative flex min-h-0 flex-col">
        <div key={tab} className="min-h-0 overflow-x-hidden overflow-y-auto">
          {!several && interaction.elicitation && !agentForm && (fromLine || reason) && (
            // A form's own words, as sent: plain text, never markdown links. Copilot's own
            // ask_user form (no source) reads as a question, without a "from" line.
            <div className="mb-1.5 text-ui">
              {fromLine && <span className="block text-caption text-muted">{interaction.title}</span>}
              {reason && <p className="whitespace-pre-wrap [overflow-wrap:anywhere] text-ink">{interaction.detail}</p>}
            </div>
          )}
          <div id={labelId} className={cn('text-title text-ink', saidByTab && 'sr-only')}>
            {/* A form's tabs name each question: the title shows once. */}
            {question.header && !several && (
              <span className="mb-0.5 block text-caption font-normal text-muted">{question.header}</span>
            )}
            {interactionId.startsWith('uam-approval-') ? (
              <>
                <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</p>
                <ApprovalDetails detail={interaction.detail} />
              </>
            ) : (
              <Markdown uam text={text} />
            )}
          </div>
          {(question.choices?.length ?? 0) > 0 && (
            <ChoiceSet
              multiple={!!question.multiple}
              name={`q-${interactionId}-${tab}`}
              value={chosen[0]}
              onPick={toggle}
              aria-labelledby={labelId}
              className="mt-1 flex min-w-0 flex-col"
              disabled={disabled}
              onKeyDownCapture={(e) => {
                if (e.key !== 'Enter' || !onEnter(e.repeat)) return;
                e.preventDefault();
                e.stopPropagation();
              }}
            >
              {question.choices!.map((c) => (
                <ChoiceRow
                  key={c}
                  name={`q-${interactionId}-${tab}`}
                  choice={c}
                  multiple={!!question.multiple}
                  on={chosen.includes(c)}
                  disabled={disabled}
                  code
                  compact
                  onToggle={() => toggle(c)}
                  ignoreClick={several ? tooSoon : undefined}
                  onPress={onPicked}
                  onConfirm={() => {
                    // A double click confirms the option its first click chose; anything else was no double click.
                    if (afterIgnored() || !chosen.includes(c)) return;
                    onConfirm();
                  }}
                />
              ))}
            </ChoiceSet>
          )}
          <div ref={end} aria-hidden="true" className="-mt-px h-px" />
        </div>
        {more && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 flex h-6 items-end justify-end bg-linear-to-t from-raised text-caption text-muted"
          >
            <span className="flex items-center gap-0.5 bg-raised pl-1">
              More below
              <ChevronDown className="size-3.5" />
            </span>
          </div>
        )}
      </div>
    </>
  );
  // The block takes the height its question needs up to 22rem (or 40% of a tall window), as long as the header, the
  // answer row and a few lines of the conversation keep theirs: the options scroll inside it. On a phone the block and
  // the answer row take half of the screen.
  const block =
    'flex min-h-0 flex-col gap-1.5 px-3.5 pt-3 max-h-[max(40dvh-3.5rem,min(22rem,75dvh-7rem))] max-sm:max-h-[calc(50dvh-3.5rem)]';
  if (!several) return <div className={block}>{body}</div>;
  const done = marks.filter((m) => m === 'answered').length;
  return (
    <div className={block}>
      {(fromLine || reason) && (
        <div className="max-h-[min(6rem,12dvh)] shrink-0 overflow-y-auto text-ui text-ink">
          {fromLine && <span className="block text-caption text-muted">{interaction.title}</span>}
          {reason &&
            (agentForm ? (
              <Markdown uam text={reason} />
            ) : (
              <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{interaction.detail}</p>
            ))}
        </div>
      )}
      <Tabs.Root
        value={tab}
        onValueChange={(v) => onTab(v as number)}
        className="flex min-h-0 min-w-0 flex-col gap-1.5"
      >
        <div className="flex min-w-0 shrink-0 items-center gap-2 border-b border-hairline">
          <Tabs.List
            activateOnFocus
            loopFocus
            aria-label="Questions"
            className="-mb-px flex min-w-0 flex-1 gap-0.5 overflow-x-auto"
          >
            {questions.map((q, i) => {
              const label = q.header || q.text;
              const mark = marks[i];
              const Mark = mark === 'answered' ? Check : mark === 'recommended' ? Sparkles : Circle;
              return (
                <Tabs.Tab
                  key={i}
                  value={i}
                  title={label}
                  disabled={disabled}
                  className="flex h-7 max-w-[16rem] min-w-0 items-center gap-1 border-b-2 border-transparent px-2 text-ui whitespace-nowrap text-muted hover:text-ink focus-visible:-outline-offset-2 data-active:border-ink data-active:text-ink pointer-coarse:h-11"
                >
                  <Mark
                    aria-hidden="true"
                    className={cn(
                      'shrink-0',
                      mark === 'empty' ? 'size-2.5 text-faint' : 'size-3.5',
                      mark === 'answered' && 'text-success',
                      mark === 'recommended' && 'text-muted',
                    )}
                  />
                  <span ref={i === tab ? measureTab : undefined} className="min-w-0 truncate">
                    {label}
                  </span>
                  <span className="sr-only">
                    {mark === 'answered'
                      ? ', answered'
                      : mark === 'recommended'
                        ? ', Recommended picked'
                        : ', not answered'}
                  </span>
                </Tabs.Tab>
              );
            })}
          </Tabs.List>
          <span className="shrink-0 pb-1 text-caption text-muted" aria-live="polite" aria-atomic="true">
            {done} of {questions.length} answered
          </span>
        </div>
        <Tabs.Panel value={tab} tabIndex={-1} className="flex min-h-0 min-w-0 flex-col gap-1.5 outline-hidden">
          {body}
        </Tabs.Panel>
      </Tabs.Root>
    </div>
  );
}

export function ComposerPlan({
  plan,
  sessionId,
  planVersion,
  chosen,
  disabled,
  onChoose,
}: Readonly<{
  plan: PlanReview;
  sessionId?: string;
  planVersion?: number;
  chosen: string[];
  disabled: boolean;
  onChoose: (choices: string[]) => void;
}>) {
  const labelId = useId();
  return (
    <div className="flex flex-col gap-1.5 px-3.5 pt-3">
      <div className="flex items-center gap-2">
        <span className="text-title text-ink">Plan ready</span>
        <ReadPlan key={plan.request_id} plan={plan} sessionId={sessionId} planVersion={planVersion} />
      </div>
      {/* Only the summary scrolls: a long one never pushes an offered action out of reach (on a phone above all). */}
      <div className="max-h-[min(120px,15dvh)] overflow-y-auto overflow-x-hidden">
        <p id={labelId} className="text-ui text-ink whitespace-pre-line">
          {plan.summary || 'Choose how to continue, or send feedback to revise the plan.'}
        </p>
        {plan.truncated && <Note tone="warn">The plan is shortened. Send feedback to request a smaller plan.</Note>}
      </div>
      <ChoiceSet
        multiple={false}
        name={`plan-${plan.request_id}`}
        value={chosen[0]}
        onPick={(action) => onChoose([action])}
        aria-labelledby={labelId}
        className="flex min-w-0 flex-col"
        disabled={disabled || !!plan.truncated}
      >
        {plan.actions?.map((action) => (
          <ChoiceRow
            key={action}
            name={`plan-${plan.request_id}`}
            choice={PLAN_ACTION_LABEL[action]}
            value={action}
            multiple={false}
            on={chosen.includes(action)}
            disabled={disabled || !!plan.truncated}
            compact
          />
        ))}
      </ChoiceSet>
    </div>
  );
}

/** A form field's answer as sent: typed text trimmed (nothing when blank), else the chosen options. */
const fieldAnswer = (q: Question, v: string[]): string[] => (q.custom ? v.map((t) => t.trim()).filter(Boolean) : v);

/**
 * uam's own form for an agent's `uam_form` call (DESIGN.md Forms): every field at once in the agent's order, then
 * Dismiss and the actions, the first the default (Enter in a line chooses it). Every string is plain text. Choosing
 * an action with a required field empty says so under that field and moves focus to it; nothing is sent. The first
 * field takes focus on a fine pointer unless the person is typing elsewhere or another form holds it.
 */
function ActionForm({
  questions,
  actions,
  disabled,
  sending,
  onSubmit,
  onDismiss,
}: Readonly<{
  questions: Question[];
  actions: Option[];
  /** The provider takes no answers from UAM. */
  disabled: boolean;
  /** The action in flight (an action's id or `cancel`): the buttons stay, disabled, the chosen one spinning. */
  sending: string | null;
  onSubmit: (decision: string, answers: string[][]) => void;
  onDismiss: () => void;
}>) {
  const id = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [values, setValues] = useState<string[][]>(() => questions.map((q) => q.field?.default ?? []));
  const [tried, setTried] = useState(false);
  const missing = questions.map((q, i) => !!q.field?.required && fieldAnswer(q, values[i] ?? []).length === 0);
  // An agent that offers its own way out (Cancel, Skip) gets no second one from uam.
  const ownExit = actions.slice(1).some((a) => /\b(cancel|skip|dismiss)\b/i.test(`${a.id} ${a.label}`));
  const set = (i: number, v: string[]) => setValues((prev) => prev.map((x, k) => (k === i ? v : x)));

  useEffect(() => {
    if (window.matchMedia(COARSE).matches) return;
    const active = document.activeElement;
    // Never from someone typing, nor from another form already holding it.
    if (
      ((active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) && active.value) ||
      active?.closest('[data-uam-form]')
    )
      return;
    // A field only, never an action: a key already on its way must not press it.
    formRef.current?.querySelector<HTMLElement>('input, textarea')?.focus();
  }, []);

  function submit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (sending || disabled) return;
    // The button pressed, or the first action for Enter in a line.
    const decision = (e.nativeEvent.submitter as HTMLButtonElement | null)?.value || actions[0].id;
    // The required fields are for the first action, the answer; another (the agent's Cancel, Later) goes without them.
    const first = decision === actions[0].id ? missing.indexOf(true) : -1;
    if (first >= 0) {
      setTried(true);
      formRef.current?.querySelector<HTMLElement>(`[data-field="${first}"] :is(input, textarea)`)?.focus();
      return;
    }
    onSubmit(
      decision,
      questions.map((q, i) => fieldAnswer(q, values[i] ?? [])),
    );
  }

  return (
    <form ref={formRef} onSubmit={submit} noValidate data-uam-form className="mt-2 flex flex-col gap-3">
      {questions.map((q, i) => {
        const f = q.field;
        const key = `${id}-${i}`;
        const v = values[i] ?? [];
        const error =
          tried && missing[i] ? (q.custom ? 'Fill this in to continue.' : 'Choose an option to continue.') : null;
        const describedBy = [f?.help && `${key}-help`, error && `${key}-error`].filter(Boolean).join(' ') || undefined;
        const help = f?.help && (
          <p id={`${key}-help`} className="text-caption text-muted">
            {f.help}
          </p>
        );
        const errorLine = error && (
          <p id={`${key}-error`} className="text-caption text-error">
            {error}
          </p>
        );
        // The space keeps "Required" a word of its own in the field's name: "Version Required", not "VersionRequired".
        const required = f?.required && (
          <>
            {' '}
            <span className="ml-0.5 text-caption text-muted">Required</span>
          </>
        );
        if (q.custom) {
          const common = {
            id: key,
            value: v[0] ?? '',
            maxLength: f?.max_length,
            disabled: disabled || !!sending,
            'aria-invalid': !!error || undefined,
            'aria-required': f?.required || undefined,
            'aria-describedby': describedBy,
          };
          return (
            <div key={i} data-field={i} className="flex min-w-0 flex-col gap-1">
              <label htmlFor={key} className="text-ui text-ink">
                {q.text}
                {required}
              </label>
              {f?.multiline ? (
                <Textarea {...common} className="min-h-20" onChange={(e) => set(i, [e.target.value])} />
              ) : (
                <Input {...common} onChange={(e) => set(i, [e.target.value])} />
              )}
              {help}
              {errorLine}
            </div>
          );
        }
        if (f?.type === 'boolean') {
          return (
            <div key={i} data-field={i} className="flex min-w-0 flex-col gap-1">
              <ChoiceRow
                name={key}
                choice={q.text}
                multiple
                on={v[0] === 'Yes'}
                describedBy={describedBy}
                disabled={disabled || !!sending}
                onToggle={() => set(i, [v[0] === 'Yes' ? 'No' : 'Yes'])}
              />
              {help}
            </div>
          );
        }
        return (
          <ChoiceSet
            key={i}
            multiple={!!q.multiple}
            name={key}
            value={v[0]}
            onPick={(c) => set(i, [c])}
            data-field={i}
            className="flex min-w-0 flex-col gap-0.5"
            disabled={disabled || !!sending}
            aria-describedby={describedBy}
          >
            <legend className="mb-1 text-ui text-ink">
              {q.text}
              {required}
            </legend>
            {(q.choices ?? []).map((c) => (
              <ChoiceRow
                key={c}
                name={key}
                choice={c}
                multiple={!!q.multiple}
                on={v.includes(c)}
                disabled={disabled || !!sending}
                onToggle={() => set(i, v.includes(c) ? v.filter((x) => x !== c) : [...v, c])}
              />
            ))}
            {help}
            {errorLine}
          </ChoiceSet>
        );
      })}
      {!disabled && (
        <div className="flex flex-wrap justify-end gap-2 max-sm:[&>button]:flex-1">
          {!ownExit && (
            <Button variant="secondary" loading={sending === 'cancel'} disabled={!!sending} onClick={onDismiss}>
              Dismiss
            </Button>
          )}
          {actions.map((a, k) => (
            <Button
              key={a.id}
              type="submit"
              value={a.id}
              variant={k === 0 ? 'primary' : 'secondary'}
              loading={sending === a.id}
              disabled={!!sending}
            >
              {a.label}
            </Button>
          ))}
        </div>
      )}
    </form>
  );
}

// Branch names, paths and commit subjects are data, never Markdown.
function ApprovalDetails({ detail }: Readonly<{ detail?: string }>) {
  if (!detail) return null;
  return (
    <details className="my-1 text-ui">
      <Summary className="text-muted">View command and affected work</Summary>
      <pre translate="no" className="mt-1 whitespace-pre-wrap font-mono text-code-sm [overflow-wrap:anywhere]">
        {detail}
      </pre>
    </details>
  );
}

function QuestionForm({
  interactionId,
  questions,
  disabled,
  sending,
  submitLabel,
  onSubmit,
  onDecline,
  onCancel,
  agentChoices = false,
}: Readonly<{
  interactionId: string;
  questions: Question[];
  /** The provider takes no answers from UAM. */
  disabled: boolean;
  /** An answer, a decline or a cancel is on its way: the buttons stay, disabled, the chosen one spinning. */
  sending: 'answer' | 'decline' | 'cancel' | null;
  submitLabel: string;
  onSubmit: (answers: string[][]) => void;
  onDecline: () => void;
  /** An elicitation may also be dismissed without declining it. */
  onCancel?: () => void;
  /** Copilot's own ask_user form: its choices are the agent's Markdown, with a recommendation and what each changes. */
  agentChoices?: boolean;
}>) {
  const [chosen, setChosen] = useState<string[][]>(() => questions.map(() => []));
  const [custom, setCustom] = useState<string[]>(() => questions.map(() => ''));

  // One source per answer: free text replaces the chosen options, and choosing an option drops the text.
  function toggle(qi: number, choice: string, multiple: boolean) {
    setCustom((prev) => prev.map((v, i) => (i === qi ? '' : v)));
    setChosen((prev) =>
      prev.map((arr, i) => {
        if (i !== qi) return arr;
        if (!multiple) return [choice];
        return arr.includes(choice) ? arr.filter((c) => c !== choice) : [...arr, choice];
      }),
    );
  }

  function type(qi: number, text: string) {
    setCustom((prev) => prev.map((v, i) => (i === qi ? text : v)));
    if (text.trim()) setChosen((prev) => prev.map((arr, i) => (i === qi ? [] : arr)));
  }

  const answers = questions.map((q, i) => {
    const c = (custom[i] ?? '').trim();
    return q.custom && c ? [c] : (chosen[i] ?? []).slice();
  });
  // An optional form field may stay empty; the service checks every field again.
  const complete = answers.every((a, i) => a.length > 0 || (!!questions[i].field && !questions[i].field.required));

  function submit(e: SubmitEvent) {
    e.preventDefault();
    if (complete && !sending) onSubmit(answers);
  }

  if (disabled && questions.length === 0) return null;

  return (
    <form onSubmit={submit} className="mt-2">
      {questions.map((q, qi) => (
        <ChoiceSet
          key={qi}
          multiple={!!q.multiple}
          name={`q-${interactionId}-${qi}`}
          value={chosen[qi]?.[0]}
          onPick={(c) => toggle(qi, c, false)}
          className="mb-3 min-w-0"
          disabled={disabled || !!sending}
        >
          <legend className="mb-1.5 text-ui text-ink">
            {q.header && <span className="mr-1.5 text-caption text-muted">{q.header}</span>}
            {q.text}
            {q.field && <span className="block text-caption text-muted">{fieldHint(q.field)}</span>}
          </legend>
          <div className="flex flex-col gap-0.5">
            {(q.choices ?? []).map((c) => (
              <ChoiceRow
                key={c}
                name={`q-${interactionId}-${qi}`}
                choice={c}
                multiple={!!q.multiple}
                on={(chosen[qi] ?? []).includes(c)}
                disabled={disabled || !!sending}
                code={agentChoices}
                onToggle={() => toggle(qi, c, true)}
              />
            ))}
            {q.custom && (
              <label htmlFor={`q-${interactionId}-${qi}-custom`} className="mt-1 flex items-center">
                <span className="sr-only">Your answer</span>
                <Input
                  id={`q-${interactionId}-${qi}-custom`}
                  placeholder="Your answer"
                  value={custom[qi] ?? ''}
                  onChange={(e) => type(qi, e.target.value)}
                />
              </label>
            )}
          </div>
        </ChoiceSet>
      ))}
      {!disabled && (
        <div className="flex flex-wrap justify-end gap-2 max-sm:[&>button]:flex-1">
          <Button variant="secondary" loading={sending === 'decline'} disabled={!!sending} onClick={onDecline}>
            Decline
          </Button>
          {onCancel && (
            <Button variant="secondary" loading={sending === 'cancel'} disabled={!!sending} onClick={onCancel}>
              Cancel
            </Button>
          )}
          <Button type="submit" variant="primary" loading={sending === 'answer'} disabled={!complete || !!sending}>
            {submitLabel}
          </Button>
        </div>
      )}
    </form>
  );
}
