import { Check, Copy, Ellipsis, FileDiff, GitBranch, RotateCcw } from 'lucide-react';
import { Suspense, lazy, useContext, useState, type RefObject } from 'react';
import type { Item, TodoCounts } from '../../api';
import { useCopied } from '../../lib/clipboard';
import { cn } from '../../lib/cn';
import { lineCountsText } from '../../lib/cost';
import { todoTally } from '../../lib/todos';
import { AsideChip, useTurnHasAsides } from '../AskAside';
import { LineCounts, SessionContext } from '../common';
import { useDetailVisibility, useWholeText } from '../Details';
import { TurnStrip } from '../GitLabStrip';
import { todoBlocks } from '../StatusLine';
import { TurnTodo } from '../Todos';
import type { Block } from '../ui/blocks';
import { Button } from '../ui/button';
import { PHONE } from '../ui/dialog';
import { Menu, type ActionItem } from '../ui/menu';
import { Tip } from '../ui/tooltip';
import type { ReplyActions, ReplyEnd, TurnChange } from './shared';

const TurnChangesReader = lazy(() => import('../TurnChanges').then((m) => ({ default: m.TurnChangesReader })));

/** A turn's todo counts as the strip's blocks; once the turn ended nothing works on the list, so in progress keeps its glyph without the accent. */
function turnTodoBlocks(counts: TodoCounts, stopped: boolean): Block[] {
  return todoBlocks(todoTally(counts)).map((block) =>
    stopped && block.key === 'in_progress' ? { ...block, tone: 'none' } : block,
  );
}

/** The turn's one total change chip: "2 files" (with "+52 −3" when the counts are known), never a file's name. */
function ChangedChip({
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
  const label = `Changed ${files} ${files === 1 ? 'file' : 'files'}${additions !== undefined ? ` ${lineCountsText(additions, deletions ?? 0)}` : ''}`;
  const body = (
    <>
      <FileDiff aria-hidden="true" className="size-3 shrink-0 text-muted" />
      {files} {files === 1 ? 'file' : 'files'}
      {additions !== undefined && (
        <>
          {' '}
          <LineCounts additions={additions} deletions={deletions ?? 0} />
        </>
      )}
    </>
  );
  const chip =
    'relative inline-flex h-6 items-center gap-1.5 rounded-sm bg-fill px-2 text-caption whitespace-nowrap tabular-nums text-ink';
  // Focused first (Safari does not focus a clicked button), so closing what it opens brings focus back here.
  return onClick ? (
    <Button
      variant="secondary"
      size="xs"
      data-turn-changes=""
      aria-haspopup={expanded === undefined ? undefined : 'dialog'}
      aria-expanded={expanded}
      aria-label={label}
      title={label}
      className="gap-1.5 px-2 font-normal tabular-nums aria-expanded:bg-fill-strong [&_svg]:size-3"
      onClick={(e) => {
        e.currentTarget.focus();
        onClick(e.currentTarget);
      }}
    >
      {body}
    </Button>
  ) : (
    <span className={chip} title={label}>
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
  return (
    <Tip label={copied ? 'Copied' : 'Copy message'}>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={copied ? 'Copied' : 'Copy message'}
        className={cn(
          'text-faint transition-colors duration-100 hover:text-ink focus-visible:text-ink',
          copied && 'text-success',
        )}
        onClick={run}
      >
        {copied ? <Check className="animate-glyph-in" /> : <Copy />}
      </Button>
    </Tip>
  );
}

/**
 * What an ended turn left, in its card's head (DESIGN.md turn card): `actions` (copy the reply, the
 * turn's menu) at the head row's end, `chips` (the turn's total change, its todo list, the GitLab
 * items it touched, its asides) in a row under it. Nothing the turn did not produce shows: no
 * change, no chip. A turn still running or without a reply has only its change chip.
 */
export function useTurnOutcome({
  reply,
  end,
  edits,
  gitlab,
  replyActions,
  anchorRef,
}: Readonly<{
  reply?: Item;
  end?: ReplyEnd;
  edits?: TurnChange;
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
  const timing = end?.timing;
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
  const menu: ActionItem[] = end
    ? [
        ...(changes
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
        ...(changes && openEdits
          ? [{ key: 'turn-files', label: "This turn's files in Changes", icon: <FileDiff />, onSelect: openEdits }]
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
  const changeChip =
    changes?.status === 'available' ? (
      <ChangedChip
        files={changes.files ?? 0}
        additions={changes.additions ?? 0}
        deletions={changes.deletions ?? 0}
        expanded={!!changesReader?.open}
        onClick={showChanges}
      />
    ) : edits ? (
      <ChangedChip
        files={edits.files.length}
        additions={edits.counts?.additions}
        deletions={edits.counts?.deletions}
        onClick={openEdits}
      />
    ) : null;
  const hasMenu = !!(end && (changes || (end.userItemId && (replyActions?.branch || replyActions?.rewind))));
  // Its row shows only when something is in it; the GitLab chips may still be loading, so an empty row hides itself.
  const actions = end && (
    <span className="-mr-1.5 flex shrink-0 items-center gap-0.5">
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
  const chips = (
    <>
      {changeChip}
      {timing?.todo?.total ? (
        <TurnTodo timing={timing} blocks={turnTodoBlocks(timing.todo, timing.state !== 'working')} />
      ) : null}
      {end && gitlab && <TurnStrip items={gitlab} />}
      {asides && <AsideChip task={task} turn={end!.turn} sep={false} />}
    </>
  );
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
  return { actions, chips, reader, changed: !!changeChip };
}
