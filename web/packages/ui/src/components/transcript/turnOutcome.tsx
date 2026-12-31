import type { TurnChanges } from '@nodaic/chat';
import { CopyButton, Menu } from '@nodaic/ui';
import { Ellipsis, FileDiff, GitBranch, RotateCcw } from 'lucide-react';
import { Suspense, useContext, useState, type RefObject } from 'react';
import type { Item, TurnTiming } from '../../api';
import { cn } from '../../lib/cn';
import { lineCountsText } from '../../lib/cost';
import { plural } from '../../lib/plural';
import type { ReplyActions, ReplyEnd, TurnChange } from '../../lib/transcript/turns';
import { AsideChip, useTurnHasAsides } from '../AskAside';
import { LineCounts, SessionContext } from '../common';
import { useWholeText } from '../Details';
import { TurnStrip } from '../GitLabStrip';
import { Button } from '../ui/button';
import { ActionItems, type ActionItem } from '../ui/actions';
import { lazyAgain } from '../../lib/lazyAgain';

const TurnChangesReader = lazyAgain(() => import('../TurnChanges').then((m) => ({ default: m.TurnChangesReader })));

/** The files of a turn that still runs, in its details: "2 files +52 −3" (the counts when known); it opens them. */
export function FilesPart({ files, added, removed, onOpen }: Readonly<TurnChanges>) {
  // "Changed 2 files +52 −3"
  const label = `Changed ${plural(files, 'file')}${added !== undefined ? ` ${lineCountsText(added, removed ?? 0)}` : ''}`;
  const body = (
    <span className="whitespace-nowrap">
      {files} {files === 1 ? 'file' : 'files'}
      {added !== undefined && (
        <>
          {' '}
          <LineCounts additions={added} deletions={removed ?? 0} />
        </>
      )}
    </span>
  );
  // Focused first (Safari does not focus a clicked button), so closing what it opens brings focus back here.
  return onOpen ? (
    <Button
      variant="ghost"
      size="xs"
      flush
      aria-label={label}
      title={label}
      className="tabular-nums"
      tone="neutral"
      onClick={(e) => {
        e.currentTarget.focus();
        onOpen();
      }}
    >
      {body}
    </Button>
  ) : (
    <span title={label}>
      <span className="sr-only">Changed </span>
      {body}
    </span>
  );
}

/** Copies a turn's reply from its card's head; a clipped reply is read whole first. */
function ReplyCopy({ reply }: Readonly<{ reply: Item }>) {
  const whole = useWholeText(reply);
  return (
    <CopyButton
      text={reply.clipped ? whole.read : (reply.text ?? '')}
      label="Copy message"
      size="tiny"
      tone="neutral"
    />
  );
}

/**
 * What an ended turn left (DESIGN.md turn end): `files` (the turn's total change) for its end line, `actions` (copy the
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
  copyClass,
  anchorRef,
}: Readonly<{
  reply?: Item;
  end?: ReplyEnd;
  edits?: TurnChange;
  /** The turn whose captured changes the files part tells of; null for none. */ changed?: TurnTiming | null;
  gitlab?: Item[];
  replyActions?: ReplyActions;
  copyClass?: string;
  anchorRef: RefObject<HTMLElement | null>;
}>) {
  const task = useContext(SessionContext) ?? '';
  const asides = useTurnHasAsides(task, end?.turn);
  const [changesReader, setChangesReader] = useState<{
    generation: string;
    open: boolean;
    anchor: HTMLElement | null;
  } | null>(null);
  if (
    changesReader &&
    (replyActions?.active === false || changesReader.generation !== (replyActions?.generation ?? ''))
  )
    setChangesReader(null);
  const timing = changed ?? undefined;
  // Only captured changes with something in them make a chip; "unavailable" or none says nothing.
  const changes =
    timing?.changes && !(timing.changes.status === 'available' && !timing.changes.files && !timing.changes.omitted)
      ? timing.changes
      : undefined;
  // The files on the line are its one button that has only words: the others open the details or have a label.
  const filesButton = () =>
    anchorRef.current?.querySelector<HTMLButtonElement>('button:not([aria-expanded], [aria-label])');
  const showChanges = () =>
    setChangesReader({
      generation: replyActions?.generation ?? '',
      open: true,
      anchor: filesButton() ?? anchorRef.current,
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
  const files: TurnChanges | undefined =
    changes?.status === 'available'
      ? {
          files: changes.files ?? 0,
          added: changes.additions ?? 0,
          removed: changes.deletions ?? 0,
          opens: 'dialog',
          onOpen: () => {
            // Focused first (Safari does not focus a clicked button), so closing the reader brings focus back here.
            filesButton()?.focus();
            showChanges();
          },
        }
      : edits && {
          files: edits.count ?? edits.files.length,
          added: edits.counts?.additions,
          removed: edits.counts?.deletions,
          onOpen: openEdits,
        };
  const hasMenu = !!(end && (own || (end.userItemId && (replyActions?.branch || replyActions?.rewind))));
  // Its row shows only when something is in it; the GitLab chips may still be loading, so an empty row hides itself.
  const actions = end && (
    <span className="flex shrink-0 items-center gap-1 pointer-coarse:ml-0.5 pointer-coarse:gap-5">
      {reply?.text && (
        <span className={cn('flex', copyClass)}>
          <ReplyCopy reply={reply} />
        </span>
      )}
      {hasMenu && (
        <Menu
          trigger={
            <Button data-fork-anchor="" variant="ghost" size="icon-sm" aria-label="Turn actions" tone="neutral">
              <Ellipsis />
            </Button>
          }
        >
          {() => <ActionItems items={menu} />}
        </Menu>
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
  const reader = changesReader && timing && (
    <Suspense fallback={null}>
      <TurnChangesReader
        timing={timing}
        anchor={changesReader.anchor}
        open={changesReader.open}
        onClose={() => setChangesReader((r) => r && { ...r, open: false })}
        onClosed={() => setChangesReader(null)}
        onThreadChanges={replyActions?.threadChanges}
      />
    </Suspense>
  );
  return { actions, chips, reader, files };
}
