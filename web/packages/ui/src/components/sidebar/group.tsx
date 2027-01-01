// The menu of a group in the list of threads, at the end of its heading.
import { MoreIcon } from '@nodaic/ui';
import { useState } from 'react';
import { Button } from '../ui/button';
import { useWindows } from '../ui/late';

export function GroupButton({ id, name }: Readonly<{ id: string; name: string }>) {
  const [asked, setAsked] = useState(false);
  const windows = useWindows(asked, asked, () => setAsked(false));
  const button = (
    <Button
      size="icon-sm"
      tone="neutral"
      className="pointer-coarse:size-11"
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
