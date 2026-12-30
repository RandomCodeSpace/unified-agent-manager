import { ButtonLink, ListItem, Menu, Progress } from '@nodaic/ui';
// The rows of the list of backups: a job with its progress, and a kept file.
import { Archive, Download, Ellipsis, FileInput, Trash2, Undo2 } from 'lucide-react';
import type { ReactNode } from 'react';
import type { BackupItem, BackupRun } from '../../../api';
import { backupSize, backupWhen, RESTART_WAIT_MS, runTitle } from '../../../lib/backups';
import { PHONE } from '../../../lib/phone';
import { useMedia } from '../../common/primitives';
import { Button } from '../../ui/button';
import { ActionItems } from '../../ui/actions';

const kindLabel = (kind: BackupItem['kind']) => (kind === 'export' ? 'Export' : 'Automatic');

const LOCKED_REASON = 'UAM is replacing its data.';

/** A row for a job: its progress bar (none for a failed one), a caption, and its one action. */
export function ProgressRow({
  title,
  share,
  caption,
  tone = 'muted',
  action,
  running = false,
  children,
}: Readonly<{
  title: string;
  /** 0 to 1; null draws no bar. */
  share: number | null;
  caption: string;
  tone?: 'muted' | 'error';
  action?: { text: string; label: string; busy?: boolean; onClick: () => void };
  /** The server's job: focusable, so a restore started from the preview lands here. */
  running?: boolean;
  children?: ReactNode;
}>) {
  const percent = Math.round(Math.min(1, Math.max(0, share ?? 0)) * 100);
  return (
    <ListItem
      data-backup-running={running || undefined}
      tabIndex={running ? -1 : undefined}
      mark={<Archive aria-hidden="true" className="text-muted" />}
      title={<span className="block truncate">{title}</span>}
      actions={
        action && (
          <Button variant="ghost" size="sm" aria-label={action.label} loading={action.busy} onClick={action.onClick}>
            {action.text}
          </Button>
        )
      }
    >
      <div className="flex min-w-0 flex-col gap-1">
        {share !== null && (
          <>
            <Progress label={title} value={percent} className="max-w-72" />
            {/* Read out in steps of 10%, not at every frame. */}
            <span role="status" className="sr-only">
              {title} {Math.floor(percent / 10) * 10}%
            </span>
          </>
        )}
        <span className={tone === 'error' ? 'text-error' : undefined}>{caption}</span>
        {children}
      </div>
    </ListItem>
  );
}

export function RunRow({
  run,
  busy,
  stalled,
  onCancel,
  onStopWaiting,
}: Readonly<{ run: BackupRun; busy: boolean; stalled: boolean; onCancel: () => void; onStopWaiting: () => void }>) {
  const title = runTitle(run);
  const what = run.kind === 'export' ? 'backup' : 'restore';
  if (run.phase === 'failed')
    return (
      <ProgressRow
        running
        title={title}
        share={null}
        tone="error"
        caption={run.note || `The ${what} stopped.`}
        action={{ text: 'Dismiss', label: `Dismiss the failed ${what}`, busy, onClick: onCancel }}
      />
    );
  const share = run.total_bytes ? run.done_bytes / run.total_bytes : 0;
  const sizes = run.total_bytes
    ? `${backupSize(run.done_bytes)} so far, about ${backupSize(run.total_bytes)} in all`
    : '';
  // A restore past staging cannot stop: UAM is restarting onto it.
  const restarting = run.phase === 'restart';
  return (
    <ProgressRow
      running
      title={title}
      share={share}
      caption={
        restarting
          ? 'Restore · UAM restarts onto the restored data.'
          : [run.kind === 'export' ? 'Export' : 'Restore', sizes].filter(Boolean).join(' · ')
      }
      action={
        restarting
          ? undefined
          : {
              text: 'Cancel',
              label: run.kind === 'export' ? 'Cancel making the backup' : 'Cancel the restore',
              busy,
              onClick: onCancel,
            }
      }
    >
      {stalled && (
        <p className="flex flex-wrap items-center gap-x-2 text-caption text-warning">
          <span>
            UAM has not come back after {RESTART_WAIT_MS / 60_000} minutes. It may not have started: a restore that
            cannot be applied stops UAM, which puts the earlier data back. Check the UAM service logs.
          </span>
          <Button variant="link" onClick={onStopWaiting}>
            Stop waiting
          </Button>
        </p>
      )}
    </ProgressRow>
  );
}

export function ItemRow({
  item,
  fresh,
  locked,
  jobRunning,
  href,
  onPreview,
  onRestore,
  onDelete,
}: Readonly<{
  item: BackupItem;
  fresh: boolean;
  locked: boolean;
  /** A backup or restore runs: no restore can start. */
  jobRunning: boolean;
  href: string;
  onPreview: () => void;
  onRestore: () => void;
  onDelete: () => void;
}>) {
  const automatic = item.kind === 'automatic';
  const details = [
    kindLabel(item.kind),
    backupSize(item.size),
    backupWhen(item.made_at),
    item.secrets === 'encrypted' && 'keys and tokens',
  ].filter(Boolean);
  const lockedReason = locked ? LOCKED_REASON : undefined;
  const phone = useMedia(PHONE);
  const buttons = (
    <>
      {automatic ? (
        <Button
          variant="secondary"
          size="sm"
          aria-label={`Restore ${item.name}`}
          disabled={jobRunning}
          onClick={onRestore}
        >
          <Undo2 />
          Restore
        </Button>
      ) : (
        <ButtonLink
          href={href}
          download={item.name}
          aria-label={`Download ${item.name}`}
          variant={fresh ? 'primary' : 'secondary'}
          size="small"
        >
          <Download aria-hidden="true" />
          Download
        </ButtonLink>
      )}
      <Menu
        align="end"
        trigger={
          <Button
            size="icon"
            data-backup-actions=""
            aria-label={`Actions for ${item.name}`}
            className="shrink-0"
            tone="neutral"
          >
            <Ellipsis />
          </Button>
        }
      >
        <ActionItems
          items={[
            ...(automatic
              ? [
                  {
                    key: 'download',
                    label: 'Download',
                    icon: <Download />,
                    onSelect: () => window.location.assign(href),
                  },
                ]
              : [
                  {
                    key: 'preview',
                    label: 'Import…',
                    icon: <FileInput />,
                    disabled: locked,
                    reason: lockedReason,
                    // The preview's title takes focus.
                    takesFocus: true,
                    onSelect: onPreview,
                  },
                ]),
            {
              key: 'delete',
              label: 'Delete…',
              icon: <Trash2 />,
              disabled: locked,
              reason: lockedReason,
              onSelect: onDelete,
            },
          ]}
        />
      </Menu>
    </>
  );
  return (
    <ListItem
      data-backup-id={item.id}
      mark={<Archive aria-hidden="true" className="text-muted" />}
      title={<span className="block sm:truncate">{item.name}</span>}
      // On a phone the buttons go under the name, so it has the line.
      actions={phone ? undefined : buttons}
    >
      {details.join(' · ')}
      {phone && <div className="flex justify-end gap-1.5 pt-1.5">{buttons}</div>}
    </ListItem>
  );
}
