// What a tab of the panel at the right of a thread takes from the frame around it (task/ThreadFrame.tsx): the line at its
// top, and its place.
import { Text } from '@nodaic/ui';
import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { isBehind } from '../../lib/behind';
import { cn } from '../../lib/cn';
import { PlaceContext, markPlace, type PanelPlace } from '../../lib/threadPanel';
import { restoreScroll } from '../../lib/restoreScroll';

export interface PanelFrame {
  /** The four tabs stand above it, with what is at their end. A narrow window has no tabs. */
  tabbed: boolean;
  /** Full width and Close. */
  end: ReactNode;
  /** The place of the message field at the foot of a tab, while the panel covers the conversation. */
  field?: ReactNode;
  /** What Escape does: the full width ends, else the panel closes. For a field whose text stays when the panel closes. */
  leave?: () => void;
}
export const PanelFrameContext = createContext<PanelFrame>({ tabbed: false, end: null });

/** For the part that scrolls: it starts where the reader left it, and says where that is. */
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

/** The same for a log. It goes to its end each time it comes, and only a reader who went up has a place to find again. */
export function useKeptLog(log: RefObject<HTMLElement | null>) {
  const tab = useContext(PlaceContext);
  const [own] = useState<PanelPlace>(() => ({ top: 0 }));
  const place = tab ?? own;
  useLayoutEffect(() => {
    const el = log.current;
    if (!el) return;
    const keep = () => {
      const held = el.scrollHeight - el.clientHeight - el.scrollTop > 4;
      markPlace(place, { held, top: held ? Math.max(el.scrollTop, 1) : 0 });
    };
    el.addEventListener('scroll', keep, { passive: true });
    // The log goes to its end as it draws its lines, so the reader's place comes after that, and before the picture.
    queueMicrotask(() => {
      if (place.held) el.scrollTo({ top: place.top });
    });
    return () => el.removeEventListener('scroll', keep);
  }, [log, place]);
}

/** Whether the keyboard has no place: nothing is focused, or what is cannot be seen or used. */
export const focusLost = (at: Element | null) =>
  !at?.isConnected || at === document.body || isBehind(at) || !!at.closest('[hidden]');

/** The line at the top of a tab: what shows, and what can be done with it. Without tabs above it Close is at its end. */
export function PanelBar({ children, className }: Readonly<{ children?: ReactNode; className?: string }>) {
  const { tabbed, end } = useContext(PanelFrameContext);
  return (
    <div
      className={cn(
        // The name at its start is a button, whose words are in line with what is below.
        'flex shrink-0 items-center gap-1 pr-2 pl-0.5',
        tabbed ? 'min-h-9' : 'min-h-header',
        className,
      )}
    >
      {children}
      {!tabbed && end}
    </div>
  );
}

/** One line of words in a tab, for example below the line at its top. */
export function PanelLine({ children, className }: Readonly<{ children: ReactNode; className?: string }>) {
  return (
    <div role="status" className={cn('shrink-0 px-3 py-1.5', className)}>
      <Text as="div" size="s" tone="neutral" className="flex flex-wrap items-center gap-x-2">
        {children}
      </Text>
    </div>
  );
}
