import { CodeBlock } from '@nodaic/ui';
import type { OutputLine } from '../api';

/**
 * A running command's newest output lines (DESIGN.md live step), oldest first: 10 at most, in a box that stays at the
 * newest one. A stderr line says "stderr" as well as taking the error tone, so colour is not the only sign. It is not a
 * live region: a screen reader would read every line as it arrives.
 */
export function LiveOutput({ lines }: Readonly<{ lines?: OutputLine[] }>) {
  if (!lines?.length) return null;
  return (
    <CodeBlock
      translate="no"
      aria-label="Live output, last lines"
      variant="quiet"
      copy="none"
      wrap="anywhere"
      height="small"
      follow
      fit
      code={lines.slice(-10).map((line) =>
        line.err
          ? [
              { text: 'stderr ', tone: 'danger' as const },
              { text: line.text || ' ', tone: 'danger' as const },
            ]
          : [{ text: line.text || ' ' }],
      )}
    />
  );
}
