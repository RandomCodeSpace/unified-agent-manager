// The line at the end of the list on Home and Search. It changes the width of the sidebar, as the line beside a thread does.
import { ResizeHandle } from '@nodaic/ui';
import { NORMAL_SIDE, chooseSideWidth, sideLimits } from '../../lib/sideWidth';

export const ListEdge = ({ side }: Readonly<{ side: number }>) => (
  <ResizeHandle
    label="Threads"
    className="left-[calc(var(--list)-4.5px)]"
    value={side}
    onValueChange={chooseSideWidth}
    {...sideLimits()}
    normal={NORMAL_SIDE}
  />
);
