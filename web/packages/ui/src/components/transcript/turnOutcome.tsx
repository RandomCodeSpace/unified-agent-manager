import { Ellipsis, FileDiff, GitBranch, RotateCcw } from 'lucide-react';
import { Suspense, lazy, useContext, useState, type RefObject } from 'react';
import type { Item, TurnTiming } from '../../api';
import { useCopied } from '../../lib/clipboard';
import { lineCountsText } from '../../lib/cost';
import { AsideChip, useTurnHasAsides } from '../AskAside';
import { LineCounts, SessionContext } from '../common';
import { useDetailVisibility, useWholeText } from '../Details';
import { TurnStrip } from '../GitLabStrip';
import { Button } from '../ui/button';
import { PHONE } from '../ui/dialog';
import { Menu, type ActionItem } from '../ui/menu';
import { CopyButton, type ReplyActions, type ReplyEnd, type TurnChange } from './shared';

const TurnChangesReader = lazy(() => import('../TurnChanges').then((m) => ({ default: m.TurnChangesReader })));

/** "Changed 2 files +52 −3": the end line's files part, as its tip and accessible name. */
const filesLabel = (files: number, additions?: number, deletions?: number) =>
  `Changed ${files} ${files === 1 ? 'file' : 'files'}${additions !== undefined ? ` ${lineCountsText(additions, deletions ?? 0)}` : ''}`;

/** The end line's files part: "2 files +52 −3" (the counts when known), never a file's name; it opens the turn's changes. */
function FilesPart({
  files,
  additions,
  deletions,
  expanded,
  onClick,
}: Readonly<{
  files: number;
  additions?: number;
  deletions?: number;
  expanded?: boolean;
  onClick?: (button: HTMLButtonElement) => void;
}>) {
  const label = filesLabel(files, additions, deletions);
  const body = (
    <>
      {files} {files === 1 ? 'file' : 'files'}
      {additions !== undefined && (
        <>
          {' '}
          <LineCounts additions={additions} deletions={deletions ?? 0} />
        </>
      )}
    </>
  );
  // Focused first (Safari does not focus a clicked button), so closing what it opens brings focus back here.
  return onClick ? (
    <Button
      variant="ghost"
      size="xs"
      data-turn-changes=""
      aria-haspopup={expanded === undefined ? undefined : 'dialog'}
      aria-expanded={expanded}
      aria-label={label}
      title={label}
      className="-mx-1 h-5 gap-1 px-1 font-normal whitespace-nowrap tabular-nums text-muted hover:text-ink aria-expanded:text-ink pointer-coarse:after:-inset-y-3"
      onClick={(e) => {
        e.currentTarget.focus();
        onClick(e.currentTarget);
      }}
    >
      {body}
    </Button>
  ) : (
    <span className="whitespace-nowrap" title={label}>
      <span className="sr-only">Changed </span>
      {body}
    </span>
  );
}

/** Copies a turn's reply from its card's head; a clipped reply is read whole first. */
function ReplyCopy({ reply }: Readonly<{ reply: Item }>) {
  const [copied, copy] = useCopied();
  const whole = useWholeText(reply);
  const run = () => {
    if (reply.clipped) void whole.read().then(copy, () => {});
    else copy(reply.text ?? '');
  };
  return <CopyButton label="Copy message" copied={copied} onClick={run} />;
}

/**
 * What an ended turn left (DESIGN.md turn end): `files` (the turn's total change) on its end line, `actions` (copy the
 * reply, the turn's menu) at the line's end, `chips` (the GitLab items it touched, its side questions) in its details.
 * Nothing the turn did not produce shows: no change, no files part.
 */
export function useTurnOutcome({
  reply,
  end,
  edits,
  changed = end?.timing,
  gitlab,
  replyActions,
  anchorRef,
}: Readonly<{
  reply?: Item;
  end?: ReplyEnd;
  edits?: TurnChange;
  /** The turn whose captured changes the files part tells of; null for none. */ changed?: TurnTiming | null;
  gitlab?: Item[];
  replyActions?: ReplyActions;
  anchorRef: RefObject<HTMLElement | null>;
}>) {
  const task = useContext(SessionContext) ?? '';
  const asides = useTurnHasAsides(task, end?.turn);
  const visible = useDetailVisibility();
  const [changesReader, setChangesReader] = useState<{
    generation: string;
    phone: boolean;
    open: boolean;
    anchor: HTMLElement | null;
  } | null>(null);
  if (
    changesReader &&
    (!visible || replyActions?.active === false || changesReader.generation !== (replyActions?.generation ?? ''))
  )
    setChangesReader(null);
  const timing = changed ?? undefined;
  // Only captured changes with something in them make a chip; "unavailable" or none says nothing.
  const changes =
    timing?.changes && !(timing.changes.status === 'available' && !timing.changes.files && !timing.changes.omitted)
      ? timing.changes
      : undefined;
  const showChanges = () =>
    setChangesReader({
      generation: replyActions?.generation ?? '',
      phone: window.matchMedia(PHONE).matches,
      open: true,
      anchor: anchorRef.current?.querySelector<HTMLButtonElement>('[data-turn-changes]') ?? anchorRef.current,
    });
  const openEdits = edits?.onOpen && (() => edits.onOpen!({ files: edits.files, latest: edits.latest }));
  const forkAnchor = () => anchorRef.current?.querySelector<HTMLElement>('[data-fork-anchor]') ?? anchorRef.current;
  // The menu is the ended turn's own.
  const own = changes && changed === end?.timing;
  const menu: ActionItem[] = end
    ? [
        ...(own
          ? [
              {
                key: 'turn-changes',
                label: "This turn's changes",
                icon: <FileDiff />,
                onSelect: showChanges,
                takesFocus: true,
              },
            ]
          : []),
        // The chip opens the captured changes; the files the turn's calls named stay one step away in Changes.
        ...(own && openEdits
          ? [{ key: 'turn-files', label: 'Show these files in Changes', icon: <FileDiff />, onSelect: openEdits }]
          : []),
        ...(end.userItemId && replyActions?.branch
          ? [
              {
                key: 'branch',
                label: 'Branch from here',
                icon: <GitBranch />,
                takesFocus: true,
                onSelect: () => replyActions.branch!(end.userItemId, forkAnchor()),
              },
            ]
          : []),
        ...(end.userItemId && replyActions?.rewind
          ? [
              {
                key: 'rewind',
                label: 'Rewind to before this prompt…',
                icon: <RotateCcw />,
                takesFocus: true,
                onSelect: () => replyActions.rewind!(end.userItemId, forkAnchor()),
              },
            ]
          : []),
      ]
    : [];
  // The captured counts open the turn's changes; without them, the files its calls named (with their calls' own line counts when all recorded them) open Changes.
  const files =
    changes?.status === 'available' ? (
      <FilesPart
        files={changes.files ?? 0}
        additions={changes.additions ?? 0}
        deletions={changes.deletions ?? 0}
        expanded={!!changesReader?.open}
        onClick={showChanges}
      />
    ) : edits ? (
      <FilesPart
        files={edits.count ?? edits.files.length}
        additions={edits.counts?.additions}
        deletions={edits.counts?.deletions}
        onClick={openEdits}
      />
    ) : null;
  const hasMenu = !!(end && (own || (end.userItemId && (replyActions?.branch || replyActions?.rewind))));
  // Its row shows only when something is in it; the GitLab chips may still be loading, so an empty row hides itself.
  const actions = end && (
    <span className="-mr-1.5 flex shrink-0 items-center gap-2 pointer-coarse:gap-5">
      {reply?.text && <ReplyCopy reply={reply} />}
      {hasMenu && (
        <Menu.Root>
          <Menu.Trigger
            render={
              <Button
                data-fork-anchor=""
                variant="ghost"
                size="icon-sm"
                aria-label="Turn actions"
                className="text-faint hover:text-ink"
              />
            }
          >
            <Ellipsis />
          </Menu.Trigger>
          <Menu.Content>
            <Menu.Actions items={menu} />
          </Menu.Content>
        </Menu.Root>
      )}
    </span>
  );
  const chips =
    (end && gitlab) || asides ? (
      <>
        {end && gitlab && <TurnStrip items={gitlab} />}
        {asides && <AsideChip task={task} turn={end!.turn} sep={false} />}
      </>
    ) : null;
  const label =
    changes?.status === 'available'
      ? filesLabel(changes.files ?? 0, changes.additions ?? 0, changes.deletions ?? 0)
      : edits
        ? filesLabel(edits.count ?? edits.files.length, edits.counts?.additions, edits.counts?.deletions)
        : '';
  const reader = changesReader && timing && (
    <Suspense fallback={null}>
      <TurnChangesReader
        timing={timing}
        anchor={changesReader.anchor}
        phone={changesReader.phone}
        open={changesReader.open}
        onClose={() => setChangesReader((r) => r && { ...r, open: false })}
        onClosed={() => setChangesReader(null)}
        onThreadChanges={replyActions?.threadChanges}
      />
    </Suspense>
  );
  return { actions, chips, reader, files, filesLabel: label };
}
