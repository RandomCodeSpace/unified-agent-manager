import { Spinner as NodaicSpinner, type Tone } from '@nodaic/ui';

/** A turning ring in the colour of the words beside it, which say what it waits for, or in a `tone`. */
export function Spinner({ tone, className }: Readonly<{ tone?: Tone; className?: string }>) {
  return <NodaicSpinner tone={tone} className={className} />;
}
