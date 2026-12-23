import {
  Archive,
  Check,
  ChevronDown,
  ChevronLeft,
  Download,
  Ellipsis,
  FileInput,
  FolderOpen,
  Trash2,
  TriangleAlert,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useEffectEvent, useId, useRef, useState, type ReactNode } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, isStatus, type BackupItem, type BackupPreview, type BackupRun, type Backups } from '../../api';
import {
  backupEventsFor,
  backupSize,
  backupsEvent,
  backupWhen,
  countsText,
  initialRemap,
  jobActive,
  markImportSeen,
  mergeBackups,
  passphraseProblem,
  PASSPHRASE_MIN,
  remapBody,
  RESTART_WAIT_MS,
  runTitle,
  seenImport,
  unmapped,
} from '../../lib/backups';
import { cn } from '../../lib/cn';
import { Note, Skeleton, useApp } from '../common';
import type { SettingsPage } from '../SettingsNav';
import { AlertDialog, useConfirm } from '../ui/dialog';
import { Button, buttonVariants, corner } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { Input } from '../ui/input';
import { Menu } from '../ui/menu';
import { Meter } from '../ui/meter';
import { PendingSection, Section, type AddSetting } from './parts';

const FolderPicker = lazy(() => import('../FolderPicker').then((m) => ({ default: m.FolderPicker })));

/** The page's subtitle under its title and switch. */
export const BACKUPS_SUBTITLE =
  'Move projects, threads and settings to another machine. Copilot sign-in never leaves this machine.';

const kindLabel = (kind: BackupItem['kind']) => (kind === 'export' ? 'Export' : 'Automatic');
const listClass = cn('flex flex-col divide-y divide-hairline overflow-hidden border border-hairline', corner.md);
const rowBox = 'flex min-h-14 items-center gap-3 px-3 py-2';
const LOCKED_REASON = 'UAM is replacing its data.';

/** Focuses a row's actions button, else the running row, else Upload backup: after a delete, a restore, or back from the preview. */
function focusRow(id: string | null, index = -1) {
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
function Mark({ ok, children }: Readonly<{ ok: boolean; children: ReactNode }>) {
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

function Heading({ children }: Readonly<{ children: ReactNode }>) {
  return <h3 className="text-ui font-semibold text-ink">{children}</h3>;
}

/**
 * Settings → Server → Backups (mock D): Make backup, the backups kept on the server, Upload backup, and the import
 * preview as a page of its own. The Features switch controls whether the page is available.
 * A restore is the server's running job (kind `restore`); once UAM has restarted,
 * `last_import` says what came in until this browser dismisses it.
 */
export function BackupsSettings({
  enabled,
  page,
  onOpenPage,
}: Readonly<{
  enabled: boolean;
  page: (body: ReactNode) => ReactNode;
  onOpenPage: (id: SettingsPage) => void;
}>) {
  const api = useApi();
  const { meta, refreshMeta } = useApp();
  const [data, setData] = useState<Backups | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ id: string; name: string } | null>(null);
  const [seen, setSeen] = useState(seenImport);
  const [stalled, setStalled] = useState(false);
  const [gaveUp, setGaveUp] = useState(false);
  const [reload, setReload] = useState(0);
  // Another service (a connected instance) starts afresh: nothing of the last one's list, preview or wait stays.
  const [forApi, setForApi] = useState(api);
  if (forApi !== api) {
    setForApi(api);
    setData(null);
    setLoadError(null);
    setPreview(null);
    setStalled(false);
    setGaveUp(false);
  }
  // Every read and applied frame takes a number; a read answered after a newer one is dropped.
  const seq = useRef(0);
  // The last SSE frame's own `seq`: an older frame is dropped. A read resets it (a restarted service counts anew).
  const frameSeq = useRef(0);
  // The page as last rendered, for the event listener: a frame merges into it, or a read fetches it first.
  const current = useRef<Backups | null>(null);
  useEffect(() => {
    current.current = data;
  });
  // Where focus goes when the preview closes: the row it was opened from, or the running restore.
  const returnTo = useRef<string | null>(null);

  const apply = useCallback((next: Backups) => {
    seq.current++;
    frameSeq.current = 0;
    setData(next);
    setLoadError(null);
  }, []);

  /** Reads the page; `quiet` leaves a failure unsaid (the service is restarting). */
  const refresh = useCallback(
    (quiet = false) => {
      const mine = ++seq.current;
      return api.backups().then(
        (next) => {
          if (mine !== seq.current) return;
          frameSeq.current = 0;
          setData(next);
          setLoadError(null);
        },
        (e: unknown) => {
          if (mine === seq.current && !quiet) setLoadError(describeError(e));
        },
      );
    },
    [api],
  );

  useEffect(() => {
    if (!enabled) return;
    // Starting a read; a new effect's read is newer than any still out from the last one.
    void refresh();
    const target = backupEventsFor(api);
    const onEvent = (e: Event) => {
      const frame = backupsEvent((e as CustomEvent).detail);
      if (!frame || !current.current) {
        void refresh();
        return;
      }
      if (frame.seq <= frameSeq.current) return;
      frameSeq.current = frame.seq;
      seq.current++;
      setData((d) => d && mergeBackups(d, frame));
    };
    target.addEventListener('backups', onEvent);
    return () => target.removeEventListener('backups', onEvent);
  }, [api, enabled, refresh, reload]);

  // A restore under way: the stream goes with the old process, so the page is read every 2 s until the job is gone.
  const restoring = data?.running?.kind === 'restore' && jobActive(data.running);
  useEffect(() => {
    if (!restoring || gaveUp) return;
    const started = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - started > RESTART_WAIT_MS) setStalled(true);
      void refresh(true);
    }, 2000);
    return () => clearInterval(timer);
  }, [restoring, gaveUp, refresh]);
  // Once it has gone, the wait is over and the catalogs (Copilot's sign-in) are read again.
  const [wasRestoring, setWasRestoring] = useState(false);
  if (restoring !== wasRestoring) {
    setWasRestoring(restoring);
    if (!restoring) {
      setStalled(false);
      setGaveUp(false);
    }
  }
  const readCatalogs = useEffectEvent(refreshMeta);
  const ran = useRef(false);
  useEffect(() => {
    if (ran.current && !restoring) readCatalogs();
    ran.current = restoring;
  }, [restoring]);

  useEffect(() => {
    if (preview || !returnTo.current) return;
    const to = returnTo.current;
    returnTo.current = null;
    focusRow(to);
  }, [preview]);

  async function startRestore(run: () => Promise<unknown>) {
    await run();
    returnTo.current = 'running';
    setPreview(null);
    void refresh();
  }

  function openPreview(item: { id: string; name: string }) {
    returnTo.current = item.id;
    setPreview({ id: item.id, name: item.name });
  }

  if (preview && enabled)
    return (
      <ImportPreview
        key={preview.id}
        id={preview.id}
        name={preview.name}
        onBack={() => setPreview(null)}
        onRestore={startRestore}
      />
    );

  const last = data?.last_import;
  const signedOut = !!meta?.providers.some((p) => p.name === 'copilot' && p.signed_out);
  let body: ReactNode = null;
  if (enabled)
    body = (
      <>
        {loadError && (
          <Note tone="error" role="alert">
            Could not read the backups: {loadError}{' '}
            <Button size="sm" onClick={() => setReload((n) => n + 1)}>
              Retry
            </Button>
          </Note>
        )}
        {data && (
          <>
            <MakeBackup data={data} refresh={refresh} />
            <BackupList
              data={data}
              locked={restoring}
              stalled={stalled && !gaveUp}
              refresh={refresh}
              apply={apply}
              onStopWaiting={() => setGaveUp(true)}
              onPreview={openPreview}
              onRestore={(run) => startRestore(run)}
            />
          </>
        )}
        {!data && !loadError && <Skeleton label="Loading backups…" rows={3} />}
      </>
    );
  return (
    <>
      {enabled && last && last.at !== seen && !restoring && (
        <ImportBanner
          counts={last.counts}
          signedOut={signedOut}
          onSignIn={() => onOpenPage('copilot')}
          onDismiss={() => {
            markImportSeen(last.at);
            setSeen(last.at);
          }}
        />
      )}
      {page(body)}
    </>
  );
}

/** What the last restore brought in, after UAM restarted, and the next step while Copilot is signed out. */
function ImportBanner({
  counts,
  signedOut,
  onSignIn,
  onDismiss,
}: Readonly<{
  counts: { projects: number; threads: number; routines: number };
  signedOut: boolean;
  onSignIn: () => void;
  onDismiss: () => void;
}>) {
  return (
    <div
      role="status"
      className={cn('flex flex-wrap items-center gap-x-4 gap-y-2 bg-success-wash px-4 py-3', corner.md)}
    >
      <Check aria-hidden="true" className="size-4 shrink-0 text-success" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="text-ui font-semibold text-ink">Imported {countsText(counts)}</p>
        {signedOut && <p className="text-caption text-body">Threads cannot run until you sign in to GitHub Copilot.</p>}
      </div>
      {signedOut && (
        <Button variant="primary" onClick={onSignIn}>
          Sign in to Copilot
        </Button>
      )}
      <Button size="icon" aria-label="Dismiss" className="text-muted" onClick={onDismiss}>
        <X />
      </Button>
    </div>
  );
}

/** Make a backup: what goes in, the two options, and the passphrase when keys and tokens go in too. */
function MakeBackup({ data, refresh }: Readonly<{ data: Backups; refresh: () => Promise<void> }>) {
  const api = useApi();
  const id = useId();
  const [usage, setUsage] = useState(false);
  const [keys, setKeys] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const problem = keys ? passphraseProblem(passphrase, confirm) : null;
  // Said only once both fields have something: an empty form is not wrong yet.
  const shownProblem = keys && passphrase && confirm ? problem : null;
  const e = data.estimate;

  async function make() {
    setBusy(true);
    setError(null);
    try {
      await api.makeBackup({ usage_detail: usage, ...(keys ? { passphrase } : {}) });
      setPassphrase('');
      setConfirm('');
      await refresh();
    } catch (err) {
      setError(`Could not make a backup: ${describeError(err)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-start gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <Heading>Make a backup</Heading>
          <p className="text-caption text-muted">
            {countsText(e, ', ')}, settings, daily usage totals and SDD org files.
          </p>
          <p className="text-caption text-muted">
            Copilot session folders can hold secrets from conversations. The passphrase covers only keys and tokens.
          </p>
        </div>
        <Button
          variant="primary"
          loading={busy}
          disabled={jobActive(data.running) || !!problem}
          onClick={() => void make()}
        >
          Make backup
        </Button>
      </div>
      <label htmlFor="backup-usage" className="flex items-start gap-3">
        <Checkbox
          id="backup-usage"
          className="mt-0.5"
          checked={usage}
          onCheckedChange={setUsage}
          aria-describedby={`${id}-usage`}
        />
        <span className="flex flex-col gap-0.5">
          <span className="text-ui text-ink">Include the detailed usage database</span>
          <span id={`${id}-usage`} className="text-caption text-muted">
            Every request since the first install. Adds about {backupSize(e.usage_detail_bytes)} to the file.
          </span>
        </span>
      </label>
      <label htmlFor="backup-keys" className="flex items-start gap-3">
        <Checkbox
          id="backup-keys"
          className="mt-0.5"
          checked={keys}
          onCheckedChange={(on) => {
            setKeys(on);
            if (on) return;
            setPassphrase('');
            setConfirm('');
          }}
          aria-describedby={`${id}-keys`}
        />
        <span className="flex flex-col gap-0.5">
          <span className="text-ui text-ink">Include keys and tokens</span>
          <span id={`${id}-keys`} className="text-caption text-muted">
            Custom provider keys, GitLab tokens, the alert address and MCP server settings, encrypted with a passphrase
            you choose.
          </span>
        </span>
      </label>
      {keys && (
        <div className="flex flex-col gap-2 pl-7">
          <label htmlFor={`${id}-pass`} className="flex flex-col gap-1 text-caption text-muted">
            Passphrase
            <Input
              id={`${id}-pass`}
              type="password"
              autoComplete="new-password"
              spellCheck={false}
              placeholder={`At least ${PASSPHRASE_MIN} characters`}
              value={passphrase}
              onChange={(ev) => setPassphrase(ev.target.value)}
            />
          </label>
          <label htmlFor={`${id}-confirm`} className="flex flex-col gap-1 text-caption text-muted">
            Confirm passphrase
            <Input
              id={`${id}-confirm`}
              type="password"
              autoComplete="new-password"
              spellCheck={false}
              aria-invalid={!!shownProblem || undefined}
              value={confirm}
              onChange={(ev) => setConfirm(ev.target.value)}
            />
          </label>
          {shownProblem && (
            <Note tone="error" role="alert">
              {shownProblem}
            </Note>
          )}
          <Note tone="warn">UAM cannot recover this passphrase.</Note>
        </div>
      )}
      {error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
    </div>
  );
}

/** The backups kept on the server, newest first, under the run in progress or an upload. */
function BackupList({
  data,
  locked,
  stalled,
  refresh,
  apply,
  onStopWaiting,
  onPreview,
  onRestore,
}: Readonly<{
  data: Backups;
  /** A restore runs: nothing else may start or go. */
  locked: boolean;
  /** UAM has not come back from the restore in time. */
  stalled: boolean;
  refresh: () => Promise<void>;
  apply: (next: Backups) => void;
  onStopWaiting: () => void;
  onPreview: (item: { id: string; name: string }) => void;
  onRestore: (run: () => Promise<unknown>) => Promise<void>;
}>) {
  const api = useApi();
  const file = useRef<HTMLInputElement>(null);
  const [upload, setUpload] = useState<{ name: string; fraction: number; abort: () => void } | null>(null);
  const abortUpload = useRef<(() => void) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const removal = useConfirm<BackupItem>();
  const restore = useConfirm<BackupItem>();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  // The row to focus once the delete's confirmation has closed: the next one in the list.
  const deleted = useRef<number | null>(null);
  // The file a backup just made: its row stays marked, with Download as the main action. It is the export the list
  // gained when the run ended; a failed or cancelled run adds none.
  const [run, setRun] = useState<{ id: string; ids: string[] } | null>(null);
  const [fresh, setFresh] = useState<string | null>(null);
  const exporting = data.running?.kind === 'export' && jobActive(data.running) ? data.running.id : null;
  if (exporting && run?.id !== exporting) setRun({ id: exporting, ids: data.items.map((i) => i.id) });
  else if (!exporting && run) {
    const added = data.items.find((i) => i.kind === 'export' && !run.ids.includes(i.id));
    if (added) setFresh(added.id);
    setRun(null);
  }
  const active = jobActive(data.running);

  // Leaving the page drops an upload under way.
  useEffect(() => () => abortUpload.current?.(), []);

  /** Runs one action at a time; a second press while one runs does nothing. */
  async function act(run: () => Promise<unknown>, failed: string): Promise<boolean> {
    if (inFlight.current) return false;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      await run();
      return true;
    } catch (err) {
      setError(`${failed}: ${describeError(err)}`);
      return false;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function startUpload(f: File) {
    setError(null);
    const sent = api.uploadBackup(f, (fraction) => setUpload((u) => u && { ...u, fraction }));
    abortUpload.current = sent.abort;
    setUpload({ name: f.name, fraction: 0, abort: sent.abort });
    sent.done.then(
      ({ id }) => {
        abortUpload.current = null;
        setUpload(null);
        onPreview({ id, name: f.name });
      },
      (err: unknown) => {
        abortUpload.current = null;
        setUpload(null);
        if (describeError(err) !== 'Upload cancelled') setError(`Could not upload ${f.name}: ${describeError(err)}`);
      },
    );
  }

  return (
    <div className="flex flex-col gap-3 border-t border-hairline pt-4">
      <div className="flex items-start gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <Heading>Backups on this server</Heading>
          <p className="text-caption text-muted">
            UAM keeps the 5 newest. Import replaces this machine&apos;s data and keeps a backup first.
          </p>
        </div>
        <Button
          variant="secondary"
          data-backups-upload=""
          disabled={!!upload || locked}
          onClick={() => file.current?.click()}
        >
          <Upload />
          Upload backup
        </Button>
        <input
          ref={file}
          type="file"
          accept=".tar.gz,.tgz,application/gzip"
          aria-label="Backup file"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) startUpload(f);
          }}
        />
      </div>
      {(upload || data.running || data.items.length > 0) && (
        <ul aria-label="Backups" className={listClass}>
          {upload && (
            <ProgressRow
              title={`Uploading ${upload.name}…`}
              share={upload.fraction}
              caption={`${Math.round(upload.fraction * 100)}% sent`}
              action={{ text: 'Cancel', label: `Cancel the upload of ${upload.name}`, onClick: upload.abort }}
            />
          )}
          {data.running && (
            <RunRow
              run={data.running}
              busy={busy}
              stalled={stalled}
              onStopWaiting={onStopWaiting}
              onCancel={() => void act(() => api.cancelBackup().then(apply), 'Could not cancel')}
            />
          )}
          {data.items.map((item) => (
            <ItemRow
              key={item.id}
              item={item}
              fresh={item.id === fresh}
              locked={locked}
              jobRunning={active}
              href={api.backupDownloadUrl(item.id)}
              onPreview={() => onPreview(item)}
              onRestore={() => restore.ask(item)}
              onDelete={() => removal.ask(item)}
            />
          ))}
        </ul>
      )}
      {!upload && !data.running && data.items.length === 0 && <Note>No backups yet.</Note>}
      <p className="text-caption text-muted">
        UAM also copies its projects, threads and settings once a day and keeps the last 7 copies. The copies do not
        hold Copilot&apos;s conversations.{' '}
        {data.daily_copy ? `Last copy: ${backupWhen(data.daily_copy)}.` : 'No copy yet.'}
      </p>
      {error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
      <AlertDialog
        {...removal.props}
        onOpenChange={(open) => !open && !inFlight.current && removal.close()}
        onClosed={() => {
          removal.props.onClosed();
          if (deleted.current === null) return;
          focusRow(null, deleted.current);
          deleted.current = null;
        }}
        title={`Delete ${removal.target?.name ?? 'this backup'}?`}
        description="The file is removed from this server. Copies you downloaded stay."
        confirmLabel="Delete backup"
        danger
        busy={busy}
        onConfirm={() => {
          const item = removal.target;
          if (!item) return;
          const index = data.items.indexOf(item);
          void act(() => api.deleteBackup(item.id), 'Could not delete the backup').then(async (ok) => {
            if (ok) {
              deleted.current = index;
              await refresh();
            }
            removal.close();
          });
        }}
      />
      <AlertDialog
        {...restore.props}
        onOpenChange={(open) => !open && !inFlight.current && restore.close()}
        title={`Restore ${restore.target?.name ?? 'this backup'}?`}
        description="UAM puts this data back in place of its current projects, threads and settings, then restarts. The current data is backed up first."
        confirmLabel="Restore"
        danger
        busy={busy}
        onConfirm={() => {
          const item = restore.target;
          if (!item) return;
          void act(() => onRestore(() => api.restoreBackup(item.id, {})), 'Could not restore').then(() =>
            restore.close(),
          );
        }}
      />
    </div>
  );
}

/** A row for a job: its progress bar (none for a failed one), a caption, and its one action. */
function ProgressRow({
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
    <li
      data-backup-running={running || undefined}
      tabIndex={running ? -1 : undefined}
      className={cn(rowBox, 'bg-fill outline-hidden')}
    >
      <Archive aria-hidden="true" className="size-4 shrink-0 text-muted" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="truncate text-ui text-ink">{title}</span>
        {share !== null && (
          <>
            <div
              role="progressbar"
              aria-label={title}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              className="max-w-72"
            >
              <Meter share={share} fill="bg-activity" />
            </div>
            {/* Read out in steps of 10%, not at every frame. */}
            <span role="status" className="sr-only">
              {title} {Math.floor(percent / 10) * 10}%
            </span>
          </>
        )}
        <span className={cn('text-caption', tone === 'error' ? 'text-error' : 'text-muted')}>{caption}</span>
        {children}
      </div>
      {action && (
        <Button variant="ghost" size="sm" aria-label={action.label} loading={action.busy} onClick={action.onClick}>
          {action.text}
        </Button>
      )}
    </li>
  );
}

function RunRow({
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

function ItemRow({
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
  return (
    <li data-backup-id={item.id} className={cn(rowBox, 'max-sm:flex-wrap', fresh && 'bg-fill')}>
      <Archive aria-hidden="true" className="size-4 shrink-0 text-muted" />
      {/* On a phone the buttons go under the name, so it has the line. */}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 max-sm:basis-4/5">
        <span className="text-ui text-ink sm:truncate max-sm:[overflow-wrap:anywhere]">{item.name}</span>
        <span className="text-caption text-muted">{details.join(' · ')}</span>
      </div>
      {automatic ? (
        <Button
          variant="secondary"
          size="sm"
          className="max-sm:ml-auto"
          aria-label={`Restore ${item.name}`}
          disabled={jobRunning}
          onClick={onRestore}
        >
          <Undo2 />
          Restore
        </Button>
      ) : (
        <a
          href={href}
          download={item.name}
          aria-label={`Download ${item.name}`}
          className={cn(buttonVariants({ variant: fresh ? 'primary' : 'secondary', size: 'sm' }), 'max-sm:ml-auto')}
        >
          <Download aria-hidden="true" />
          Download
        </a>
      )}
      <Menu.Root modal={false}>
        <Menu.Trigger
          render={
            <Button
              size="icon"
              data-backup-actions=""
              aria-label={`Actions for ${item.name}`}
              className="shrink-0 text-muted"
            />
          }
        >
          <Ellipsis />
        </Menu.Trigger>
        <Menu.Content align="end">
          <Menu.Actions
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
        </Menu.Content>
      </Menu.Root>
    </li>
  );
}

/** The import preview, in place of the page: what comes in, where each Project goes, and Replace UAM data. */
function ImportPreview({
  id,
  name,
  onBack,
  onRestore,
}: Readonly<{
  id: string;
  name: string;
  onBack: () => void;
  onRestore: (run: () => Promise<unknown>) => Promise<void>;
}>) {
  const api = useApi();
  const [preview, setPreview] = useState<BackupPreview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [remap, setRemap] = useState<Record<string, string>>({});
  // The field; the passphrase that unlocked the keys moves out of it into `unlocked`, sent with the restore.
  const [passphrase, setPassphrase] = useState('');
  const unlocked = useRef('');
  const [without, setWithout] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const replace = useConfirm<true>();
  const title = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    title.current?.focus();
    let alive = true;
    api.previewBackup(id).then(
      (p) => {
        if (!alive) return;
        setPreview(p);
        setRemap(initialRemap(p.projects));
      },
      (e: unknown) => alive && setLoadError(describeError(e)),
    );
    return () => {
      alive = false;
    };
  }, [api, id]);

  async function unlock() {
    const typed = passphrase;
    setUnlocking(true);
    setUnlockError(null);
    setPassphrase('');
    try {
      const p = await api.previewBackup(id, typed);
      if (p.secrets === 'unlocked') unlocked.current = typed;
      setPreview((prev) => prev && { ...prev, secrets: p.secrets, tries_left: p.tries_left });
    } catch (e) {
      setUnlockError(`Could not check the passphrase: ${describeError(e)}`);
    } finally {
      setUnlocking(false);
    }
  }

  async function restore(p: BackupPreview) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    const secret = p.secrets === 'unlocked' && !without ? unlocked.current : '';
    try {
      await onRestore(() =>
        api.restoreBackup(id, {
          remap: remapBody(p.projects, remap),
          ...(secret ? { passphrase: secret } : {}),
          ...(without ? { without_secrets: true } : {}),
        }),
      );
    } catch (e) {
      replace.close();
      if (isStatus(e, 422) && typeof e.body.tries_left === 'number') {
        const tries = e.body.tries_left;
        setPreview((prev) => prev && { ...prev, secrets: 'wrong_passphrase', tries_left: tries });
      } else {
        setError(`Could not import: ${describeError(e)}`);
        // The passphrase is not kept past a failed restore: the keys are locked again.
        setPreview((prev) => prev && (prev.secrets === 'unlocked' ? { ...prev, secrets: 'encrypted' } : prev));
      }
    } finally {
      unlocked.current = '';
      setPassphrase('');
      inFlight.current = false;
      setBusy(false);
    }
  }

  const crumbs = (
    <nav aria-label="Breadcrumb" className="flex items-center gap-1 text-ui">
      <Button size="sm" className="gap-1 px-1 text-muted" disabled={busy} onClick={onBack}>
        <ChevronLeft aria-hidden="true" />
        Backups
      </Button>
      <span aria-hidden="true" className="text-faint">
        /
      </span>
      <span aria-current="page" className="font-medium text-ink">
        Import preview
      </span>
    </nav>
  );
  const heading = (
    <h2
      ref={title}
      tabIndex={-1}
      id="import-preview-title"
      className="text-display-sm break-all text-ink outline-hidden"
    >
      {name}
    </h2>
  );
  if (!preview)
    return (
      // The same section, nav and heading box as the loaded page: the heading (focused on open) stays the same element.
      <section aria-labelledby="import-preview-title" className="flex flex-col gap-5 px-1">
        {crumbs}
        <div className="flex flex-col gap-0.5">{heading}</div>
        {loadError ? (
          <Note tone="error" role="alert">
            Could not read this backup: {loadError}
          </Note>
        ) : (
          <Skeleton label="Reading the backup…" rows={4} />
        )}
      </section>
    );

  const missing = unmapped(preview.projects, remap);
  const locked = preview.secrets === 'encrypted' || preview.secrets === 'wrong_passphrase';
  const noTries = locked && preview.tries_left <= 0;
  const madeAt = preview.manifest?.made_at;
  const secretsLine = {
    none: 'Keys and tokens left out; custom providers and GitLab hosts ask for theirs again.',
    unlocked: 'Keys and tokens unlocked.',
  }[preview.secrets as 'none' | 'unlocked'];
  let blocked: string | null = null;
  if (missing.length)
    blocked = `Choose a folder or Skip for ${missing.length === 1 ? '1 Project' : `${missing.length} Projects`}.`;
  else if (locked && !without) blocked = 'Unlock the keys and tokens, or import without them.';
  const tries = (n: number) => `${n} ${n === 1 ? 'try' : 'tries'} left.`;

  return (
    <section aria-labelledby="import-preview-title" className="flex flex-col gap-5 px-1">
      {crumbs}
      <div className="flex flex-col gap-0.5">
        {heading}
        <p className="text-caption text-muted">
          {[madeAt && `Made ${backupWhen(madeAt)}.`, secretsLine ?? 'Keys and tokens encrypted.']
            .filter(Boolean)
            .join(' ')}
        </p>
      </div>
      <dl className="grid grid-cols-3 gap-2">
        {(
          [
            ['Projects', preview.counts.projects],
            ['Threads', preview.counts.threads],
            ['Routines', preview.counts.routines],
          ] as const
        ).map(([label, n]) => (
          <div key={label} className={cn('flex flex-col-reverse bg-fill px-4 py-3', corner.md)}>
            <dt className="text-caption text-muted">{label}</dt>
            <dd className="text-display-sm text-ink tabular-nums">{n.toLocaleString()}</dd>
          </div>
        ))}
      </dl>
      {preview.projects.length > 0 && (
        <ProjectFolders
          preview={preview}
          remap={remap}
          onRemap={(pid, dir) => setRemap((r) => ({ ...r, [pid]: dir }))}
        />
      )}
      <div className="flex flex-col gap-2">
        <Heading>Versions</Heading>
        <Mark ok={preview.versions.uam.ok}>
          {preview.versions.uam.backup === preview.versions.uam.here
            ? `UAM ${preview.versions.uam.backup} made it; this machine runs the same version.`
            : `UAM ${preview.versions.uam.backup} made it; this machine runs ${preview.versions.uam.here}.`}
          {!preview.versions.uam.ok && ' Update UAM on this machine before you import.'}
        </Mark>
        <Mark ok={!preview.versions.copilot_cli.newer_in_backup}>
          {`Copilot CLI ${preview.versions.copilot_cli.backup} made it; this machine has ${preview.versions.copilot_cli.here}.`}
          {preview.versions.copilot_cli.newer_in_backup && ' Update the CLI before you resume threads.'}
        </Mark>
      </div>
      {preview.secrets !== 'none' && (
        <div className="flex flex-col gap-2">
          <Heading>Keys and tokens</Heading>
          {preview.secrets === 'unlocked' ? (
            <Mark ok>
              Unlocked. Custom provider keys and GitLab tokens come in too, and the MCP server settings when this
              machine has none.
            </Mark>
          ) : (
            <>
              <p className="text-caption text-muted">
                This backup has them, encrypted. Enter the passphrase it was made with.
              </p>
              {!noTries && (
                <form
                  className="flex flex-wrap items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (passphrase) void unlock();
                  }}
                >
                  <Input
                    type="password"
                    aria-label="Passphrase"
                    placeholder="Passphrase"
                    autoComplete="new-password"
                    spellCheck={false}
                    className="min-w-0 flex-1 basis-48"
                    disabled={without || busy}
                    aria-invalid={preview.secrets === 'wrong_passphrase' || undefined}
                    value={passphrase}
                    onChange={(e) => setPassphrase(e.target.value)}
                  />
                  <Button
                    type="submit"
                    variant="secondary"
                    loading={unlocking}
                    disabled={!passphrase || without || busy}
                  >
                    Unlock
                  </Button>
                </form>
              )}
              {preview.secrets === 'wrong_passphrase' && (
                <Note tone="error" role="alert">
                  {noTries
                    ? 'Wrong passphrase. No tries left; import without keys and tokens.'
                    : `Wrong passphrase. ${tries(preview.tries_left)}`}
                </Note>
              )}
              {preview.secrets === 'encrypted' && (
                <p className="text-caption text-muted">{tries(preview.tries_left)}</p>
              )}
              {unlockError && (
                <Note tone="error" role="alert">
                  {unlockError}
                </Note>
              )}
              <label htmlFor="import-without-secrets" className="flex items-center gap-3 text-ui text-ink">
                <Checkbox
                  id="import-without-secrets"
                  checked={without}
                  disabled={busy}
                  onCheckedChange={(on) => {
                    setWithout(on);
                    if (on) setPassphrase('');
                  }}
                />
                Import without keys and tokens
              </label>
            </>
          )}
        </div>
      )}
      <div className="flex flex-col gap-2">
        <Heading>Backed up first</Heading>
        <p className="text-caption text-muted">
          This machine&apos;s UAM data ({preview.backup_first.projects}{' '}
          {preview.backup_first.projects === 1 ? 'project' : 'projects'}, {preview.backup_first.threads}{' '}
          {preview.backup_first.threads === 1 ? 'thread' : 'threads'}) and their Copilot sessions go to{' '}
          <span className="font-mono text-body">{preview.backup_first.path}</span>.
        </p>
        <p className="text-caption text-muted">Copilot session folders already on this machine stay as they are.</p>
      </div>
      {preview.sign_in_after.length > 0 && (
        <div className="flex flex-col gap-2">
          <Heading>Sign in again afterwards</Heading>
          <ul className="flex flex-col gap-2">
            {preview.sign_in_after.map((s) => (
              <li key={s.what} className="flex flex-col">
                <span className="text-ui text-ink">{s.what}</span>
                <span className="text-caption text-muted">{s.why}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 border-t border-hairline pt-4">
        <p className="min-w-0 flex-1 text-caption text-muted">{blocked ?? 'UAM restarts when it is done.'}</p>
        <Button disabled={busy} onClick={onBack}>
          Cancel
        </Button>
        <Button variant="secondary" disabled={!!blocked || busy} onClick={() => replace.ask(true)}>
          Replace UAM data
        </Button>
      </div>
      {error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
      <AlertDialog
        {...replace.props}
        onOpenChange={(open) => !open && !inFlight.current && replace.close()}
        title="Replace UAM data?"
        description={`UAM replaces its projects, threads and settings with the ${countsText(preview.counts)} in this backup, then restarts. The current data is backed up first; Restore on that backup puts it back.`}
        confirmLabel="Replace UAM data"
        danger
        busy={busy}
        onConfirm={() => void restore(preview)}
      />
    </section>
  );
}

/** Project folders: the ones found here in one line (Show lists them), then each missing one with its new folder. */
function ProjectFolders({
  preview,
  remap,
  onRemap,
}: Readonly<{ preview: BackupPreview; remap: Record<string, string>; onRemap: (id: string, dir: string) => void }>) {
  const found = preview.projects.filter((p) => p.found);
  const missing = preview.projects.filter((p) => !p.found);
  const [showFound, setShowFound] = useState(false);
  const [choosing, setChoosing] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-2">
      <Heading>Project folders</Heading>
      {found.length > 0 && (
        <>
          <div className="flex items-center gap-2">
            <Mark ok>
              {found.length === 1
                ? '1 Project folder found on this machine'
                : `${found.length} Project folders found on this machine`}
            </Mark>
            <span className="flex-1" />
            <Button variant="link" aria-expanded={showFound} onClick={() => setShowFound(!showFound)}>
              {showFound ? 'Hide' : 'Show'}
              <ChevronDown aria-hidden="true" className={cn(showFound && 'rotate-180')} />
            </Button>
          </div>
          {showFound && (
            <ul aria-label="Project folders found" className="flex flex-col gap-1 pl-6">
              {found.map((p) => (
                <li key={p.id} className="flex min-w-0 gap-2 text-caption">
                  <span className="text-ink">{p.name}</span>
                  <span className="truncate font-mono text-muted">{p.dir}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {missing.map((p) => {
        const value = remap[p.id] ?? '';
        const skipped = value === 'skip';
        const sameRemote = p.suggestion?.same_remote ? p.suggestion : null;
        // A folder of the same name only: offered, never filled in for the owner.
        const nameOnly = p.suggestion && !p.suggestion.same_remote ? p.suggestion : null;
        return (
          <div
            key={p.id}
            role="group"
            aria-label={p.name}
            className={cn('flex flex-col gap-2 border border-hairline px-3 py-2.5', corner.md)}
          >
            <p className="flex min-w-0 flex-wrap items-center gap-x-2 text-ui">
              <TriangleAlert aria-hidden="true" className="size-4 shrink-0 text-warning" />
              <span className="font-semibold text-ink">{p.name}</span>
              <span className="truncate font-mono text-caption text-muted line-through">{p.dir}</span>
              <span className="text-caption text-warning">not on this machine</span>
            </p>
            {skipped ? (
              <div className="flex flex-wrap items-center gap-2">
                <p className="min-w-0 flex-1 text-caption text-muted">
                  Skipped. It comes in archived, with its threads.
                </p>
                <Button size="sm" variant="secondary" onClick={() => onRemap(p.id, sameRemote?.dir ?? '')}>
                  Use a folder
                </Button>
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    aria-label={`New folder for ${p.name}`}
                    placeholder="/path/to/project"
                    spellCheck={false}
                    autoComplete="off"
                    className="min-w-0 flex-1 basis-48 font-mono"
                    value={value}
                    onChange={(e) => onRemap(p.id, e.target.value)}
                  />
                  <Button
                    variant="secondary"
                    aria-label={`Choose a folder for ${p.name}`}
                    aria-expanded={choosing === p.id}
                    onClick={() => setChoosing(choosing === p.id ? null : p.id)}
                  >
                    <FolderOpen />
                    Choose
                  </Button>
                  <Button
                    aria-label={`Skip ${p.name}`}
                    onClick={() => {
                      setChoosing(null);
                      onRemap(p.id, 'skip');
                    }}
                  >
                    Skip
                  </Button>
                </div>
                {choosing === p.id && (
                  <Suspense fallback={null}>
                    <FolderPicker
                      id={`remap-${p.id}`}
                      start={value || nameOnly?.dir || ''}
                      onUse={(dir) => {
                        onRemap(p.id, dir);
                        setChoosing(null);
                      }}
                      onClose={() => setChoosing(null)}
                    />
                  </Suspense>
                )}
                {sameRemote && value === sameRemote.dir && (
                  <Mark ok>Folder found. Same remote{p.git_remote ? `, ${p.git_remote}` : ''}.</Mark>
                )}
                {nameOnly && value !== nameOnly.dir && (
                  <p className="flex flex-wrap items-center gap-x-2 text-caption text-muted">
                    <span>
                      A folder of the same name is at <span className="font-mono">{nameOnly.dir}</span>, with another
                      remote or none.
                    </span>
                    <Button variant="link" onClick={() => onRemap(p.id, nameOnly.dir)}>
                      Use it
                    </Button>
                  </p>
                )}
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function searchBackups(add: AddSetting) {
  add('backups', 'backup-usage', 'Include the detailed usage database', 'make backup export');
  add('backups', 'backup-keys', 'Include keys and tokens', 'make backup export secrets passphrase');
}

export function BackupsPage({ open }: Readonly<{ open: (id: SettingsPage) => void }>) {
  const { settings, loaded } = useApp();
  return loaded ? (
    <BackupsSettings
      enabled={!!settings.backups}
      onOpenPage={open}
      page={(body) => (
        <Section id="backups" title="Backups" subtitle={BACKUPS_SUBTITLE}>
          {body}
        </Section>
      )}
    />
  ) : (
    <PendingSection id="backups" title="Backups" label="Loading settings…" />
  );
}
