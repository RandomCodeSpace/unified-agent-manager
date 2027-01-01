import { Checkbox, ConfirmDialog, DescriptionList, Note, PaneQuestion, Text } from '@nodaic/ui';
import { useEffect, useState } from 'react';
import { useApi } from '../ApiContext';
import type { SessionSummary, Uncommitted } from '../api';
import { plural } from '../lib/plural';
import { shipping } from '../lib/ship';
import type { useShipConfirm } from '../lib/useShipConfirm';
import { unreadWords } from '../lib/useUnsavedGuard';
import { shipActions } from './shipActions';
import { useTaskActions } from './taskActions';
import { Button } from './ui/button';

/** What the request has that Ship would accept with the click. */
function accepted(session: SessionSummary, merge: boolean) {
  const { ship } = session;
  const theirs = ship?.theirs;
  // A review counts for the branch it was made for.
  const review = merge && ship?.base === session.ship_base ? ship?.accept_review : undefined;
  const words = [
    ...(theirs
      ? [
          `The request has ${theirs} ${theirs === 1 ? 'commit that is' : 'commits that are'} not from this thread. Ship accepts them.`,
        ]
      : []),
    ...(review
      ? [
          ship?.unreviewed
            ? 'The review by a second model was not done for the newest commit. Ship merges it without one.'
            : 'The review by a second model found faults in the newest commit; they are in the thread. Ship accepts them.',
        ]
      : []),
  ];
  return { review, words };
}

/** What the agent commits: the files that are in no commit, and the commits that are on no remote. */
function CommitWords({
  left,
  unpushed,
  onAgain,
}: Readonly<{ left: Uncommitted | 'failed' | null; unpushed: number; onAgain: () => void }>) {
  if (!left) return '…';
  const commits = unpushed ? plural(unpushed, 'commit') : '';
  const total = left === 'failed' ? 0 : left.total;
  const files = total ? plural(total, 'file') + (commits && `, on top of ${commits}`) : '';
  if (left !== 'failed' && !left.incomplete)
    return files || (commits ? `Nothing new, ${commits} to push` : 'Nothing new');
  return (
    <>
      {files ? `At least ${files}. ` : ''}
      {unreadWords(total > 0)}
      {!files && commits && ` ${commits} to push.`}{' '}
      <Button size="xs" variant="secondary" onClick={onAgain}>
        Try again
      </Button>
    </>
  );
}

/**
 * Ship's one question. The click is the permission to push and to merge, in every permission mode, so the text says
 * both; without the check mark the request opens and the merge stays the owner's.
 */
function useShipQuestion(session: SessionSummary | undefined, open: boolean, onUncommitted?: (total: number) => void) {
  const api = useApi();
  const { shipNow } = useTaskActions();
  const [merge, setMerge] = useState(true);
  const [left, setLeft] = useState<Uncommitted | 'failed' | null>(null);
  const [tries, setTries] = useState(0);
  const id = open ? session?.id : undefined;
  useEffect(() => {
    if (!id) return;
    let over = false;
    api.uncommitted(id).then(
      (now) => {
        if (over) return;
        setLeft(now);
        onUncommitted?.(now.total);
      },
      () => over || setLeft('failed'),
    );
    return () => {
      over = true;
      setLeft(null);
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- only re-read when the question opens, and at a press
  }, [api, id, tries]);
  useEffect(() => (id ? () => setMerge(true) : undefined), [id]);
  if (!session) return null;
  const { review, words } = accepted(session, merge);
  return {
    title: 'Ship this thread?',
    confirmLabel: 'Ship',
    errorText: 'It did not start.',
    onConfirm: () => shipNow?.(session.id, merge, review),
    children: (
      <div className="flex flex-col gap-3">
        {words.length > 0 && <Note tone="warning">{words.join(' ')}</Note>}
        <DescriptionList
          compact
          items={[
            {
              key: 'commit',
              label: 'Commit',
              value: (
                <CommitWords
                  left={left}
                  unpushed={session.git_pending?.unpushed ?? 0}
                  onAgain={() => setTries((n) => n + 1)}
                />
              ),
            },
            { key: 'push', label: 'Push', value: <code>{session.branch}</code> },
            {
              key: 'request',
              label: 'Request',
              value: (
                <>
                  into <code>{session.ship_base}</code>
                </>
              ),
            },
          ]}
        />
        <Checkbox checked={merge} onCheckedChange={setMerge}>
          Merge when the checks pass
        </Checkbox>
        <Text size="s" tone="neutral">
          Ship is your permission for the push{merge && ' and the merge'}, in every permission mode.
        </Text>
      </div>
    ),
  } as const;
}

/** Ship and Stop shipping at the foot of Changes; nothing for a Thread that cannot ship. */
export function ShipButton({
  session,
  onUncommitted,
}: Readonly<{ session: SessionSummary; onUncommitted?: (total: number) => void }>) {
  const [open, setOpen] = useState(false);
  const question = useShipQuestion(session, open, onUncommitted);
  return shipActions(session, useTaskActions()).map((action) =>
    action.key === 'ship' && question ? (
      <PaneQuestion
        key={action.key}
        open={open}
        onOpenChange={setOpen}
        trigger={
          // While the question is open, its own button is the strong one.
          <Button variant={open || shipping(session) ? 'secondary' : 'primary'} disabled={action.disabled && !open}>
            {action.label}
          </Button>
        }
        {...question}
      />
    ) : (
      <Button key={action.key} variant="secondary" disabled={action.disabled} onClick={action.onSelect}>
        {action.label}
      </Button>
    ),
  );
}

/** The same question from the Thread's menu, beside the control that asked. */
export function ShipDialog({
  session,
  anchor,
  open,
  onOpenChange,
  onClosed,
}: Readonly<Omit<ReturnType<typeof useShipConfirm>['shipConfirm'], 'target'>> & {
  session?: SessionSummary;
  anchor: Element | null;
}) {
  const question = useShipQuestion(session, open);
  return (
    question && (
      <ConfirmDialog open={open} onOpenChange={onOpenChange} onClosed={onClosed} anchor={anchor} {...question} />
    )
  );
}
