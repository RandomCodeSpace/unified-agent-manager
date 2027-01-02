import { Dialog, QrCode } from '@nodaic/ui';
import { useEffect, useId, useRef, useState } from 'react';
import { describeError } from '../../api';
import { statsCodes } from '../../lib/statsCodes';
import { Button } from '../ui/button';
import { Note, Skeleton } from '../common';
import { Page } from './parts';

/** What the codes are, behind the info icon of the page. */
const ABOUT =
  'Take one picture with all four codes. They hold the same data as Copy. They include counts, settings and names of models, tools and well-known programs, with no text of a thread.';

/** All the counts in four QR codes that fit one picture. */
export function StatsCodes({ lines, onClose }: Readonly<{ lines: string; onClose: () => void }>) {
  const about = useId();
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState('');
  const back = useRef<HTMLButtonElement>(null);
  // The button that opened the codes is gone.
  useEffect(() => back.current?.focus(), []);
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
    <Page
      part="QR codes"
      info={ABOUT}
      tools={
        <>
          <Button size="sm" variant="secondary" disabled={!codes} onClick={() => setFull(true)}>
            Full window
          </Button>
          <Button ref={back} size="sm" variant="secondary" onClick={onClose}>
            Back to the stats
          </Button>
        </>
      }
    >
      <section aria-label="Session stats as QR codes" aria-describedby={about} className="flex flex-col gap-3 pt-2">
        {/* For a screen reader at the codes; the page has it behind the info icon of its title. */}
        <p id={about} hidden>
          {ABOUT}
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
            <div className="mx-auto w-full max-w-[clamp(47rem,calc(100dvh-13rem),64rem)]">{!full && drawing}</div>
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
                <div className="mx-auto w-full max-w-[max(47rem,calc(100dvh-7.5rem))]">{drawing}</div>
              </Dialog>
            )}
          </>
        ) : (
          <Skeleton label="Making the codes…" rows={4} />
        )}
      </section>
    </Page>
  );
}
