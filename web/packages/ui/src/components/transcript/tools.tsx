import { Check, ChevronRight, CircleDashed, Copy, Ellipsis, FileText, Minus, X } from 'lucide-react';
import { Suspense, lazy, memo, useContext, useRef, useState, type ReactNode } from 'react';
import type { Interaction, Item, NativeFileEdit, ToolStatus } from '../../api';
import { useApi } from '../../ApiContext';
import { useCopied } from '../../lib/clipboard';
import { cn } from '../../lib/cn';
import { lineCountsText } from '../../lib/cost';
import { localHints } from '../../lib/fileReferences';
import { usePreview } from '../../lib/previewContext';
import { isSurfaceCall } from '../../lib/surface';
import {
  BUDGET_STOPPED,
  approvalMark,
  callProduct,
  isChartCall,
  isPublishCall,
  readableInput,
  stepResult,
  toolKind,
  toolLabel,
  uamToolWord,
} from '../../lib/transcript';
import { openCall } from '../../lib/turnState';
import { ImageThumbs } from '../Attachments';
import { CodeBlock, Highlighted, LineCounts, Markdown, Skeleton, StepDots, WorkdirContext } from '../common';
import { BodyNotice, useBodyCopy, useDisclosure, useEditDiff, useItemBody } from '../Details';
import { APPROVAL_ICONS } from '../Interactions';
import { LiveOutput } from '../LiveOutput';
import { Blocks } from '../ui/blocks';
import { Button, rowClass } from '../ui/button';
import { Chip } from '../ui/chip';
import { Collapse, usePresence } from '../ui/collapse';
import { ContextMenu, Menu, useLazyContextMenu, type ActionItem } from '../ui/menu';
import { Tip } from '../ui/tooltip';
import { UamTool } from '../ui/uam';
import { isDiff } from './shared';

/** A chart card loads with the first chart shown, never with the app; meanwhile it stands as the card does while its rows load. */
const ChartCard = lazy(() => import('../Chart').then((m) => ({ default: m.ChartCard })));
const SurfaceCard = lazy(() => import('../Surface').then((m) => ({ default: m.SurfaceCard })));
const ArtifactCard = lazy(() => import('../Artifacts').then((m) => ({ default: m.ArtifactCard })));
const InlinePatch = lazy(() => import('../Changes').then((m) => ({ default: m.InlinePatch })));

/** A call's row menu (right-click): expand, open its files in the preview, copy its command or input and its output. */
export function useToolActions(item: Item, open: boolean, toggle: () => void, sessionId?: string) {
  const [, copy] = useCopied();
  const api = useApi();
  const preview = usePreview();
  const workdir = useContext(WorkdirContext);
  const anchor = useRef<HTMLButtonElement>(null);
  const t = item.tool;
  // The input copies as its details read it: the command, or the input decoded.
  const inputCopy = useBodyCopy(item, (input) => copy(readableInput(t?.name ?? '', input).text));
  const outputCopy = useBodyCopy(item, copy);
  const { name, arg } = toolLabel(t);
  // The files a local file tool read or wrote open in the preview, as their links in a reply do.
  const files = sessionId && preview ? localHints(item, workdir ?? '').slice(0, 5) : [];
  const items: ActionItem[] = [
    { key: 'toggle', label: open ? 'Collapse' : 'Expand', icon: <ChevronRight />, onSelect: toggle },
    ...files.map((path, i): ActionItem => ({
      key: `file:${path}`,
      label: `Open ${path.split('/').pop() || path}`,
      icon: <FileText />,
      separator: i === 0,
      onSelect: () => {
        const url = api.viewFileUrl(sessionId!, path);
        if (anchor.current)
          preview!(
            { url, name: path.split('/').pop() || path, description: path, path, frameable: true },
            anchor.current,
          );
      },
    })),
    {
      key: 'cmd',
      label: toolKind(name) === 'command' ? 'Copy command' : 'Copy input',
      icon: <Copy />,
      disabled: !t?.input && !t?.has_input,
      onSelect: () => inputCopy.copyBody('input'),
      separator: true,
    },
    {
      key: 'out',
      label: 'Copy output',
      icon: <Copy />,
      disabled: !t?.output && !t?.has_output,
      onSelect: () => outputCopy.copyBody('output'),
    },
  ];
  const copyRaw = () => (t?.output || t?.has_output ? outputCopy.copyBody('output') : inputCopy.copyBody('input'));
  return {
    items,
    anchor,
    label: arg ? `${name} ${arg}` : name,
    copyError: inputCopy.copyError || outputCopy.copyError,
    copyRaw,
  };
}

export function toolProgress(tool: Item['tool'], named = false) {
  if (!tool?.progress || !openCall(tool.status)) return null;
  return (
    <p className="ml-6 break-words whitespace-pre-wrap text-caption text-muted">
      {named && (
        <>
          <ToolName tool={tool} />:{' '}
        </>
      )}
      {tool.progress}
    </p>
  );
}

/** A call's tool by name: UAM's own tools as the Direction mark and their word (`UamTool`), any other by its name as is. */
export function ToolName({ tool }: Readonly<{ tool: Item['tool'] }>) {
  const { name, arg } = toolLabel(tool);
  const word = uamToolWord(tool?.name?.trim() ?? '', arg);
  return word ? <UamTool name={name} word={word} /> : name;
}

/** A call's state as a glyph: three dots that light in turn while it runs, a still dashed circle while it waits to start, a check, a cross, or a dash for a call that never reported. */
export function ToolMark({ tone }: Readonly<{ tone: string }>) {
  if (tone === 'running') return <StepDots className="text-activity" />;
  if (tone === 'pending') return <CircleDashed aria-hidden="true" className="size-3.5 text-muted" strokeWidth={2.5} />;
  if (tone === 'completed' || tone === 'decided')
    return <Check aria-hidden="true" className="size-3.5 text-success" strokeWidth={2.5} />;
  if (tone === 'failed') return <X aria-hidden="true" className="size-3.5 text-error" strokeWidth={2.5} />;
  return <Minus aria-hidden="true" className="size-3.5 text-faint" strokeWidth={2.5} />;
}

/**
 * A tool call's details: its text, then the input and output as code blocks; "No details yet."
 * with none of them. The input reads as its command, or decoded; "Raw" shows it as recorded.
 */
export function ToolDetails({ item, className }: Readonly<{ item: Item; className?: string }>) {
  const t = item.tool;
  const [raw, setRaw] = useState(false);
  const input = t?.input ? readableInput(t.name, t.input) : null;
  const rawToggle = input && input.text !== t?.input && (
    <>
      <span className="flex-1" />
      <button
        type="button"
        aria-pressed={raw}
        className={cn('rounded-xs font-mono transition-colors duration-100 hover:text-body', raw && 'text-body')}
        onClick={() => setRaw((r) => !r)}
      >
        Raw
      </button>
    </>
  );
  return (
    <div className={cn('my-1 flex flex-col gap-1 text-ui', className)}>
      {item.text && <Markdown uam text={item.text} />}
      {t?.input && input && (
        <CodeBlock language={raw ? 'input' : input.kind} head={rawToggle || undefined}>
          {raw ? t.input : input.text}
        </CodeBlock>
      )}
      {t?.output && (
        <CodeBlock language="output">
          {isDiff(t.output) ? <Highlighted language="diff" code={t.output} /> : t.output}
        </CodeBlock>
      )}
      {!item.text && !t?.input && !t?.output && <p className="text-caption text-muted">No details yet.</p>}
    </div>
  );
}

/** The state as a word for assistive tech: "no result" for a call the turn ended on, "done" for a completed one, else the status. */
function statusWord(status: ToolStatus, ended: boolean): string {
  if (ended) return 'no result';
  return status === 'completed' ? 'done' : status;
}

/**
 * The decided requests that sit on a tool row, as one mark: a shield and the latest
 * request's word ("auto" for yolo, "allowed" or "denied" for a person), never a line of
 * its own. The tooltip and the accessible name carry every request's full resolution.
 */
function ApprovalMark({ interactions }: Readonly<{ interactions: Interaction[] }>) {
  const marks = interactions.map(approvalMark).reverse();
  const [latest, ...earlier] = marks;
  const Icon = APPROVAL_ICONS[latest.tone];
  const label = earlier.length ? (
    <>
      {latest.full}
      {earlier.map((m, i) => (
        <span key={i} className="block text-on-primary/70">
          earlier: {m.full}
        </span>
      ))}
    </>
  ) : (
    latest.full
  );
  return (
    <Tip label={label}>
      <Chip className="ml-auto gap-1 px-1 font-sans transition-colors duration-100 group-hover/tool:text-body">
        <Icon aria-hidden="true" className="size-3 text-faint" strokeWidth={2} />
        {latest.word}
        {earlier.length > 0 && <span className="tabular-nums">+{earlier.length}</span>}
        <span className="sr-only">: {marks.map((m) => m.full).join('; earlier: ')}</span>
      </Chip>
    </Tip>
  );
}

/**
 * A finished step's result at the end of its row (DESIGN.md steps), from what the call recorded:
 * its test counts ("✓ 12 passed", "✗ 14 passed · 1 failed"), its exit code ("✓ exit 0", "✗ exit 2";
 * a pipe's exit 0 neutral, "exit 0 · piped") or that it failed, each a block; its edits' line counts
 * as coloured numbers ("+12 −3") when it has no file rows under it to carry them. The block's
 * words carry it all, never the colour alone; a phone keeps a test run's failures alone.
 */
function StepOutcome({ tool }: Readonly<{ tool: Item['tool'] }>) {
  const result = stepResult(tool);
  if (!result) return null;
  if (result.kind === 'diff') {
    // A step with file rows of its own leaves the counts to them: one count per file, never twice.
    if (tool?.edit_event_id) return null;
    return (
      <span className="shrink-0 font-sans text-caption tabular-nums">
        <LineCounts additions={result.additions} deletions={result.deletions} />
      </span>
    );
  }
  if (result.kind === 'tests') {
    const failed = result.failed > 0;
    const words = !failed
      ? `${result.passed} passed`
      : result.passed > 0
        ? `${result.passed} passed · ${result.failed} failed`
        : `${result.failed} failed`;
    const label =
      failed && result.passed > 0 ? (
        <>
          <span className="max-sm:hidden">{result.passed} passed · </span>
          {result.failed} failed
        </>
      ) : (
        words
      );
    return (
      <Blocks
        className="font-sans"
        items={[{ key: 'tests', tone: failed ? 'error' : 'success', Icon: failed ? X : Check, label, title: words }]}
      />
    );
  }
  if (result.kind === 'budget')
    return (
      <Blocks
        className="font-sans"
        items={[{ key: 'result', tone: 'none', Icon: Minus, label: BUDGET_STOPPED, title: BUDGET_STOPPED }]}
      />
    );
  // A pipe exits with its last command: exit 0 is no pass for the ones before it.
  if (result.kind === 'piped')
    return (
      <Blocks
        className="font-sans"
        items={[
          {
            key: 'result',
            tone: 'none',
            label: 'exit 0 · piped',
            title: 'exit 0 · piped: the exit code is the last piped command’s',
          },
        ]}
      />
    );
  const ok = result.kind === 'exit' && result.code === 0;
  const words = result.kind === 'exit' ? `exit ${result.code}` : 'failed';
  return (
    <Blocks
      className="font-sans"
      items={[{ key: 'result', tone: ok ? 'success' : 'error', Icon: ok ? Check : X, label: words, title: words }]}
    />
  );
}

/**
 * One tool call: mark, tool name (weight 500), its main argument in `code-sm` on one line,
 * and its approval when a request named it; expands to the full input and output, and while
 * it runs its newest output lines (`tail`; the live step shows them under the row instead). The
 * images its result returned sit under the row, visible without expanding it.
 */
export const ToolRow = memo(function ToolRow({
  item,
  live,
  sessionId,
  approvals,
  className,
  tail = true,
}: {
  item: Item;
  live: boolean;
  sessionId?: string;
  approvals?: Interaction[];
  className?: string;
  tail?: boolean;
}) {
  const [open, setOpen] = useDisclosure(`tool:${item.agent_id ?? ''}:${item.id}`);
  // The details (code blocks) are mounted on the first open only.
  const [opened, setOpened] = useState(open);
  const toggle = () => {
    setOpened(true);
    setOpen((o) => !o);
  };
  const { item: fullItem, body, attach, retry } = useItemBody(item, open);
  const t = item.tool;
  const { items, anchor: toggleButton, label, copyError } = useToolActions(item, open, toggle, sessionId);
  const status = t?.status ?? 'pending';
  // Display only: a tool still pending/running after the turn ended never reported a result.
  const ended = !live && openCall(status);
  const tone = ended || t?.budget_stopped ? 'ended' : status;
  const { name, arg: raw } = toolLabel(t);
  const uam = uamToolWord(t?.name?.trim() ?? '', raw);
  // A load of the uam skill says so in its word: its argument would repeat it.
  const arg = uam && name === 'skill' ? '' : raw;
  const word = statusWord(status, ended);
  const images = item.images ?? [];
  const decided = approvals?.filter((ix) => ix.state !== 'pending') ?? [];
  const context = useLazyContextMenu();
  return (
    <div className={cn('group/tool relative', className)} {...context.shell}>
      <div ref={attach} id={`item-${item.id}`} className={cn('rounded-sm', tone === 'failed' && 'text-error')}>
        <div className="flex items-center gap-1">
          <button
            ref={toggleButton}
            type="button"
            aria-expanded={open}
            className={cn(
              rowClass,
              'h-6 w-auto flex-1 rounded-full py-0 pr-8 pl-1.5 font-mono text-code-sm text-muted pointer-coarse:min-h-11 pointer-coarse:pr-11',
              tone === 'running' && 'text-body',
              tone === 'failed' && 'text-error',
            )}
            title={ended ? 'The turn ended before this tool reported a result' : undefined}
            onClick={toggle}
          >
            <span className="flex size-4 shrink-0 items-center justify-center">
              <ToolMark tone={tone} />
            </span>
            {uam ? (
              <UamTool name={name} word={uam} running={live && tone === 'running'} className="font-medium" />
            ) : (
              <span className={cn('shrink-0 font-medium', tone !== 'failed' && 'text-body')}>{name}</span>
            )}
            {arg && (
              <span className="min-w-0 truncate" title={arg}>
                {arg}
              </span>
            )}
            <span className="sr-only">, {word}</span>
            <span className="min-w-2 flex-1" />
            {decided.length > 0 && <ApprovalMark interactions={decided} />}
            <StepOutcome tool={t} />
          </button>
        </div>
        {t?.edit_event_id && <NativeEdits item={item} />}
        {live && toolProgress(t)}
        {opened && (
          <Collapse open={open} appear>
            <div className="ml-6">
              <BodyNotice body={body} retry={retry} />
              {fullItem && <ToolDetails item={fullItem} />}
              {tail && live && openCall(status) && <LiveOutput lines={t?.tail} className="mb-1" />}
            </div>
          </Collapse>
        )}
      </div>
      {copyError && (
        <p role="alert" className="text-caption text-error">
          {copyError}
        </p>
      )}
      {(images.length > 0 || item.images_note) && (
        <ToolImages item={item} sessionId={sessionId} className="mt-1 mb-1.5 ml-7" />
      )}
      <Menu.Root modal={false}>
        <Menu.Trigger
          render={
            <Button
              size="icon-sm"
              className="absolute top-0 right-0 text-muted opacity-0 transition-opacity group-hover/tool:opacity-100 focus-visible:opacity-100 data-open:opacity-100 pointer-coarse:opacity-100"
              aria-label={`Actions for ${label}`}
            />
          }
        >
          <Ellipsis />
        </Menu.Trigger>
        <Menu.Content align="end" side="bottom">
          <Menu.Actions items={items} />
        </Menu.Content>
      </Menu.Root>
      {context.menu(<ContextMenu.Actions items={items} />)}
    </div>
  );
});

const EDIT_UNAVAILABLE: Record<string, string> = {
  missing: 'This edit has no recorded native patch.',
  binary: 'A textual diff is unavailable for this binary edit.',
  too_large: 'This recorded diff exceeds the display limit.',
  unsupported: 'The native detail is not a complete supported textual diff.',
};

export function NativeEdits({ item }: Readonly<{ item: Item }>) {
  return (
    <div className="ml-6">
      {item.tool!.file_edits?.map((edit, index) => (
        <NativeEdit key={`${item.tool!.edit_event_id}:${index}:${edit.path}`} item={item} edit={edit} />
      ))}
      {item.tool!.file_edits_truncated && (
        <p className="text-caption text-muted">Some committed file edits exceed the metadata limit.</p>
      )}
    </div>
  );
}

function NativeEdit({ item, edit }: Readonly<{ item: Item; edit: NativeFileEdit }>) {
  const event = item.tool!.edit_event_id!;
  const [open, setOpen] = useDisclosure(JSON.stringify(['edit', item.agent_id ?? '', item.id, event, edit.path]));
  const known = edit.diff_status === 'available';
  const { state, visible, retry } = useEditDiff(item, event, edit.path, open && known);
  const label = `${edit.path} ${known ? lineCountsText(edit.additions ?? 0, edit.deletions ?? 0) : 'counts unavailable'}`;
  return (
    <div className="mb-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className={cn(rowClass, 'min-h-6 px-1 py-0 font-mono text-code-sm text-muted pointer-coarse:min-h-11')}
        title={edit.path}
      >
        <ChevronRight className={cn('size-3 shrink-0', open && 'rotate-90')} />
        <span className="min-w-0 flex-1 truncate">{edit.path}</span>
        {known ? (
          <span className="shrink-0">
            <LineCounts additions={edit.additions ?? 0} deletions={edit.deletions ?? 0} />
          </span>
        ) : (
          <span className="shrink-0 font-sans text-meta">counts unavailable</span>
        )}
        <span className="sr-only">{edit.kind} diff</span>
      </button>
      {open && !known && (
        <p role="status" className="p-2 text-caption text-muted">
          {EDIT_UNAVAILABLE[edit.diff_status] ?? 'This edit has no supported recorded diff.'}
        </p>
      )}
      {visible && (
        <div role="region" aria-label={`Diff for ${label}`} className="overflow-x-auto rounded-sm">
          {state?.status === 'loaded' ? (
            state.data.status === 'available' && state.data.patch ? (
              <Suspense
                fallback={
                  <p role="status" className="p-2 text-caption text-muted">
                    Loading the diff viewer…
                  </p>
                }
              >
                <InlinePatch path={edit.path} text={state.data.patch} />
              </Suspense>
            ) : (
              <p role="status" className="p-2 text-caption text-muted">
                {EDIT_UNAVAILABLE[state.data.status] ?? 'This edit has no supported recorded diff.'}
              </p>
            )
          ) : state?.status === 'loading' ? (
            <p role="status" className="p-2 text-caption text-muted">
              Loading the recorded diff…
            </p>
          ) : (
            <p role={state?.status === 'error' ? 'alert' : 'status'} className="p-2 text-caption text-muted">
              {state?.status === 'error' ? state.error : 'The diff is no longer cached.'}{' '}
              <button type="button" onClick={retry} className="underline">
                Retry
              </button>
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** The images a tool's result returned, as thumbnails that open the viewer, and its note on any left out. A lone image without a name takes the image file the call named (a view of `shot.png`). */
export function ToolImages({
  item,
  sessionId,
  className,
}: Readonly<{ item: Item; sessionId?: string; className?: string }>) {
  const arg = toolLabel(item.tool).arg;
  const file = /\.(?:png|jpe?g|gif|webp)$/i.test(arg)
    ? arg.slice(Math.max(arg.lastIndexOf('/'), arg.lastIndexOf('\\')) + 1)
    : '';
  const images =
    item.images?.length === 1 && !item.images[0].name && file
      ? [{ ...item.images[0], name: file }]
      : (item.images ?? []);
  return (
    <div className={cn('flex flex-col gap-1', className)}>
      {sessionId && <ImageThumbs sessionId={sessionId} images={images} />}
      {item.images_note && <p className="text-caption text-muted">{item.images_note}</p>}
    </div>
  );
}

/** Whether a call's product stands in the answer in its own card (`CallProduct`). */
export const ownsProduct = (item: Item) =>
  callProduct(item) === 'chart' || callProduct(item) === 'surface' || callProduct(item) === 'artifact';

/**
 * What a folded call produced for the person (DESIGN.md promotion), standing in the answer
 * without the call's row, which is in the turn's activity: a chart, or the
 * images its result returned. Memoised on the call, which a streamed delta elsewhere leaves alone.
 */
export const CallProduct = memo(function CallProduct({
  item,
  sessionId,
  className,
}: {
  item: Item;
  sessionId?: string;
  className?: string;
}) {
  return (
    <div data-history-anchor={item.id} className={className}>
      {isChartCall(item) && sessionId ? (
        <Suspense
          fallback={<Skeleton label="Loading the chart…" rows={3} className="rounded-lg bg-raised p-4 shadow-raised" />}
        >
          <ChartCard sessionId={sessionId} callId={item.id} />
        </Suspense>
      ) : isSurfaceCall(item) && sessionId ? (
        <Suspense
          fallback={<Skeleton label="Loading the card…" rows={3} className="rounded-lg bg-raised p-4 shadow-raised" />}
        >
          <SurfaceCard sessionId={sessionId} callId={item.id} />
        </Suspense>
      ) : isPublishCall(item) && sessionId ? (
        <Suspense
          fallback={<Skeleton label="Loading the page…" rows={2} className="rounded-lg bg-raised p-4 shadow-raised" />}
        >
          <ArtifactCard sessionId={sessionId} callId={item.id} />
        </Suspense>
      ) : (
        <ToolImages item={item} sessionId={sessionId} />
      )}
    </div>
  );
});

/**
 * The foot of a running turn, where new output lands: the step in progress unfolded (`LiveStep`), and nothing else.
 * What happens now is said once, by the strip's live line above the composer (StatusLine), never here: no label,
 * no verb, no mark. It grows in when the turn starts and folds away when it ends.
 */
export function WorkingTail({
  working,
  turnId,
  current,
}: Readonly<{
  working: boolean;
  turnId: string;
  /** Compact: the step in progress, unfolded (`LiveStep`). */ current?: ReactNode;
}>) {
  const { mounted, onClosed } = usePresence(working);
  // Once a turn showed a step unfolded, the foot keeps that room (a step row's height) until the turn ends:
  // a step folding into the turn line never pulls the transcript up, and the next one lands in the same room.
  const [roomFor, setRoomFor] = useState<string | null>(null);
  if (current && roomFor !== turnId) setRoomFor(turnId);
  if (!mounted) return null;
  return (
    <Collapse open={working} appear onClosed={onClosed} className="-mt-4" inner="pt-3">
      <div className={cn(roomFor === turnId && 'min-h-6 pointer-coarse:min-h-11')}>{current}</div>
    </Collapse>
  );
}

/**
 * Compact (DESIGN.md live step): the call in progress at the turn's foot, its tool row (name,
 * argument) alone; its output, and a streaming thought's text, are the strip's peek. Its mark is the
 * step dots (`StepDots`), not the ring, which only the strip's live line turns. It rises in; once the step ends it is gone from here and counted on the turn line.
 */
export function LiveStep({
  item,
  live,
  sessionId,
  approvals,
}: Readonly<{ item: Item; live: boolean; sessionId: string; approvals?: Interaction[] }>) {
  return (
    <div className="flex animate-rise flex-col gap-1">
      <ToolRow item={item} live={live} sessionId={sessionId} approvals={approvals} tail={false} />
    </div>
  );
}
