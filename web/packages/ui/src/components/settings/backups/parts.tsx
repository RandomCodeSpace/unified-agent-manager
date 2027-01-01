import { Heading as NdHeading } from '@nodaic/ui';
// What the parts of the Backups page share.
import { Check, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../../../lib/cn';

/** Focuses a row's actions button, else the running row, else Upload backup: after a delete, a restore, or back from the preview. */
export function focusRow(id: string | null, index = -1) {
  const running = document.querySelector<HTMLElement>('[data-backup-running]');
  if (id === 'running' && running) {
    running.focus();
    return;
  }
  const rows = [...document.querySelectorAll<HTMLElement>('[data-backup-id]')];
  const row = (id && rows.find((r) => r.dataset.backupId === id)) || rows[Math.min(index, rows.length - 1)];
  const target =
    row?.querySelector<HTMLElement>('[data-backup-actions]') ??
    document.querySelector<HTMLElement>('[data-backups-upload]');
  target?.focus();
}

/** A line with a check or a warning in front. */
export function Mark({ ok, children }: Readonly<{ ok: boolean; children: ReactNode }>) {
  return (
    <p className={cn('flex items-start gap-2 text-ui', ok ? 'text-body' : 'text-warning')}>
      {ok ? (
        <Check aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-success" />
      ) : (
        <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      )}
      <span>{children}</span>
    </p>
  );
}

export function Heading({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <NdHeading level={3} size="s">
      {children}
    </NdHeading>
  );
}
