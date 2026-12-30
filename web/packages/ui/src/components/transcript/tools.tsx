import { Step } from '@nodaic/chat';
import { Card, ShowMore, Text } from '@nodaic/ui';
import { ChevronRight, Copy, FileText } from 'lucide-react';
import { Suspense, memo, useContext, type RefObject } from 'react';
import type { Item, NativeFileEdit } from '../../api';
import { useCopied } from '../../lib/clipboard';
import { cn } from '../../lib/cn';
import { lineCountsText } from '../../lib/cost';
import { hintPath, nameTails, tailOf } from '../../lib/filePaths';
import { localHints } from '../../lib/fileReferences';
import { callProduct, isChartCall, isPublishCall, readableInput, toolKind, toolLabel } from '../../lib/transcript';
import { openCall } from '../../lib/turnState';
import { ImageThumbs } from '../Attachments';
import { CodeBlock, FileLink, LineCounts, Markdown, Skeleton, WorkdirContext, useOpenFile } from '../common';
import { PageCardSkeleton } from '../PageCardSkeleton';
import { useBodyCopy, useDisclosure, useEditDiff } from '../Details';
import { Button } from '../ui/button';
import type { ActionItem } from '../ui/actions';
import { isDiff } from './shared';
import { lazyAgain } from '../../lib/lazyAgain';

/** A chart card loads with the first chart shown, never with the app; meanwhile it stands as the card does while its rows load. */
const ChartCard = lazyAgain(() => import('../Chart').then((m) => ({ default: m.ChartCard })));
const ArtifactCard = lazyAgain(() => import('../Artifacts').then((m) => ({ default: m.ArtifactCard })));
const InlinePatch = lazyAgain(() => import('../changes/fileView').then((m) => ({ default: m.InlinePatch })));

/** A call's row menu (right-click): expand, open its files in the preview, copy its command or input and its output. */
export function useToolActions(
  item: Item,
  open: boolean,
  toggle: () => void,
  sessionId: string | undefined,
  /** The step: a file that its menu opens gives the focus back to its button. */ step: RefObject<HTMLElement | null>,
) {
  const [, copy] = useCopied();
  const { open: openFile } = useOpenFile();
  const workdir = useContext(WorkdirContext);
  const t = item.tool;
  // The input copies as its details read it: the command, or the input decoded.
  const inputCopy = useBodyCopy(item, (input) => copy(readableInput(t?.name ?? '', input).text));
  const outputCopy = useBodyCopy(item, copy);
  const { name, arg } = toolLabel(t);
  // The files a local file tool read or wrote open in the preview, as their links in a reply do, and so does each one
  // with a recorded edit, whose row has no key of its own for it.
  const named = localHints(item, workdir ?? '').slice(0, 5);
  const edited = (t?.file_edits ?? []).flatMap((edit) => hintPath(edit.path, workdir ?? '') ?? []);
  const files = sessionId && openFile ? [...new Set([...named, ...edited])] : [];
  const tails = nameTails(files);
  const items: ActionItem[] = [
    { key: 'toggle', label: open ? 'Collapse' : 'Expand', icon: <ChevronRight />, onSelect: toggle },
    ...files.map((path, i): ActionItem => ({
      key: `file:${path}`,
      label: `Open ${tailOf(tails, path) ?? (path.split('/').pop() || path)}`,
      icon: <FileText />,
      separator: i === 0,
      onSelect: () => {
        const button = step.current?.querySelector('button');
        if (button) openFile!(path, button);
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
  // The one file that a finished file tool names stands as its link in the row. A command's row says the command, whatever
  // it changed.
  const file = t?.status === 'completed' && named.length && files.length === 1 ? files[0] : undefined;
  return {
    items,
    file,
    label: arg ? `${name} ${arg}` : name,
    copyError: inputCopy.copyError || outputCopy.copyError,
  };
}

/** What a running call says of itself. */
export function toolProgress(tool: Item['tool']) {
  if (!tool?.progress || !openCall(tool.status)) return null;
  return (
    <Text size="s" tone="neutral" className="whitespace-pre-wrap">
      {tool.progress}
    </Text>
  );
}

const lineCount = (text: string) => text.trimEnd().split('\n').length;

/**
 * A tool call's details: its text, then the input and output as code blocks, the output with its exit code; "No details
 * yet." with none of them. The input reads as its command, or decoded; "Raw" shows it as recorded.
 */
export function ToolDetails({ item }: Readonly<{ item: Item }>) {
  const t = item.tool;
  const [raw, setRaw] = useDisclosure(`raw:${item.agent_id ?? ''}:${item.id}`);
  const input = t?.input ? readableInput(t.name, t.input) : null;
  const rawToggle = input && input.text !== t?.input && (
    <Button size="xs" tone="neutral" aria-pressed={raw} onClick={() => setRaw((r) => !r)}>
      Raw
    </Button>
  );
  const exit = t?.exit_code !== undefined && (
    <Text as="span" size="s" tone={t.exit_code ? 'danger' : 'neutral'}>
      exit {t.exit_code}
    </Text>
  );
  return (
    <>
      {item.text && <Markdown uam text={item.text} />}
      {t?.input && input && (
        <CodeBlock
          title={input.kind === 'command' && !raw ? 'command' : t.name}
          code={raw ? t.input : input.text}
          aside={rawToggle || (!t.output && exit) || undefined}
          height="small"
        />
      )}
      {t?.output && (
        <ShowMore label={`Show all ${lineCount(t.output)} lines`} lessLabel="Show less" height={320}>
          <CodeBlock
            title="output"
            language={isDiff(t.output) ? 'diff' : undefined}
            code={t.output}
            aside={exit || undefined}
            height={null}
          />
        </ShowMore>
      )}
      {!item.text && !t?.input && !t?.output && <Text tone="neutral">No details yet.</Text>}
    </>
  );
}

const EDIT_UNAVAILABLE: Record<string, string> = {
  missing: 'This edit has no recorded native patch.',
  binary: 'A textual diff is unavailable for this binary edit.',
  too_large: 'This recorded diff exceeds the display limit.',
  unsupported: 'The native detail is not a complete supported textual diff.',
};

export function NativeEdits({ item }: Readonly<{ item: Item }>) {
  return (
    <div>
      {item.tool!.file_edits?.map((edit, index) => (
        <NativeEdit key={`${item.tool!.edit_event_id}:${index}:${edit.path}`} item={item} edit={edit} />
      ))}
      {item.tool!.file_edits_truncated && (
        <Text tone="neutral">Some committed file edits exceed the metadata limit.</Text>
      )}
    </div>
  );
}

/** What an edit did to its file. */
const EDIT_WORDS: Record<string, string> = { added: 'Added', deleted: 'Deleted', renamed: 'Renamed' };

function NativeEdit({ item, edit }: Readonly<{ item: Item; edit: NativeFileEdit }>) {
  const event = item.tool!.edit_event_id!;
  const [open, setOpen] = useDisclosure(JSON.stringify(['edit', item.agent_id ?? '', item.id, event, edit.path]));
  const known = edit.diff_status === 'available';
  const { state, visible, retry } = useEditDiff(item, event, edit.path, open && known);
  const { open: openFile } = useOpenFile();
  const file = hintPath(edit.path, useContext(WorkdirContext) ?? '');
  const label = `${edit.path} ${known ? lineCountsText(edit.additions ?? 0, edit.deletions ?? 0) : 'counts unavailable'}`;
  const word = EDIT_WORDS[edit.kind] ?? 'Edited';
  const link = !!file && !!openFile;
  const unavailable = (status: string) => EDIT_UNAVAILABLE[status] ?? 'This edit has no supported recorded diff.';
  return (
    <Step
      title={word}
      icon={<FileText aria-hidden="true" />}
      {...(link ? { control: <FileLink path={file} /> } : { file: edit.path })}
      result={
        known ? <LineCounts additions={edit.additions ?? 0} deletions={edit.deletions ?? 0} /> : 'counts unavailable'
      }
      open={open}
      onOpenChange={setOpen}
      detail={() => (
        <>
          {!known && (
            <Text role="status" tone="neutral">
              {unavailable(edit.diff_status)}
            </Text>
          )}
          {visible && (
            <div role="region" aria-label={`Diff for ${label}`} className="overflow-x-auto">
              {state?.status === 'loaded' ? (
                state.data.status === 'available' && state.data.patch ? (
                  <Suspense
                    fallback={
                      <Text role="status" tone="neutral">
                        Loading the diff viewer…
                      </Text>
                    }
                  >
                    <InlinePatch path={edit.path} text={state.data.patch} />
                  </Suspense>
                ) : (
                  <Text role="status" tone="neutral">
                    {unavailable(state.data.status)}
                  </Text>
                )
              ) : state?.status === 'loading' ? (
                <Text role="status" tone="neutral">
                  Loading the recorded diff…
                </Text>
              ) : (
                <Text role={state?.status === 'error' ? 'alert' : 'status'} tone="neutral">
                  {state?.status === 'error' ? state.error : 'The diff is no longer cached.'}{' '}
                  <Button variant="link" onClick={retry}>
                    Retry
                  </Button>
                </Text>
              )}
            </div>
          )}
        </>
      )}
    />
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
export const ownsProduct = (item: Item) => callProduct(item) === 'chart' || callProduct(item) === 'artifact';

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
          fallback={
            <Card>
              <Skeleton label="Loading the chart…" rows={3} />
            </Card>
          }
        >
          <ChartCard sessionId={sessionId} callId={item.id} />
        </Suspense>
      ) : isPublishCall(item) && sessionId ? (
        <Suspense fallback={<PageCardSkeleton callId={item.id} />}>
          <ArtifactCard sessionId={sessionId} callId={item.id} />
        </Suspense>
      ) : (
        <ToolImages item={item} sessionId={sessionId} />
      )}
    </div>
  );
});
