// The way back above the message field, for a thread that was settled or archived without a row to say it in.
import { List, ListItem } from '@nodaic/ui';
import { taskName } from '../../api';
import { PUT_AWAY, type PutAway } from '../../lib/undo';
import type { Undo } from './PageNotices';

export function UndoLine({ last, undo, end }: Readonly<Undo & { last: PutAway }>) {
  return (
    <List compact className="mx-2">
      <ListItem
        key={`${last.kind} ${last.was.id}`}
        title={taskName(last.was) || 'New thread'}
        gone={{ ...PUT_AWAY[last.kind], onUndo: () => undo(last), onEnd: () => end(last) }}
      />
    </List>
  );
}
