import type { SessionSummary } from '../api';
import { shipActions, useTaskActions } from './taskActions';
import { Button } from './ui/button';
import { AlertDialog } from './ui/dialog';
import type { useShipConfirm } from '../lib/useShipConfirm';

/** Ship and Stop shipping in the head of Changes; nothing for a Thread that cannot ship. A narrow panel keeps the glyphs. */
export function ShipButton({ session }: Readonly<{ session: SessionSummary }>) {
  return shipActions(session, useTaskActions()).map((action) => (
    <Button
      key={action.key}
      size="md"
      aria-label={action.label}
      title={action.label}
      disabled={action.disabled}
      className="text-muted"
      onClick={action.onSelect}
    >
      {action.icon}
      <span className="@max-[520px]/changes:sr-only">{action.label}</span>
    </Button>
  ));
}

/**
 * Ship's one question. The click is the permission to push and to merge, in every permission mode, so the text says
 * both; the second choice opens the request and leaves the merge to the owner.
 */
export function ShipDialog({
  target,
  open,
  onOpenChange,
  onClosed,
  onShip,
}: Readonly<
  ReturnType<typeof useShipConfirm>['shipConfirm'] & {
    onShip: (id: string, merge: boolean, accept?: string) => void;
  }
>) {
  if (!target) return null;
  const { session, anchor } = target;
  const theirs = session.ship?.theirs;
  const accept = theirs
    ? `The request has ${theirs} ${theirs === 1 ? 'commit that is' : 'commits that are'} not from this thread. Ship accepts them. `
    : '';
  // A review counts for the branch it was made for.
  const faulty = session.ship?.base === session.ship_base ? session.ship?.accept_review : undefined;
  const found = session.ship?.unreviewed
    ? 'The review by a second model was not done for the newest commit. Ship merges it without one. '
    : 'The review by a second model found faults in the newest commit; they are in the thread. Ship accepts them. ';
  const faults = faulty ? found : '';
  const go = (merge: boolean) => {
    onOpenChange(false);
    onShip(session.id, merge, merge ? faulty : undefined);
  };
  return (
    <AlertDialog
      open={open}
      onOpenChange={onOpenChange}
      onClosed={onClosed}
      anchor={anchor}
      title="Ship this thread?"
      description={`${accept}${faults}The agent commits this thread's work, pushes ${session.branch} and opens a request into ${session.ship_base}. UAM merges it when its checks pass. You allow the push and the merge now, in every permission mode.`}
      confirmLabel="Ship"
      danger={false}
      onConfirm={() => go(true)}
      aside={
        <Button size="sm" variant="ghost" className="mr-auto -ml-1.5 text-muted" onClick={() => go(false)}>
          Open it, do not merge
        </Button>
      }
    />
  );
}
