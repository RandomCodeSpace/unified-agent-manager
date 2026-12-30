import { Dialog, QrCode } from '@nodaic/ui';
import { useEffect, useId, useState } from 'react';
import { describeError } from '../../api';
import { statsCodes } from '../../lib/statsCodes';
import { Note, Skeleton } from '../common';

/** All the counts in four QR codes that fit one picture. */
export function StatsCodes({ lines, onClose }: Readonly<{ lines: string; onClose: () => void }>) {
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState('');
  const about = useId();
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
      aria-describedby={about}
      size="content"
    >
      <div className="flex flex-col">
        <p id={about} className="text-pretty text-caption text-muted max-lg:w-0 max-lg:min-w-full lg:whitespace-nowrap">
          Let the four codes fill the picture. They hold what Copy gives: counts, settings and names of models and
          tools, no text of a thread.
        </p>
        {error ? (
          <Note tone="error" role="alert">
            Could not make the codes: {error}
          </Note>
        ) : codes ? (
          <div className="mt-2 self-center max-sm:-mx-2 max-sm:self-stretch sm:-mb-2">
            <QrCode
              size="fill"
              value={codes}
              label={`${codes.length} QR codes with the counts`}
              className="sm:w-[min(calc(var(--app-height,100dvh)-130px),calc(100vw-80px))]"
            />
          </div>
        ) : (
          <Skeleton label="Making the codes…" rows={4} />
        )}
      </div>
    </Dialog>
  );
}
