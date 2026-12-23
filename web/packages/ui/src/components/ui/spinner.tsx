import { cn } from '../../lib/cn';

/**
 * A 12px ring, 2px wide (`activity` by default; a caller's `border-*` recolours it), open over a quarter. The quarter
 * shows its track: a copy of the ring at 22%, turned a quarter, so it takes whatever colour the ring has. Still under
 * reduced motion.
 */
export function Spinner({ className }: Readonly<{ className?: string }>) {
  return (
    <span
      aria-hidden="true"
      data-spinner=""
      className={cn(
        "relative inline-block size-3 shrink-0 animate-spin rounded-full border-2 border-activity border-r-transparent motion-reduce:animate-none before:absolute before:-inset-0.5 before:rotate-90 before:rounded-full before:border-2 before:border-inherit before:opacity-22 before:content-[''] forced-colors:border-r-[Canvas]",
        className,
      )}
    />
  );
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
