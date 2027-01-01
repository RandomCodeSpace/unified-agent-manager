import { Button } from '../ui/button';
import { Tip } from '../ui/tooltip';
import type { KeptDraft } from './useKeptDraft';
import { useTokenNames } from './useTokens';

/** The draft typed before the question came is kept for after it; it can wait in the queue instead. */
export function KeptDraftLine({
  kept: { parked, queueOff, queueParked },
  busy,
  disabled,
}: Readonly<{ kept: KeptDraft; busy: string | null; disabled: boolean }>) {
  const tokens = useTokenNames(parked?.text ?? '');
  if (!parked || parked.id.startsWith('edit:')) return null;
  const text = parked.text.trim();
  if (!text && !parked.files.length && !parked.uploads.length) return null;
  // The draft is in the box again after the answer: there the token note has the ways on.
  const off = queueOff || (tokens && `${tokens} in the draft. Send it after your answer`);
  return (
    <div className="flex min-w-0 shrink-0 items-center gap-2 text-caption text-muted">
      <span className="min-w-0 truncate" title={parked.text}>
        Draft kept{text ? `: ${text.split('\n')[0]}` : ''}
      </span>
      <Tip label={off} disabled={!off} openOnClick>
        <Button
          size="xs"
          variant="secondary"
          className="shrink-0"
          aria-label={off ? `Queue it. ${off}` : undefined}
          aria-disabled={off ? true : undefined}
          loading={busy === 'queue'}
          disabled={disabled}
          onClick={() => !off && void queueParked()}
        >
          Queue it
        </Button>
      </Tip>
    </div>
  );
}
