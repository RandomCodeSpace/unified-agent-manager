import { Step } from '@nodaic/chat';
import { Card, ShowMore, Text } from '@nodaic/ui';
import { FileText } from 'lucide-react';
import { Suspense, memo, useContext } from 'react';
import type { Item, NativeFileEdit } from '../../api';
import { cn } from '../../lib/cn';
import { lineCountsText } from '../../lib/cost';
import { hintPath } from '../../lib/filePaths';
import { isChartCall, isPublishCall, readableInput, toolLabel } from '../../lib/transcript';
import { openCall } from '../../lib/turnState';
import { ImageThumbs } from '../Attachments';
import { CodeBlock, FileLink, LineCounts, Markdown, Skeleton, WorkdirContext, useOpenFile } from '../common';
import { PageCardSkeleton } from '../PageCardSkeleton';
import { useDisclosure, useEditDiff } from '../Details';
import { Button } from '../ui/button';
import { lazyAgain } from '../../lib/lazyAgain';

/** A chart card loads with the first chart shown, never with the app; meanwhile it stands as the card does while its rows load. */
const ChartCard = lazyAgain(() => import('../Chart').then((m) => ({ default: m.ChartCard })));
const ArtifactCard = lazyAgain(() => import('../Artifacts').then((m) => ({ default: m.ArtifactCard })));
const InlinePatch = lazyAgain(() => import('../changes/fileView').then((m) => ({ default: m.InlinePatch })));

/** Text that holds a git diff (a `diff --git` header and a hunk), highlighted as one. */
const isDiff = (text: string) => /^diff --git /m.test(text) && /^@@ /m.test(text);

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
      {item.text && <Markdown text={item.text} />}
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
