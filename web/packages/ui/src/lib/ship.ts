// Ship: a Thread's work on its way to a merged pull or merge request, in the few words its row shows.
import type { SessionSummary, Ship } from '../api';

const WAITING: Record<string, string> = {
  approval: 'Waiting for approval',
  draft: 'Waiting: still a draft',
  discussions: 'Waiting for open discussions',
  policy: 'Waiting: blocked by a rule',
};

/** What a Thread with a stuck Ship says in place of Finished. */
export const SHIP_STUCK = 'Ship stuck';

/** Whether a Ship is stuck and waits for the owner: the one state that counts as "needs you". */
export const shipStuck = (s: Pick<SessionSummary, 'ship'>) => s.ship?.state === 'needs_you' && !s.ship.held;

/** "Fixing checks (round 1 of 2)": what the Ship does or waits for now. A stuck one says only that; its reason is a line of its own. */
export function shipWords(ship: Ship): string {
  if (ship.held) return ship.held === 'budget' ? 'On hold: budget reached' : 'On hold: stopped';
  const round = ship.round ? ` (round ${ship.round} of ${ship.of})` : '';
  switch (ship.state) {
    case 'opening':
      return 'Opening';
    case 'checks':
      return 'Checks running';
    case 'fixing':
      if (!round) return 'Working on it';
      return (ship.reason === 'discussions' ? 'Answering review' : 'Fixing checks') + round;
    case 'conflict':
      return `Conflict${round}`;
    case 'waiting':
      return WAITING[ship.reason ?? ''] ?? 'Waiting';
    case 'ready':
      return 'Ready to merge';
    case 'merging':
      return 'Merging';
    case 'merged':
      return 'Merged';
    case 'needs_you':
      return 'Needs you';
  }
}

/** Whether a Ship runs: Stop shipping is offered instead of Ship. */
export const shipping = (s: Pick<SessionSummary, 'ship'>) => !!s.ship && s.ship.state !== 'merged';
