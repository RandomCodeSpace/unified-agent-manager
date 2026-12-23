import { useEffect, useState } from 'react';
import { encode } from 'uqr';
import { describeError } from '../../api';
import { statsCodes } from '../../lib/statsCodes';
import { Note, Skeleton } from '../common';
import { Dialog } from '../ui/dialog';

function Code({ text, label }: Readonly<{ text: string; label: string }>) {
  const { size, data } = encode(text, { ecc: 'L', border: 4 });
  const dots = data.flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : ''))).join('');
  // Black on white in each theme: a camera reads no other pair as well.
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      className="size-full"
    >
      <path fill="#fff" d={`M0 0h${size}v${size}h-${size}z`} />
      <path fill="#000" d={dots} />
    </svg>
  );
}

/** All the counts in four QR codes that fit one picture. */
export function StatsCodes({ lines, onClose }: Readonly<{ lines: string; onClose: () => void }>) {
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let over = false;
    statsCodes(lines).then(
      (made) => over || setCodes(made),
      (e: unknown) => over || setError(describeError(e)),
    );
    return () => {
      over = true;
    };
  }, [lines]);
  return (
    <Dialog
      open
      onOpenChange={(open) => open || onClose()}
      title="Session stats as QR codes"
      className="max-w-none sm:w-fit"
    >
      <div className="flex flex-col gap-3">
        <p className="text-caption text-muted">
          Let the four codes fill the picture. They hold what Copy gives: counts, settings and names of models and
          tools, no text of a thread.
        </p>
        {error ? (
          <Note tone="error" role="alert">
            Could not make the codes: {error}
          </Note>
        ) : codes ? (
          <div className="grid aspect-square w-full grid-cols-2 self-center sm:w-[min(calc(var(--app-height,100dvh)-160px),calc(100vw-80px))]">
            {codes.map((text, i) => (
              <Code key={i} text={text} label={`Code ${i + 1} of ${codes.length}`} />
            ))}
          </div>
        ) : (
          <Skeleton label="Making the codes…" rows={4} />
        )}
      </div>
    </Dialog>
  );
}
