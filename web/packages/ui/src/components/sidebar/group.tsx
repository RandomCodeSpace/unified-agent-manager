// The heading of a group in the list of threads: what stands beside its name, and its menu. Nodaic's `Rows` has no place
// for a button in a heading, only for an icon. So the icon puts the button into the heading, next to the one that folds.
import { MoreIcon } from '@nodaic/ui';
import { Layers, Pin } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '../ui/button';
import { useWindows } from '../ui/late';

/** What the heading says of its threads, in the color of the state. */
export type GroupTone = 'attention' | 'work' | undefined;

const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();

export function GroupMark({
  id,
  name,
  pinned,
  tone,
}: Readonly<{ id: string; name: string; pinned: boolean; tone: GroupTone }>) {
  const own = useRef<HTMLSpanElement>(null);
  const [head, setHead] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const at = own.current!.closest('li')!;
    const ground = at.closest<HTMLElement>('.nd-items-ground');
    at.dataset['tone'] = tone ?? '';
    // The look of a group (index.css). A pinned thread that is alone stands on a ground too.
    if (ground) ground.dataset['group'] = '';
    setHead(at);
  }, [tone]);
  return (
    <>
      <span ref={own} className="group-tile">
        {pinned ? <Pin aria-hidden="true" /> : <Layers aria-hidden="true" />}
      </span>
      {head &&
        createPortal(
          // For React it is in the heading, whose press folds the group.
          // eslint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events -- it only keeps the events of the menu from the heading.
          <span className="group-menu" onClick={stop} onDoubleClick={stop} onKeyDown={stop} onFocus={stop}>
            <GroupButton id={id} name={name} />
          </span>,
          head,
        )}
    </>
  );
}

function GroupButton({ id, name }: Readonly<{ id: string; name: string }>) {
  const [asked, setAsked] = useState(false);
  const windows = useWindows(asked, asked, () => setAsked(false));
  const button = (
    // The list is one stop of Tab. By key, the menu of a thread has what changes its group.
    <Button
      size="icon-sm"
      tone="neutral"
      className="pointer-coarse:size-11"
      tabIndex={-1}
      aria-label={`Group ${name}`}
      aria-haspopup="menu"
    >
      <MoreIcon />
    </Button>
  );
  // Its code comes with the first press, and it opens then.
  if (windows) return <windows.GroupMenu id={id} trigger={button} />;
  return <span onClickCapture={() => setAsked(true)}>{button}</span>;
}
