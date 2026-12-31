// The rows of the list of backups: a job with its progress, and a kept file.
import {
  ButtonLink,
  DownloadIcon,
  ListCell,
  ListItem,
  Menu,
  MoreIcon,
  Progress,
  TrashIcon,
  UploadIcon,
} from '@nodaic/ui';
import type { ReactNode } from 'react';
import type { BackupItem, BackupRun } from '../../../api';
import { backupSize, backupWhen, RESTART_WAIT_MS, runTitle } from '../../../lib/backups';
import { Button } from '../../ui/button';
import { ActionItems } from '../../ui/actions';
import { Mono } from '../parts';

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
      title={title}
      actions={
        action && (
          <Button
            variant="secondary"
            size="sm"
            aria-label={action.label}
            loading={action.busy}
            onClick={action.onClick}
          >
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
      caption={restarting ? 'UAM restarts onto the restored data.' : sizes}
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
  asked,
  onAsk,
  onPreview,
  onRestore,
  onDelete,
}: Readonly<{
  item: BackupItem;
  /** It was made just now. */
  fresh: boolean;
  locked: boolean;
  /** A backup or restore runs: no restore can start. */
  jobRunning: boolean;
  href: string;
  asked: 'restore' | 'delete' | null;
  onAsk: (what: 'restore' | 'delete' | null) => void;
  onPreview: () => void;
  onRestore: () => void;
  onDelete: () => void;
}>) {
  const automatic = item.kind === 'automatic';
  const when = backupWhen(item.made_at);
  const lockedReason = locked ? LOCKED_REASON : undefined;
  const questions = {
    restore: {
      title: 'UAM puts this data in the place of its projects, threads and settings, then restarts.',
      text: <p>The current data is backed up first.</p>,
      act: onRestore,
      word: 'Restore',
    },
    delete: {
      title: 'The file will be deleted from this server.',
      text: <p>Copies that you downloaded stay.</p>,
      act: onDelete,
      word: 'Delete backup',
    },
  };
  const question = asked && questions[asked];
  return (
    <ListItem
      data-backup-id={item.id}
      title={when}
      cells={
        <>
          <ListCell>{item.secrets === 'encrypted' && 'With keys and tokens'}</ListCell>
          <ListCell numeric width="s">
            {backupSize(item.size)}
          </ListCell>
        </>
      }
      question={
        question && {
          title: question.title,
          text: question.text,
          onCancel: () => onAsk(null),
          actions: (
            <Button variant="destructive" onClick={question.act}>
              {question.word}
            </Button>
          ),
        }
      }
      actions={
        <>
          {automatic ? (
            <Button
              variant="secondary"
              size="sm"
              aria-label={`Restore ${item.name}`}
              disabled={jobRunning}
              onClick={() => onAsk('restore')}
            >
              Restore…
            </Button>
          ) : (
            <ButtonLink
              href={href}
              download={item.name}
              aria-label={`Download ${item.name}`}
              variant={fresh ? 'primary' : 'secondary'}
              size="small"
            >
              Download
            </ButtonLink>
          )}
          <Menu
            align="end"
            trigger={
              <Button size="icon-sm" data-backup-actions="" aria-label={`More actions for ${when}`} tone="neutral">
                <MoreIcon />
              </Button>
            }
          >
            <ActionItems
              items={[
                automatic
                  ? {
                      key: 'download',
                      label: 'Download',
                      icon: <DownloadIcon />,
                      onSelect: () => window.location.assign(href),
                    }
                  : {
                      key: 'preview',
                      label: 'Import…',
                      icon: <UploadIcon />,
                      disabled: locked,
                      reason: lockedReason,
                      // The preview's title takes focus.
                      takesFocus: true,
                      onSelect: onPreview,
                    },
                {
                  key: 'delete',
                  label: 'Delete…',
                  icon: <TrashIcon />,
                  disabled: locked,
                  reason: lockedReason,
                  takesFocus: true,
                  onSelect: () => onAsk('delete'),
                },
              ]}
            />
          </Menu>
        </>
      }
    >
      {automatic ? 'Automatic, before the import' : <Mono>{item.name}</Mono>}
    </ListItem>
  );
}
