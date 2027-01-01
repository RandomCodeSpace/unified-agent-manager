// The place of the pages over the thread, Routines and the pages of a project, and of the window Settings. Their code is off the
// first load and comes with the first one that opens, or before that as soon as the page is idle (behindHome.ts).
import { useState, type ComponentProps } from 'react';
import { readAhead, useLateCode } from '../../lib/useLateCode';
import { ViewLoading } from '../Panes';

const load = () => import('./CoverPages');
export const readCovers = () => readAhead(load);

type Props = ComponentProps<Awaited<ReturnType<typeof load>>['CoverPages']>;

export function Covers({ onLost, ...pages }: Props & Readonly<{ onLost: () => void }>) {
  const { page } = pages.view;
  const open = !!page;
  // From the first one on it stays: it keeps what is written and not saved. Code that did not come is asked for again
  // with the next one.
  const [here, setHere] = useState(false);
  const code = useLateCode((open || here) && load, () => {
    pages.onClose();
    onLost();
  });
  if (code && !here) setHere(true);
  if (code) return <code.CoverPages {...pages} />;
  return (
    // Settings is a window: the page stays in sight until it is here.
    open &&
    page.kind !== 'settings' && (
      <div className="absolute inset-0 flex flex-col bg-canvas">
        <ViewLoading leading={pages.leading} />
      </div>
    )
  );
}
