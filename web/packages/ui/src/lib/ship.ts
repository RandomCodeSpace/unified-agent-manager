// Ship: a Thread's work on its way to a merged pull or merge request, in the few words its row shows.
import type { SessionSummary, Ship } from '../api';

const WAITING: Record<string, string> = {
  approval: 'Waiting for approval',
  draft: 'Waiting: still a draft',
  discussions: 'Waiting for open discussions',
  policy: 'Waiting: blocked by a rule',
};

const FIXING: Record<string, string> = {
  discussions: 'Answering review',
  commits: 'Pushing commits',
  files: 'Checking changed files',
  review: 'Checking findings',
};
const HELD = {
  budget: 'On hold: budget reached',
  stopped: 'On hold: stopped',
  queue: 'On hold: queue paused',
};

/** What a Thread with a stuck Ship says in place of its resting state. */
export const SHIP_STUCK = 'Ship stuck';

/** Whether a Ship is stuck and waits for the owner: the one state that counts as "needs you". */
export const shipStuck = (s: Pick<SessionSummary, 'ship'>) => s.ship?.state === 'needs_you' && !s.ship.held;

/** "Fixing checks (round 1 of 2)": what the Ship does or waits for now. A stuck one says only that; its reason is a line of its own. */
export function shipWords(ship: Ship): string {
  if (ship.held) return HELD[ship.held];
  const round = ship.round ? ` (round ${ship.round} of ${ship.of})` : '';
  switch (ship.state) {
    case 'opening':
      return 'Opening';
    case 'checks':
      return ship.reason === 'review' ? 'Reviewing' : 'Checks running';
    case 'fixing':
      if (!round) return 'Working on it';
      return (FIXING[ship.reason ?? ''] ?? 'Fixing checks') + round;
    case 'conflict':
      return `Conflict${round}`;
    case 'waiting':
      return WAITING[ship.reason ?? ''] ?? 'Waiting';
    case 'ready':
      return 'Ready to merge';
    case 'merging':
      return ship.reason === 'refused' ? 'Merge refused, trying again' : 'Merging';
    case 'merged':
      return 'Merged';
    case 'needs_you':
      return 'Needs you';
  }
}

/** Whether a Ship runs: Stop shipping is offered instead of Ship. */
export const shipping = (s: Pick<SessionSummary, 'ship'>) => !!s.ship && s.ship.state !== 'merged';
