import { Spinner as NodaicSpinner } from '@nodaic/ui';
import { cn } from '../../lib/cn';

/** A turning ring in the colour of the words beside it, which say what it waits for. */
export function Spinner({ className }: Readonly<{ className?: string }>) {
  return <NodaicSpinner data-spinner="" className={className} />;
}

/**
 * A running step's mark: three `activity` dots that light in turn (opacity only), so it moves without
 * reading as a second ring; still under reduced motion.
 */
export function StepDots({ className }: Readonly<{ className?: string }>) {
  return (
    <span
      aria-hidden="true"
      data-step-mark=""
      className={cn('inline-flex size-3.5 shrink-0 items-center justify-center gap-[2px] text-activity', className)}
    >
      <span
        data-step-dot=""
        className="size-[3px] animate-step rounded-full bg-current forced-colors:bg-[CanvasText] motion-reduce:animate-none"
      />
      <span
        data-step-dot=""
        className="size-[3px] animate-step rounded-full bg-current forced-colors:bg-[CanvasText] [animation-delay:-600ms] motion-reduce:animate-none"
      />
      <span
        data-step-dot=""
        className="size-[3px] animate-step rounded-full bg-current forced-colors:bg-[CanvasText] [animation-delay:-300ms] motion-reduce:animate-none"
      />
    </span>
  );
}
