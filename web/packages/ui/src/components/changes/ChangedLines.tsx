import {
  CodeFiles,
  Menu,
  Tag,
  Text,
  type CodeFile,
  type CodeFilesControl,
  type CodeGroup,
  type CodeReverted,
} from '@nodaic/ui';
import { Copy, Ellipsis, Eye, Undo2 } from 'lucide-react';
import { useCallback, useMemo, type Ref } from 'react';
import type { ChangeFile, Changes } from '../../api';
import { useCopied } from '../../lib/clipboard';
import { plural } from '../../lib/plural';
import { riskOf, type ReviewComment } from '../../lib/review';
import { ActionItems, type ActionItem } from '../ui/actions';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { Tip } from '../ui/tooltip';
import type { DiffReader, ReadDiff } from './diffReader';
import { numberedLines, type Anchor } from './patch';
import { useRemarks } from './remarks';
import { parsedDiff, realHunk, shownFile, type ShownFile } from './shownFile';
import type { useReverts } from './useReverts';
import type { useReview } from './useReview';

const HIDDEN = 'This part has whitespace changes that are hidden. Show them to revert it.';
/** So many files after the one in view are read ahead: the next change is there when the reader wants it. */
const AHEAD = 10;

/** What belongs to a file at the end of its head: what to know before the lines, Viewed, and what can be done with it. */
function FileEnd({
  file: f,
  shown,
  viewed,
  onViewed,
  onOpen,
  onRevert,
}: Readonly<{
  file: ChangeFile;
  shown: ShownFile;
  viewed: 'viewed' | 'changed' | 'unviewed';
  onViewed: (viewed: boolean) => void;
  onOpen?: (opener: HTMLElement) => void;
  /** Absent where the Thread cannot change files. */
  onRevert?: () => void;
}>) {
  const [, copy] = useCopied();
  const risk = riskOf(f.path);
  let off: string | undefined;
  if (f.session_tracked) off = 'Recorded by session tracking; revert is only offered for edit-tool changes';
  else if (f.no_revert)
    off = 'In no commit and not created by this thread; reverting would remove content it did not write';
  else if (!shown.seen) off = 'Whitespace changes are hidden. Show them to revert the file.';
  const items = (opener: () => HTMLElement | null): ActionItem[] => [
    ...(onOpen
      ? [
          {
            key: 'open',
            label: 'Open file',
            icon: <Eye />,
            disabled: f.status === 'deleted',
            reason: f.status === 'deleted' ? 'This thread deleted it.' : undefined,
            onSelect: () => onOpen(opener() ?? document.body),
          },
        ]
      : []),
    { key: 'copy', label: 'Copy path', icon: <Copy />, onSelect: () => copy(f.path) },
    ...(onRevert
      ? [
          {
            key: 'revert',
            label: f.undoable ? 'Revert file' : 'Revert file…',
            icon: <Undo2 />,
            separator: true,
            disabled: !!off,
            reason: off,
            onSelect: onRevert,
          },
        ]
      : []),
  ];
  const name = `Actions for ${f.path}`;
  return (
    // The room between them is what each needs for a finger.
    <span className="flex items-center gap-2 pointer-coarse:gap-4 pointer-coarse:pr-0.5">
      {risk && (
        <Tip label={risk.detail}>
          <Tag tone="warning">{risk.label}</Tag>
        </Tip>
      )}
      {viewed === 'changed' && <Tag tone="warning">Changed since viewed</Tag>}
      {f.committed === 'partly' && (
        <Tip label="Part of this change is in commits; the rest is not committed yet.">
          <Tag>Partly committed</Tag>
        </Tip>
      )}
      {f.session_tracked && (
        <Tip label="The provider's session tracking lists this file, so this thread's session saw it change (a shell command, say). No edit tool touched it.">
          <Tag>Session tracking</Tag>
        </Tip>
      )}
      <Checkbox
        className="pointer-coarse:min-w-11 pointer-coarse:justify-center"
        aria-label={`Viewed ${f.path}`}
        checked={viewed === 'viewed'}
        onCheckedChange={onViewed}
      >
        <Text as="span" size="s" tone="neutral" className="@max-[420px]/changes:sr-only">
          Viewed
        </Text>
      </Checkbox>
      <Menu
        align="end"
        trigger={
          <Button size="icon-sm" aria-label={name} tone="neutral">
            <Ellipsis />
          </Button>
        }
      >
        <ActionItems items={items(() => document.querySelector(`[aria-label="${CSS.escape(name)}"]`))} />
      </Menu>
    </span>
  );
}

/** The commits of the thread, under the title of what is committed. */
function Commits({ commits }: Readonly<{ commits: NonNullable<Changes['commits']> }>) {
  return (
    <ul aria-label="Commits" className="flex flex-col gap-1">
      {commits.map((c) => (
        <li key={c.hash} className="flex items-baseline gap-2">
          <code className="shrink-0 font-mono text-caption text-muted">{c.hash}</code>
          <Text as="span" size="s" className="min-w-0 flex-1 truncate" title={c.subject}>
            {c.subject}
          </Text>
        </li>
      ))}
    </ul>
  );
}

/** Every changed file in one scroll, each with its head, its parts, the comments on its lines and what was reverted. */
export function ChangedLines({
  files,
  commits,
  away,
  read,
  reader,
  review,
  reverts,
  hideWhitespace,
  sideBySide,
  editable,
  prefix,
  onOpenFile,
  onSeen,
  memory,
  control,
}: Readonly<{
  files: readonly ChangeFile[];
  commits: Changes['commits'];
  /** Files that left the list and still have a comment or an Undo. */
  away: readonly string[];
  read: ReadonlyMap<string, ReadDiff>;
  reader: DiffReader;
  review: ReturnType<typeof useReview>;
  reverts: ReturnType<typeof useReverts>;
  hideWhitespace: boolean;
  /** The old lines at the left and the new ones at the right, where there is room. */
  sideBySide: boolean;
  /** The Thread takes messages, and its files can change. */
  editable: boolean;
  /** The Thread's folder in the repository: nothing outside it opens in the viewer. */
  prefix: string;
  onOpenFile: (path: string, opener: HTMLElement) => void;
  onSeen: (path: string) => void;
  /** The name of the view, which keeps its place. */
  memory: string;
  control: Ref<CodeFilesControl>;
}>) {
  const { viewed, comments, drafts } = review;
  const all = drafts.all;
  const placesIn = useMemo(() => {
    const by = new Map<string, Anchor[]>();
    for (const c of editable ? [...comments, ...all] : comments) by.set(c.path, [...(by.get(c.path) ?? []), c]);
    return by;
  }, [comments, all, editable]);
  const shown = useMemo(
    () =>
      new Map(
        files.map((f): [string, ShownFile] => [
          f.path,
          shownFile(f, read.get(f.path), {
            viewed: viewed(f) === 'viewed',
            hideWhitespace,
            places: placesIn.get(f.path) ?? [],
          }),
        ]),
      ),
    [files, read, viewed, hideWhitespace, placesIn],
  );
  const byPath = useMemo(() => new Map(files.map((f) => [f.path, f])), [files]);
  const { reverted, running } = reverts;

  const groups = useMemo((): CodeGroup[] => {
    const left = away.map((path) => ({ path, state: 'unchanged', message: 'It has no changes any more.' }) as const);
    // Each stands where it was in the list.
    const sorted = [...files, ...left].sort(inOrder);
    const isDone = (f: Listed) => f.committed === 'committed';
    const codeOf = (some: typeof sorted) => some.map((f) => shown.get(f.path)?.code ?? (f as CodeFile));
    const [open, done] = [sorted.filter((f) => !isDone(f)), sorted.filter(isDone)];
    return [
      ...(open.length ? [{ id: 'open', files: codeOf(open) }] : []),
      ...(done.length
        ? [
            {
              id: 'committed',
              title: 'Committed',
              detail: [
                plural(done.length, 'file'),
                ...(commits?.length ? [plural(commits.length, 'commit')] : []),
              ].join(', '),
              content: commits?.length ? <Commits commits={commits} /> : undefined,
              files: codeOf(done),
            },
          ]
        : []),
    ];
  }, [files, shown, away, commits]);

  const linesOf = useCallback(
    (path: string) => {
      if (!byPath.has(path)) return [];
      const file = read.get(path)?.file;
      return file ? parsedDiff(file).lines : null;
    },
    [byPath, read],
  );
  const remarks = useRemarks({
    linesOf,
    comments,
    drafts,
    onComment: editable ? review.addComment : undefined,
    onSend: review.sendComments,
    sending: review.sending,
    onEdit: editable ? review.editComment : undefined,
    onRemove: review.removeComment,
  });
  const need = (path: string) => {
    if (read.get(path)?.error) return reader.again(path);
    const at = files.findIndex((f) => f.path === path);
    reader.need(files.slice(at, at + AHEAD).map((f) => f.path));
  };
  return (
    <CodeFiles
      label="Changed lines"
      variant="sheet"
      className="min-h-0 flex-1"
      groups={groups}
      sideBySide={sideBySide}
      control={control}
      // Only the lines near the view are in the page, so the search of the browser does not find the others.
      search="keys"
      memory={memory}
      onNeedLines={need}
      onSeen={(path) => {
        need(path);
        onSeen(path);
      }}
      aside={({ path }) => {
        const f = byPath.get(path);
        const own = shown.get(path);
        return (
          f &&
          own && (
            <FileEnd
              file={f}
              shown={own}
              viewed={viewed(f)}
              onViewed={(on) => review.toggleViewed(f, on)}
              // Files are repository paths; the viewer opens them in the Thread's folder.
              onOpen={path.startsWith(prefix) ? (from) => onOpenFile(path.slice(prefix.length), from) : undefined}
              onRevert={editable ? () => reverts.revert(f) : undefined}
            />
          )
        );
      }}
      hunkActions={(bar, { path }) => {
        const f = byPath.get(path);
        const own = shown.get(path);
        const file = read.get(path)?.file;
        const hunk = realHunk(bar);
        if (!f || !own || !file || !hunk || !editable) return [];
        const mine = running?.path === path && running.part?.file === file;
        let off: string | undefined;
        if (own.quiet?.mixed.has(hunk)) off = HIDDEN;
        else if (mine && running.part?.hunk !== hunk) off = 'A different part is reverted now.';
        return [
          {
            label: 'Comment',
            onClick: () => {
              const first = numberedLines(hunk).find((l) => l.changed);
              if (first) remarks.open({ path, ...first });
            },
          },
          ...(reverts.revertible(f)
            ? [
                {
                  label: 'Revert',
                  busy: mine && running.part?.hunk === hunk,
                  offReason: off,
                  onClick: () => reverts.revert(f, { file, hunk }),
                },
              ]
            : []),
        ];
      }}
      onLinesPress={remarks.onLinesPress}
      places={remarks.places}
      renderPlace={remarks.renderPlace}
      reverted={reverted}
      onUndoRevert={(r) => void reverts.undo(r)}
    />
  );
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const folderOf = (path: string) => path.slice(0, path.lastIndexOf('/') + 1);
type Listed = Pick<ChangeFile, 'path'> & Partial<Pick<ChangeFile, 'committed'>>;

/** What is not committed first, then by folder and name: the list reads like the tree that it came from. */
export const inOrder = (a: Listed, b: Listed): number =>
  Number(a.committed === 'committed') - Number(b.committed === 'committed') ||
  compare(folderOf(a.path), folderOf(b.path)) ||
  compare(a.path, b.path);

/** The files that are not in the list and still have something to show, each one time. */
export function awayFiles(
  files: readonly ChangeFile[],
  drafts: readonly ReviewComment[],
  comments: readonly ReviewComment[],
  reverted: readonly CodeReverted[],
): string[] {
  const here = new Set(files.map((f) => f.path));
  return [...new Set([...reverted, ...drafts, ...comments].map(({ path }) => path))].filter((path) => !here.has(path));
}
