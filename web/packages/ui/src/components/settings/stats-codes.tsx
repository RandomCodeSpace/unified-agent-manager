import { Dialog, QrCode } from '@nodaic/ui';
import { useEffect, useId, useState } from 'react';
import { describeError } from '../../api';
import { statsCodes } from '../../lib/statsCodes';
import { Button } from '../ui/button';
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
  const [full, setFull] = useState(false);
  const [single, setSingle] = useState<number | null>(null);
  const drawing =
    codes &&
    (single === null ? (
      <QrCode size="fill" value={codes} label={`${codes.length} QR codes with the counts`} />
    ) : (
      <QrCode size="fill" value={codes[single]} label={`Code ${single + 1} of ${codes.length}`} />
    ));
  return (
    <section aria-label="Session stats as QR codes" aria-describedby={about} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" onClick={onClose}>
          Back to the stats
        </Button>
        {codes && (
          <Button size="sm" variant="secondary" onClick={() => setFull(true)}>
            Full window
          </Button>
        )}
      </div>
      <p id={about} className="text-caption text-muted">
        Take one picture with all four codes. They hold the same data as Copy. They include counts, settings and names
        of models and tools, with no text of a thread.
      </p>
      {error ? (
        <Note tone="error" role="alert">
          Could not make the codes: {error}
        </Note>
      ) : codes ? (
        <>
          <div className="flex flex-wrap gap-2">
            {codes.map((code, i) => (
              <Button
                size="xs"
                key={code}
                onClick={() => {
                  setSingle(i);
                  setFull(true);
                }}
              >
                Enlarge code {i + 1}
              </Button>
            ))}
          </div>
          <div className="mx-auto w-full max-w-3xl">{!full && drawing}</div>
          {full && (
            <Dialog
              open
              onOpenChange={(open) => {
                if (!open) {
                  setFull(false);
                  setSingle(null);
                }
              }}
              title="Session stats as QR codes"
              size="full"
            >
              <div className="mx-auto w-full max-w-[calc(100dvh-6rem)]">{drawing}</div>
            </Dialog>
          )}
        </>
      ) : (
        <Skeleton label="Making the codes…" rows={4} />
      )}
    </section>
  );
}
