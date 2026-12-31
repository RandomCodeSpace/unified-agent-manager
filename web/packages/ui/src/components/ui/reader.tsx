import { Reader, type ReaderProps } from '@nodaic/ui';
import { useContext, useEffect, useEffectEvent, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { CoveredContext } from '../../lib/covered';
import { PHONE } from '../../lib/phone';
import { useLeave } from '../../lib/visit';
import { useMedia } from '../common/primitives';

/**
 * The details of a part of the Thread, in a panel beside that part (`anchor`), on a phone from the bottom (DESIGN.md
 * Floating panels). It stands outside the pane that a view makes inert, and a fragment (Back, an edited URL) can open the
 * view under it: then it closes.
 */
export function AnchoredReader({
  open,
  onClose,
  title,
  hints,
  className,
  ...props
}: Readonly<
  Pick<
    ReaderProps,
    | 'id'
    | 'anchor'
    | 'showAnchor'
    | 'aside'
    | 'aria-describedby'
    | 'description'
    | 'actions'
    | 'hints'
    | 'className'
    | 'initialFocus'
    | 'finalFocus'
    | 'onClosed'
  > & {
    title: ReactNode;
    open: boolean;
    onClose: () => void;
    children: ReactNode;
  }
>) {
  const phone = useMedia(PHONE);
  const covered = useContext(CoveredContext);
  const close = useEffectEvent(onClose);
  useEffect(() => {
    if (covered && open) close();
  }, [covered, open]);
  useLeave(() => open && onClose());
  return (
    <Reader
      {...props}
      // A low window gives it nearly its whole height.
      className={cn('[@media(max-height:700px)]:max-h-[calc(100dvh-60px)]', className)}
      title={title}
      hints={phone ? undefined : hints}
      open={open}
      onOpenChange={(next) => !next && onClose()}
    />
  );
}
