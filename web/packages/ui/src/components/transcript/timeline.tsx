import {
  BookOpen,
  Brain,
  ChevronDown,
  Copy,
  Ellipsis,
  FilePen,
  FilePlus,
  FileText,
  Files,
  FolderSearch,
  GitBranch,
  Globe,
  Image as ImageIcon,
  MessageCircleQuestion,
  Plug,
  Puzzle,
  Search,
  ShieldQuestionMark,
  Signpost,
  Terminal,
  Workflow,
  type LucideIcon,
} from 'lucide-react';
import { memo, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Interaction, Item } from '../../api';
import { cn } from '../../lib/cn';
import {
  agentIdOf,
  approvalMark,
  askedOn,
  callTook,
  callWords,
  firstLine,
  foldLabel,
  formatMs,
  itemTook,
  itemLive,
  readableInput,
  timelineRows,
  type Entry,
  type StepIcon,
  type StepWords,
  type TimelineRow,
  type WordTone,
} from '../../lib/transcript';
import { hookLabel, hookSkillCommand, type HookStep } from '../../lib/specHooks';
import { openCall } from '../../lib/turnState';
import { FileLink, Highlighted, Markdown } from '../common';
import { BodyNotice, useDisclosure, useItemBody } from '../Details';
import { APPROVAL_ICONS } from '../interactions/parts';
import { LiveOutput } from '../LiveOutput';
import { SpecContext } from '../spec/useSpec';
import { SubagentTag, useScope } from '../Subagents';
import { Button, rowClass } from '../ui/button';
import { Collapse } from '../ui/collapse';
import { Menu } from '../ui/menu';
import { UamTool } from '../ui/uam';
import { Turn, useThinkingOpen } from './messages';
import { Copyable, contained, isDiff, type StepContext } from './shared';
import { STEP_LINE, StepButton, StepFrame, StepGap, edgeOf, type Edge } from './stepFrame';
import { NativeEdits, ToolImages, ToolMark, toolProgress, useToolActions } from './tools';
import { ContextActions, useLazyContextMenu } from '../ui/contextMenu';

/** Each step kind's glyph (Lucide, the app's 1.5 stroke). */
const STEP_ICONS: Record<StepIcon, LucideIcon> = {
  thought: Brain,
  skill: BookOpen,
  read: FileText,
  image: ImageIcon,
  search: Search,
  find: FolderSearch,
  fetch: Globe,
  tool: Plug,
  edit: FilePen,
  create: FilePlus,
  files: Files,
  intent: Signpost,
  command: Terminal,
  question: MessageCircleQuestion,
  subagent: Workflow,
};
const FOLD_ICONS: Record<NonNullable<StepWords['fold']>, LucideIcon> = {
  read: Files,
  search: Search,
  edit: FilePen,
  command: Terminal,
};
const ICON_TONE: Record<WordTone, string> = {
  muted: 'text-muted',
  error: 'text-error',
  attention: 'text-attention',
  positive: 'text-positive',
};

/** A long text in a call's raw view: three lines, then "Show all N lines"; up to four lines show whole, as hiding one line is not worth a button. */
function RawLines({ text: raw, className }: Readonly<{ text: string; className?: string }>) {
  const [all, setAll] = useState(false);
  const text = raw.trimEnd().replace(/^\n+/, '');
  const lines = text.split('\n').length;
  const clamped = lines > 4;
  return (
    <>
      <pre
        translate="no"
        className={cn(
          'm-0 font-mono text-code-sm whitespace-pre-wrap text-body [overflow-wrap:anywhere]',
          clamped && !all && 'max-h-[3lh] overflow-hidden',
          className,
        )}
      >
        {isDiff(text) ? <Highlighted language="diff" code={text} /> : text}
      </pre>
      {clamped && (
        <Button variant="link" aria-expanded={all} className="w-fit" onClick={() => setAll((a) => !a)}>
          <ChevronDown aria-hidden="true" className={cn('size-3', all && 'rotate-180')} />
          {all ? 'Show less' : `Show all ${lines} lines`}
        </Button>
      )}
    </>
  );
}

/** A call's raw view: its command (or its input) and its output, each three lines until asked, with its exit code and Copy. */
function StepRaw({ item, onCopy }: Readonly<{ item: Item; onCopy?: () => void }>) {
  const t = item.tool;
  const input = t?.input ? readableInput(t.name, t.input) : null;
  const command = input?.kind === 'command';
  return (
    <div className="mt-0.5 mb-1.5 flex w-fit min-w-0 max-w-full flex-col gap-1 rounded-md bg-sunken px-3 py-2">
      <div className="flex min-w-0 items-center gap-2 text-meta text-muted">
        <span className="min-w-0 flex-1 truncate font-mono" title={command ? input.text : undefined}>
          {command ? `$ ${input.text}` : t?.name}
        </span>
        {t?.exit_code !== undefined && (
          <span className={cn('shrink-0', t.exit_code !== 0 && 'text-error')}>exit {t.exit_code}</span>
        )}
        {onCopy && (t?.output || t?.input) && (
          <button
            type="button"
            className="flex shrink-0 items-center gap-1 rounded-xs hover:text-body"
            onClick={onCopy}
          >
            <Copy aria-hidden="true" className="size-3" />
            Copy
          </button>
        )}
      </div>
      {item.text && <Markdown uam text={item.text} className="text-caption" />}
      {input && !command && <RawLines text={input.text} className="text-muted" />}
      {t?.output && <RawLines text={t.output} />}
      {!item.text && !t?.input && !t?.output && <p className="text-caption text-muted">No details yet.</p>}
    </div>
  );
}

/**
 * One call as a step (DESIGN.md steps): its glyph on the rail, "Ran go test ./..." and its result
 * words, its duration; while it runs the spinner and its newest output line. It opens onto its
 * raw command or input and output, its per-file edits and its images. `nested`: a call inside an
 * unfolded run, indented under the run's label, without a clock.
 */
const StepCall = memo(function StepCall({
  item,
  live,
  sessionId,
  approvals,
  edge,
  nested = false,
}: {
  item: Item;
  live: boolean;
  sessionId?: string;
  approvals?: Interaction[];
  edge: Edge;
  nested?: boolean;
}) {
  const [open, setOpen] = useDisclosure(`tool:${item.agent_id ?? ''}:${item.id}`);
  // What it opens is mounted on the first open only.
  const [opened, setOpened] = useState(open);
  const toggle = () => {
    setOpened(true);
    setOpen((o) => !o);
  };
  const { item: full, body, attach, retry } = useItemBody(item, open);
  const actions = useToolActions(item, open, toggle, sessionId);
  const context = useLazyContextMenu();
  const t = item.tool;
  const running = live && openCall(t?.status);
  const agentId = agentIdOf(t);
  const agent = useScope((d) => (agentId ? d.subagents.find((s) => s.id === agentId) : undefined));
  const words = callWords(full ?? item, live, approvals, agent);
  const Icon = STEP_ICONS[words.icon];
  const glyph = running ? <ToolMark tone={t?.status ?? 'pending'} /> : <Icon aria-hidden="true" />;
  const took = running ? null : callTook(item, approvals);
  const ended = !live && openCall(t?.status);
  const title = ended ? 'The turn ended before this tool reported a result' : undefined;
  const under = (
    <>
      {running && <LiveOutput lines={t?.tail?.slice(-1)} className="mb-1" />}
      {live && toolProgress(t)}
      {actions.copyError && (
        <p role="alert" className="text-caption text-error">
          {actions.copyError}
        </p>
      )}
      {opened && (
        <Collapse open={open} appear>
          <BodyNotice body={body} retry={retry} />
          {t?.edit_event_id && <NativeEdits item={item} />}
          {(item.images?.length || item.images_note) && (
            <ToolImages item={item} sessionId={sessionId} className="mb-1.5" />
          )}
          {full && <StepRaw item={full} onCopy={actions.copyRaw} />}
        </Collapse>
      )}
    </>
  );
  // "Read redraw.go": the name is the file's link.
  const name = actions.file?.split('/').pop();
  const file = name && words.label.endsWith(` ${name}`) ? actions.file : undefined;
  const button = (
    <StepButton
      buttonRef={actions.anchor}
      className="pr-7 pointer-coarse:pr-11"
      label={
        words.agent ? (
          <>
            {words.label} · <SubagentTag id={words.agent.id} name={words.agent.name} still />
          </>
        ) : words.uam ? (
          <>
            <UamTool
              name={words.uam.name}
              word={words.uam.word}
              running={running && t?.status === 'running'}
              className="align-bottom"
            />
            {words.uam.arg && !file && ` · ${words.uam.arg}`}
          </>
        ) : file ? (
          words.label.slice(0, -name!.length).trimEnd()
        ) : (
          words.label
        )
      }
      file={file && <FileLink row path={file} className="-my-0.5" />}
      result={words.result}
      open={open}
      onClick={actions.onRowClick}
      intent={words.intent}
      ink={running}
      title={title}
      lead={
        nested ? (
          <Icon
            aria-hidden="true"
            className={cn('size-3 shrink-0', words.tone === 'error' ? 'text-error' : 'text-faint')}
          />
        ) : undefined
      }
    />
  );
  const menu = (
    <>
      <Menu.Root modal={false}>
        <Menu.Trigger
          render={
            <Button
              size="icon-sm"
              className="absolute top-0 right-0 text-muted opacity-0 transition-opacity group-hover/tool:opacity-100 focus-visible:opacity-100 data-open:opacity-100 pointer-coarse:opacity-100"
              aria-label={`Actions for ${actions.label}`}
            />
          }
        >
          <Ellipsis />
        </Menu.Trigger>
        <Menu.Content align="end" side="bottom">
          <Menu.Actions items={actions.items} />
        </Menu.Content>
      </Menu.Root>
      {context.menu(<ContextActions items={actions.items} />)}
    </>
  );
  if (nested) {
    return (
      <div ref={attach} id={`item-${item.id}`} className="flex flex-col pl-3" {...context.shell}>
        <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2">
          <div className="group/tool relative min-w-0">
            {button}
            {menu}
          </div>
          <span className={cn(STEP_LINE, 'justify-end text-caption whitespace-nowrap tabular-nums text-muted')}>
            {took}
          </span>
        </div>
        {under}
      </div>
    );
  }
  return (
    <StepFrame
      ref={attach}
      id={`item-${item.id}`}
      at={words.intent ? undefined : item.time}
      icon={glyph}
      iconClass={words.intent ? 'text-faint' : ICON_TONE[words.tone]}
      edge={edge}
      dur={took}
      under={under}
      {...context.shell}
    >
      <div className="group/tool relative min-w-0">
        {button}
        {menu}
      </div>
    </StepFrame>
  );
});

/** A run of same-kind calls as one step, "Read 3 files ›", from its first call's start to its last one's end; it unfolds to the calls, indented, without a clock. */
function StepFold({
  row,
  live,
  sessionId,
  approvals,
  edge,
  agentId,
}: Readonly<{
  row: Extract<TimelineRow, { type: 'fold' }>;
  live: boolean;
  sessionId?: string;
  approvals: Map<string, Interaction[]>;
  edge: Edge;
  agentId?: string;
}>) {
  const [open, setOpen] = useDisclosure(`fold:${agentId ?? ''}:${row.key}`);
  const [opened, setOpened] = useState(open);
  const Icon = FOLD_ICONS[row.fold];
  const under = opened && (
    <Collapse open={open} appear>
      <div role="list" className="flex flex-col pb-0.5">
        {row.items.map((item) => (
          <div key={item.id} role="listitem">
            <StepCall
              item={item}
              live={live}
              sessionId={sessionId}
              approvals={approvals.get(item.id)}
              edge={edge}
              nested
            />
          </div>
        ))}
      </div>
    </Collapse>
  );
  return (
    <StepFrame
      at={row.items[0].time}
      icon={<Icon aria-hidden="true" />}
      iconClass="text-muted"
      edge={edge}
      dur={formatMs(row.end - row.start)}
      under={under}
    >
      <StepButton
        label={foldLabel(row.fold, row.items.length)}
        result={[]}
        open={open}
        fold
        onClick={() => {
          setOpened(true);
          setOpen((o) => !o);
        }}
      />
    </StepFrame>
  );
}

/**
 * A Spec Kit extension hook the reply printed, as a step (owner pick C): "Git commit · before Implement · ran" for one
 * the agent runs itself, its skill load and commands nested under it, "… · offered" for an optional one. It opens onto
 * the prompt, the command and the description; an offered hook links to running it from More steps.
 */
function StepHook({
  hook,
  live,
  sessionId,
  approvals,
  edge,
  end,
}: Readonly<{
  hook: HookStep;
  live: boolean;
  sessionId?: string;
  approvals: Map<string, Interaction[]>;
  edge: Edge;
  end: number;
}>) {
  const [open, setOpen] = useDisclosure(hook.key);
  const [opened, setOpened] = useState(open);
  const spec = useContext(SpecContext);
  const { block } = hook;
  const skill = hookSkillCommand(block.command).slice(1);
  const runFromMore =
    block.optional && spec?.state?.feature?.offered?.some((h) => h.skill === skill) ? spec.setMoreOpen : undefined;
  const Icon = block.extension === 'git' ? GitBranch : Puzzle;
  const kind = `${block.optional ? 'Optional' : 'Automatic'} ${block.when === 'before' ? 'pre-hook' : 'hook'}`;
  const field = (label: string, value: ReactNode) => (
    <>
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 break-words">{value}</dd>
    </>
  );
  const under = opened && (
    <Collapse open={open} appear>
      <div className="mt-0.5 mb-1.5 flex w-fit max-w-full min-w-0 flex-col gap-1 rounded-md bg-sunken px-3 py-2 text-caption">
        <p>
          <span className="font-semibold text-ink">{kind}</span>
          <span className="text-muted"> · {block.extension}</span>
        </p>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-0.5 text-body">
          {block.prompt && field('Prompt', block.prompt)}
          {field(
            block.optional ? 'Command' : 'Executing',
            <code className="font-mono text-code-sm">/{block.command}</code>,
          )}
          {block.description && field('Description', block.description)}
        </dl>
        {hook.items.length > 0 && (
          <div role="list" className="-ml-3 flex flex-col">
            {hook.items.map((item) => (
              <div key={item.id} role="listitem">
                <StepCall
                  item={item}
                  live={live}
                  sessionId={sessionId}
                  approvals={approvals.get(item.id)}
                  edge={edge}
                  nested
                />
              </div>
            ))}
          </div>
        )}
        {runFromMore && (
          <Button variant="link" className="w-fit" onClick={() => runFromMore(true)}>
            Run it from More steps
          </Button>
        )}
      </div>
    </Collapse>
  );
  const boundary = hook.step ? `${block.when} ${hook.step}` : `${block.when} the step`;
  return (
    <StepFrame
      at={hook.at}
      icon={<Icon aria-hidden="true" />}
      iconClass={block.optional ? 'text-attention' : hook.ran ? 'text-positive' : 'text-muted'}
      edge={edge}
      dur={hook.items.length ? formatMs(end - Date.parse(hook.at)) : null}
      under={under}
    >
      <StepButton
        label={`${hookLabel(block.command)} · ${boundary}`}
        result={[
          block.optional
            ? { text: 'offered', tone: 'attention' }
            : hook.ran
              ? { text: 'ran', tone: 'positive' }
              : { text: 'not run', tone: 'muted' },
        ]}
        open={open}
        fold
        onClick={() => {
          setOpened(true);
          setOpen((o) => !o);
        }}
      />
    </StepFrame>
  );
}

/** A thought as a step, "Thought · its first line", its duration; it opens onto its text (`muted`, behind a fading rule) with Copy thinking. */
function StepThought({ item, streaming, edge }: Readonly<{ item: Item; streaming: boolean; edge: Edge }>) {
  // Remembered in this tab the way the Thinking row is: open stays open across a reload and a Thread switch.
  const [open, toggle] = useThinkingOpen(item);
  const [opened, setOpened] = useState(open);
  const { item: full, body, attach, retry } = useItemBody(item, open);
  const text = full?.text ?? '';
  const first = firstLine(item.text);
  const under = opened && (
    <Collapse open={open} appear>
      <BodyNotice body={body} retry={retry} />
      {full && (
        <Copyable
          text={text}
          label="Copy thinking"
          className="mt-0.5 mb-1.5 pl-3 text-caption text-muted before:absolute before:inset-y-0 before:left-0 before:w-px before:bg-hairline-strong before:content-['']"
        >
          <Markdown uam text={text} className="md-quiet" streaming={streaming} />
        </Copyable>
      )}
    </Collapse>
  );
  return (
    <StepFrame
      ref={attach}
      at={item.time}
      icon={<Brain aria-hidden="true" />}
      iconClass="text-muted"
      edge={edge}
      dur={streaming ? null : itemTook(item)}
      under={under}
    >
      <StepButton
        label={streaming ? 'Thinking…' : 'Thought'}
        result={first ? [{ text: first, tone: 'muted' }] : []}
        open={open}
        ink={streaming}
        onClick={() => {
          setOpened(true);
          toggle();
        }}
      />
    </StepFrame>
  );
}

/** A decided request or settled question as a step: its title, its first line and the outcome word, muted as nothing waits, the full resolution in its tooltip. */
function StepDecided({
  interaction,
  at = interaction.time,
  dur,
  edge,
}: Readonly<{ interaction: Interaction; at?: string; dur?: string | null; edge: Edge }>) {
  const { word, full, tone } = approvalMark(interaction);
  const Icon =
    interaction.kind === 'question' ? MessageCircleQuestion : tone === 'ok' ? ShieldQuestionMark : APPROVAL_ICONS[tone];
  const detail = interaction.detail
    ?.split('\n')
    .map((l) => l.trim())
    .find(Boolean);
  return (
    <StepFrame at={at} icon={<Icon aria-hidden="true" />} iconClass="text-muted" edge={edge} dur={dur} title={full}>
      <div className="flex min-h-6 min-w-0 items-center text-caption max-sm:flex-col max-sm:items-start pointer-coarse:min-h-11">
        <span className="min-w-0 truncate text-body">{interaction.title}</span>
        <span className="min-w-0 truncate pl-[0.3em] max-sm:pl-0">
          {detail && (
            <span className="font-mono text-code-sm text-muted">
              <span className="text-faint">· </span>
              {detail}{' '}
            </span>
          )}
          <span className="text-muted">
            <span className="text-faint">· </span>
            {word}
          </span>
        </span>
        <span className="sr-only">: {full}</span>
      </div>
    </StepFrame>
  );
}

/**
 * A turn's steps, in order, in its card under the head (DESIGN.md steps): one clock-stamped
 * timeline, the same in the main thread and in a subagent's work. Each thought, call and
 * decided request is a row on the rail ([clock] [glyph] [step · result] [duration]); runs of one
 * kind fold; the time between steps over 30s shows on the rail; over 20 steps the first, "N earlier
 * steps · Show all N calls" and the last 12, every step one press away.
 */
export function Timeline({
  id,
  entries,
  ctx,
  agentId,
}: Readonly<{ id: string; entries: Entry[]; ctx: StepContext; agentId?: string }>) {
  const [all, setAll] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const reveal = useRef(-1);
  useEffect(() => {
    if (!all || reveal.current < 0) return;
    list.current?.children[reveal.current]?.querySelector<HTMLElement>('button')?.focus();
    reveal.current = -1;
  }, [all]);
  const showAll = () => {
    // The first step the cap hid: the row after the first step and any gap after it.
    reveal.current = timelineRows(entries, {
      live: ctx.live,
      liveSince: ctx.liveSince,
      approvals: ctx.approvals,
      skip: (item) => !!ctx.subagentOf?.(item),
      all: true,
      hooks: ctx.specHooks,
      notes: ctx.notes,
    }).findIndex((r, i) => i > 0 && r.type !== 'gap');
    setAll(true);
  };
  const rows = timelineRows(entries, {
    live: ctx.live,
    liveSince: ctx.liveSince,
    approvals: ctx.approvals,
    skip: (item) => !!ctx.subagentOf?.(item),
    all,
    hooks: ctx.specHooks,
    notes: ctx.notes,
  });
  const out = rows.map((row, i) => {
    const edge = edgeOf(i === 0, i === rows.length - 1);
    switch (row.type) {
      case 'gap':
        return (
          <StepGap key={row.key} you={row.you}>
            {formatMs(row.ms)} {row.you ? 'waiting on you' : 'model'}
          </StepGap>
        );
      case 'more':
        return (
          <StepGap key={row.key}>
            <button
              type="button"
              className={cn(
                rowClass,
                '-mx-1.5 inline-block w-auto px-1.5 py-0 text-meta text-muted pointer-coarse:min-h-11',
              )}
              onClick={showAll}
            >
              {row.hidden} earlier steps · <span className="text-ink">Show all {row.calls} calls</span>
            </button>
          </StepGap>
        );
      case 'hook':
        return (
          <StepHook
            key={row.key}
            hook={row.hook}
            live={ctx.live}
            sessionId={ctx.sessionId}
            approvals={ctx.approvals}
            edge={edge}
            end={row.end}
          />
        );
      case 'fold':
        return (
          <StepFold
            key={row.key}
            row={row}
            live={ctx.live}
            sessionId={ctx.sessionId}
            approvals={ctx.approvals}
            edge={edge}
            agentId={agentId}
          />
        );
    }
    const { entry } = row;
    if (entry.interaction) return <StepDecided key={row.key} interaction={entry.interaction} edge={edge} />;
    const item = entry.item;
    if (item.kind === 'assistant')
      return (
        <StepFrame
          key={row.key}
          at={item.time}
          icon={<Signpost aria-hidden="true" />}
          iconClass="text-muted"
          edge={edge}
        >
          {contained(item, <Turn item={item} sessionId={ctx.sessionId} streaming={false} note />)}
        </StepFrame>
      );
    if (item.kind === 'reasoning')
      return <StepThought key={row.key} item={item} streaming={item.id === ctx.streamingId} edge={edge} />;
    // A settled question stands in the answer as its card; the step marks its place.
    const live = itemLive(item, ctx);
    const asked = askedOn(item, ctx.approvals, live);
    const question =
      asked && asked.outcome !== 'pending'
        ? ctx.approvals.get(item.id)?.find((ix) => ix.kind === 'question')
        : undefined;
    if (question)
      return <StepDecided key={row.key} interaction={question} at={item.time} dur={itemTook(item)} edge={edge} />;
    return (
      <StepCall
        key={row.key}
        item={item}
        live={live}
        sessionId={ctx.sessionId}
        approvals={ctx.approvals.get(item.id)}
        edge={edge}
      />
    );
  });
  return (
    <div ref={list} id={id} role="list" aria-label="Steps" className="flex min-w-0 flex-col pt-2 pb-1">
      {out}
    </div>
  );
}
