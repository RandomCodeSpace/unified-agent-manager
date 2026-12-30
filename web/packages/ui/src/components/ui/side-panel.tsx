// What a panel at the right of a thread takes from the frame around it (task/ThreadFrame.tsx): its head, and its place.
import { usePanelRoom } from '@nodaic/ui';
import { ChevronsLeftRight, ChevronsRightLeft } from 'lucide-react';
import { createContext, useCallback, useContext, type ReactNode, type RefCallback } from 'react';
import { cn } from '../../lib/cn';
import { PlaceContext, markPlace } from '../../lib/panelTabs';
import { restoreScroll } from '../../lib/restoreScroll';
import { Button } from './button';
import { Tip } from './tooltip';

export interface PanelFrame {
  /** The tabs stand above the panel, with what is at the end: the name of the panel goes, and its controls get a row. */
  tabbed: boolean;
  /** Beside the conversation the panel can be wider for a time; null where it has one width. */
  width: { wide: boolean; toggleWide: () => void; button: RefCallback<HTMLButtonElement> } | null;
  /** Expand and Close. */
  end: ReactNode;
}
export const PanelFrameContext = createContext<PanelFrame>({ tabbed: false, width: null, end: null });

/** The panel's wide state, for a panel that offers it in a menu; null where it has one width, also as wide as it can be. */
export function usePanelWidth() {
  const { width } = useContext(PanelFrameContext);
  return usePanelRoom() ? width : null;
}

/** For a panel's scroller: it starts where the reader left it, and says where that is. */
export function useKeptScroll() {
  const place = useContext(PlaceContext);
  return useCallback(
    (el: HTMLElement | null) => {
      if (!el || !place) return;
      const stop = restoreScroll(el, place.top);
      const keep = () => markPlace(place, { top: el.scrollTop });
      el.addEventListener('scroll', keep, { passive: true });
      return () => {
        stop();
        el.removeEventListener('scroll', keep);
      };
    },
    [place],
  );
}

/** Whether the keyboard has no place: nothing is focused, or what is cannot be seen or used. */
export const focusLost = (at: Element | null) =>
  !at?.isConnected || at === document.body || !!at.closest('[hidden], [inert]');

export function PanelWidthButton() {
  const width = usePanelWidth();
  if (!width) return null;
  const label = width.wide ? 'Restore details width' : 'Widen details';
  return (
    <Tip label={label}>
      <Button ref={width.button} size="icon-md" aria-label={label} tone="neutral" onClick={width.toggleWide}>
        {width.wide ? <ChevronsRightLeft /> : <ChevronsLeftRight />}
      </Button>
    </Tip>
  );
}

/** A panel's head. Below tabs its own name goes, for they hold it, and its controls get a row. */
export function PanelHeader({
  before,
  title,
  children,
  ownWidth = false,
  className = 'gap-1.5',
}: Readonly<{
  /** The way back, ahead of the name. */
  before?: ReactNode;
  title: ReactNode;
  children?: ReactNode;
  /** The panel offers its width in a menu of its own. */
  ownWidth?: boolean;
  className?: string;
}>) {
  const { tabbed, end } = useContext(PanelFrameContext);
  if (tabbed)
    return (
      <div className={cn('flex min-h-9 shrink-0 items-center pr-2 pl-3 empty:hidden', className)}>
        {before}
        {children}
      </div>
    );
  return (
    <div className={cn('flex h-header shrink-0 items-center pr-2 pl-3', className)}>
      {before}
      {title}
      {children}
      {!ownWidth && <PanelWidthButton />}
      {end}
    </div>
  );
}
