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
import { lazy, Suspense, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useApi } from '../ApiContext';
import { describeError, isStatus, type BackupItem, type BackupPreview, type BackupRun, type Backups } from '../api';
import {
  backupEvents,
  backupSize,
  backupsFromEvent,
  backupWhen,
  countsText,
  initialRemap,
  loadReceipt,
  passphraseProblem,
  PASSPHRASE_MIN,
  remapBody,
  saveReceipt,
  unmapped,
  type ImportReceipt,
} from '../lib/backups';
import { cn } from '../lib/cn';
import { Note, Skeleton, Spinner, useApp } from './common';
import type { SettingsPage } from './SettingsNav';
import { AlertDialog, useConfirm } from './ui/dialog';
import { Button, buttonVariants, corner } from './ui/button';
import { Checkbox } from './ui/checkbox';
import { Input } from './ui/input';
import { Menu } from './ui/menu';
import { Meter } from './ui/meter';

const FolderPicker = lazy(() => import('./FolderPicker').then((m) => ({ default: m.FolderPicker })));

/** The page's subtitle under its title and switch. */
export const BACKUPS_SUBTITLE =
  'Move Projects, Threads and settings to another machine. Copilot sign-in never leaves this machine.';

const kindLabel = (kind: BackupItem['kind']) => (kind === 'export' ? 'Export' : 'Automatic');
const listClass = cn('flex flex-col divide-y divide-hairline overflow-hidden border border-hairline', corner.md);
const rowBox = 'flex min-h-14 items-center gap-3 px-3 py-2';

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
 * preview as a page of its own. `page` wraps the list view in the page's Section with its switch; with the switch off
 * the page is only that.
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
  const [receipt, setReceipt] = useState<ImportReceipt | null>(loadReceipt);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const read = () =>
      api.backups().then(
        (next) => {
          if (!alive) return;
          setData(next);
          setLoadError(null);
        },
        (e: unknown) => alive && setLoadError(describeError(e)),
      );
    void read();
    const onEvent = (e: Event) => {
      const next = backupsFromEvent((e as CustomEvent).detail);
      if (next) setData(next);
      else void read();
    };
    backupEvents.addEventListener('backups', onEvent);
    return () => {
      alive = false;
      backupEvents.removeEventListener('backups', onEvent);
    };
  }, [api, enabled, reload]);

  // A restore under way: the service is asked every 2 s until it runs as a new process, then the banner shows.
  const waiting = receipt && !receipt.done ? receipt : null;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => {
      api.service().then(
        (status) => {
          if (status.restart === 'restarting' || status.started_at === waiting.from_started_at) return;
          const done = { ...waiting, done: true };
          saveReceipt(done);
          setReceipt(done);
          refreshMeta();
          setReload((n) => n + 1);
        },
        () => {
          // Down while it restarts: asked again on the next turn.
        },
      );
    }, 2000);
    return () => clearInterval(timer);
  }, [api, waiting, refreshMeta]);

  function restoring(title: string, signIn: boolean) {
    const next: ImportReceipt = { title, sign_in: signIn, from_started_at: meta?.service?.started_at };
    saveReceipt(next);
    setReceipt(next);
    setPreview(null);
  }

  if (preview && enabled)
    return (
      <ImportPreview
        id={preview.id}
        name={preview.name}
        onBack={() => setPreview(null)}
        onRestoring={(counts) => restoring(`Imported ${countsText(counts)}`, true)}
      />
    );

  let body: ReactNode = null;
  if (enabled) {
    if (loadError && !data)
      body = (
        <Note tone="error" role="alert">
          Could not read the backups: {loadError}{' '}
          <Button size="sm" onClick={() => setReload((n) => n + 1)}>
            Retry
          </Button>
        </Note>
      );
    else if (!data) body = <Skeleton label="Loading backups…" rows={3} />;
    else
      body = (
        <>
          <MakeBackup data={data} onStarted={setData} />
          <BackupList
            data={data}
            onChanged={setData}
            onPreview={(item) => setPreview({ id: item.id, name: item.name })}
            onRestored={(item) => restoring(`Restored ${item.name}`, false)}
          />
        </>
      );
  }
  return (
    <>
      {receipt && (
        <ImportBanner
          receipt={receipt}
          onSignIn={() => onOpenPage('copilot')}
          onDismiss={() => {
            saveReceipt(null);
            setReceipt(null);
          }}
        />
      )}
      {page(body)}
    </>
  );
}

/** The restore's outcome above the page: waiting for the restart, then what came in and the next step. */
function ImportBanner({
  receipt,
  onSignIn,
  onDismiss,
}: Readonly<{ receipt: ImportReceipt; onSignIn: () => void; onDismiss: () => void }>) {
  if (!receipt.done)
    return (
      <div role="status" className={cn('flex items-center gap-3 bg-fill px-4 py-3 text-ui text-ink', corner.md)}>
        <Spinner />
        Replacing UAM data. UAM restarts when it is done.
      </div>
    );
  return (
    <div
      role="status"
      className={cn('flex flex-wrap items-center gap-x-4 gap-y-2 bg-success-wash px-4 py-3', corner.md)}
    >
      <Check aria-hidden="true" className="size-4 shrink-0 text-success" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="text-ui font-semibold text-ink">{receipt.title}</p>
        {receipt.sign_in && (
          <p className="text-caption text-body">Threads cannot run until you sign in to GitHub Copilot.</p>
        )}
      </div>
      {receipt.sign_in && (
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
function MakeBackup({ data, onStarted }: Readonly<{ data: Backups; onStarted: (next: Backups) => void }>) {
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
      onStarted(await api.backups());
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
        </div>
        <Button variant="primary" loading={busy} disabled={!!data.running || !!problem} onClick={() => void make()}>
          Make backup
        </Button>
      </div>
      <label htmlFor={`${id}-usage-box`} className="flex items-start gap-3">
        <Checkbox
          id={`${id}-usage-box`}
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
      <label htmlFor={`${id}-keys-box`} className="flex items-start gap-3">
        <Checkbox
          id={`${id}-keys-box`}
          className="mt-0.5"
          checked={keys}
          onCheckedChange={setKeys}
          aria-describedby={`${id}-keys`}
        />
        <span className="flex flex-col gap-0.5">
          <span className="text-ui text-ink">Include keys and tokens</span>
          <span id={`${id}-keys`} className="text-caption text-muted">
            Custom provider keys and GitLab tokens, encrypted with a passphrase you choose.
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
  onChanged,
  onPreview,
  onRestored,
}: Readonly<{
  data: Backups;
  onChanged: (next: Backups) => void;
  onPreview: (item: BackupItem) => void;
  onRestored: (item: BackupItem) => void;
}>) {
  const api = useApi();
  const file = useRef<HTMLInputElement>(null);
  const [upload, setUpload] = useState<{ name: string; fraction: number; abort: () => void } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const removal = useConfirm<BackupItem>();
  const restore = useConfirm<BackupItem>();
  const [busy, setBusy] = useState(false);
  // The run that just finished: its row stays marked, with Download as the main action.
  const [runId, setRunId] = useState<string | null>(null);
  const [fresh, setFresh] = useState<string | null>(null);
  const current = data.running?.id ?? null;
  if (current !== runId) {
    if (runId && !current) setFresh(runId);
    setRunId(current);
  }

  async function act(run: () => Promise<unknown>, failed: string): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      await run();
      return true;
    } catch (err) {
      setError(`${failed}: ${describeError(err)}`);
      return false;
    } finally {
      setBusy(false);
    }
  }

  function startUpload(f: File) {
    setError(null);
    const sent = api.uploadBackup(f, (fraction) => setUpload((u) => u && { ...u, fraction }));
    setUpload({ name: f.name, fraction: 0, abort: sent.abort });
    sent.done.then(
      ({ id }) => {
        setUpload(null);
        onPreview({
          id,
          kind: 'export',
          name: f.name,
          size: f.size,
          made_at: '',
          secrets: 'none',
          usage_detail: false,
        });
      },
      (err: unknown) => {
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
        <Button variant="secondary" disabled={!!upload} onClick={() => file.current?.click()}>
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
              onCancel={upload.abort}
            />
          )}
          {data.running && (
            <RunRow
              run={data.running}
              busy={busy}
              onCancel={() => void act(() => api.cancelBackup(), 'Could not cancel')}
            />
          )}
          {data.items.map((item) => (
            <ItemRow
              key={item.id}
              item={item}
              fresh={item.id === fresh}
              href={api.backupDownloadUrl(item.id)}
              onPreview={() => onPreview(item)}
              onRestore={() => restore.ask(item)}
              onDelete={() => removal.ask(item)}
            />
          ))}
        </ul>
      )}
      {!upload && !data.running && data.items.length === 0 && <Note>No backups yet.</Note>}
      {error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
      <AlertDialog
        {...removal.props}
        title={`Delete ${removal.target?.name ?? 'this backup'}?`}
        description="The file is removed from this server. Copies you downloaded stay."
        confirmLabel="Delete backup"
        danger
        busy={busy}
        onConfirm={() => {
          const item = removal.target;
          if (!item) return;
          void act(() => api.deleteBackup(item.id), 'Could not delete the backup').then(async (ok) => {
            removal.close();
            if (ok) onChanged(await api.backups());
          });
        }}
      />
      <AlertDialog
        {...restore.props}
        title={`Restore ${restore.target?.name ?? 'this backup'}?`}
        description="UAM puts this data back in place of its current Projects, Threads and settings, then restarts. The current data is backed up first."
        confirmLabel="Restore"
        danger
        busy={busy}
        onConfirm={() => {
          const item = restore.target;
          if (!item) return;
          void act(() => api.restoreBackup(item.id, {}), 'Could not restore').then((ok) => {
            restore.close();
            if (ok) onRestored(item);
          });
        }}
      />
    </div>
  );
}

function ProgressRow({
  title,
  share,
  caption,
  cancelling = false,
  onCancel,
}: Readonly<{ title: string; share: number; caption: string; cancelling?: boolean; onCancel: () => void }>) {
  return (
    <li className={cn(rowBox, 'bg-fill')}>
      <Archive aria-hidden="true" className="size-4 shrink-0 text-muted" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="truncate text-ui text-ink">{title}</span>
        <Meter share={share} fill="bg-activity" className="max-w-72" />
        <span className="text-caption text-muted">{caption}</span>
      </div>
      <Button variant="ghost" size="sm" loading={cancelling} onClick={onCancel}>
        Cancel
      </Button>
    </li>
  );
}

function RunRow({ run, busy, onCancel }: Readonly<{ run: BackupRun; busy: boolean; onCancel: () => void }>) {
  const share = run.total_bytes ? run.done_bytes / run.total_bytes : 0;
  const sizes = `${backupSize(run.done_bytes)} so far, about ${backupSize(run.total_bytes)} in all`;
  return (
    <ProgressRow
      title={run.kind === 'export' ? 'Making backup…' : 'Backing up before the import…'}
      share={share}
      caption={[kindLabel(run.kind), sizes, run.note].filter(Boolean).join(' · ')}
      cancelling={busy}
      onCancel={onCancel}
    />
  );
}

function ItemRow({
  item,
  fresh,
  href,
  onPreview,
  onRestore,
  onDelete,
}: Readonly<{
  item: BackupItem;
  fresh: boolean;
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
  return (
    <li className={cn(rowBox, fresh && 'bg-fill')}>
      <Archive aria-hidden="true" className="size-4 shrink-0 text-muted" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-ui text-ink">{item.name}</span>
        <span className="text-caption text-muted">{details.join(' · ')}</span>
      </div>
      {automatic ? (
        <Button variant="secondary" size="sm" onClick={onRestore}>
          <Undo2 />
          Restore
        </Button>
      ) : (
        <a
          href={href}
          download={item.name}
          aria-label={`Download ${item.name}`}
          className={buttonVariants({ variant: fresh ? 'primary' : 'secondary', size: 'sm' })}
        >
          <Download aria-hidden="true" />
          Download
        </a>
      )}
      <Menu.Root modal={false}>
        <Menu.Trigger
          render={<Button size="icon" aria-label={`Actions for ${item.name}`} className="shrink-0 text-muted" />}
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
                : [{ key: 'preview', label: 'Import…', icon: <FileInput />, onSelect: onPreview }]),
              { key: 'delete', label: 'Delete…', icon: <Trash2 />, danger: true, onSelect: onDelete },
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
  onRestoring,
}: Readonly<{
  id: string;
  name: string;
  onBack: () => void;
  onRestoring: (counts: BackupPreview['counts']) => void;
}>) {
  const api = useApi();
  const [preview, setPreview] = useState<BackupPreview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [remap, setRemap] = useState<Record<string, string>>({});
  const [passphrase, setPassphrase] = useState('');
  const [without, setWithout] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const replace = useConfirm<true>();

  useEffect(() => {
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
    setUnlocking(true);
    setError(null);
    try {
      const p = await api.previewBackup(id, passphrase);
      setPreview((prev) => prev && { ...prev, secrets: p.secrets, tries_left: p.tries_left });
    } catch (e) {
      setError(`Could not check the passphrase: ${describeError(e)}`);
    } finally {
      setUnlocking(false);
    }
  }

  async function restore() {
    if (!preview) return;
    setBusy(true);
    setError(null);
    const withSecrets = preview.secrets !== 'none' && !without;
    try {
      await api.restoreBackup(id, {
        remap: remapBody(preview.projects, remap),
        ...(withSecrets ? { passphrase } : {}),
        ...(without ? { without_secrets: true } : {}),
      });
      replace.close();
      onRestoring(preview.counts);
    } catch (e) {
      replace.close();
      if (isStatus(e, 422)) {
        const tries = Number(e.body.tries_left ?? 0);
        setPreview({ ...preview, secrets: 'wrong_passphrase', tries_left: tries });
      } else setError(`Could not import: ${describeError(e)}`);
    } finally {
      setBusy(false);
    }
  }

  const crumbs = (
    <nav aria-label="Breadcrumb" className="flex items-center gap-1 text-ui">
      <Button size="sm" className="gap-1 px-1 text-muted" onClick={onBack}>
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
  if (!preview)
    return (
      <section aria-labelledby="import-preview-title" className="flex flex-col gap-4 px-1">
        {crumbs}
        <h2 id="import-preview-title" className="text-display-sm break-all text-ink">
          {name}
        </h2>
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
  const secretsBlock = locked && !without;
  const madeAt = preview.manifest?.made_at;
  const secretsLine = { none: 'Keys and tokens left out.', unlocked: 'Keys and tokens unlocked.' }[
    preview.secrets as 'none' | 'unlocked'
  ];
  let blocked: string | null = null;
  if (missing.length)
    blocked = `Choose a folder or Skip for ${missing.length === 1 ? '1 Project' : `${missing.length} Projects`}.`;
  else if (secretsBlock) blocked = 'Unlock the keys and tokens, or import without them.';

  return (
    <section aria-labelledby="import-preview-title" className="flex flex-col gap-5 px-1">
      {crumbs}
      <div className="flex flex-col gap-0.5">
        <h2 id="import-preview-title" className="text-display-sm break-all text-ink">
          {name}
        </h2>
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
      <ProjectFolders preview={preview} remap={remap} onRemap={(pid, dir) => setRemap((r) => ({ ...r, [pid]: dir }))} />
      <div className="flex flex-col gap-2">
        <Heading>Versions</Heading>
        <Mark ok={preview.versions.uam.ok}>
          {preview.versions.uam.backup === preview.versions.uam.here
            ? `UAM ${preview.versions.uam.backup} made it; this machine runs the same version.`
            : `UAM ${preview.versions.uam.backup} made it; this machine runs ${preview.versions.uam.here}.`}
        </Mark>
        <Mark ok={!preview.versions.copilot_cli.newer_in_backup}>
          {`Copilot CLI ${preview.versions.copilot_cli.backup} made it; this machine has ${preview.versions.copilot_cli.here}.`}
          {preview.versions.copilot_cli.newer_in_backup && ' Update the CLI before you resume Threads.'}
        </Mark>
      </div>
      {preview.secrets !== 'none' && (
        <div className="flex flex-col gap-2">
          <Heading>Keys and tokens</Heading>
          {preview.secrets === 'unlocked' ? (
            <Mark ok>Unlocked. Custom provider keys, GitLab tokens and MCP values come in too.</Mark>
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
                    autoComplete="off"
                    className="min-w-0 flex-1 basis-48"
                    disabled={without}
                    aria-invalid={preview.secrets === 'wrong_passphrase' || undefined}
                    value={passphrase}
                    onChange={(e) => setPassphrase(e.target.value)}
                  />
                  <Button type="submit" variant="secondary" loading={unlocking} disabled={!passphrase || without}>
                    Unlock
                  </Button>
                </form>
              )}
              {preview.secrets === 'wrong_passphrase' && (
                <Note tone="error" role="alert">
                  {noTries
                    ? 'Wrong passphrase. No tries left; import without keys and tokens.'
                    : `Wrong passphrase. ${preview.tries_left} ${preview.tries_left === 1 ? 'try' : 'tries'} left.`}
                </Note>
              )}
              {preview.secrets === 'encrypted' && (
                <p className="text-caption text-muted">
                  {preview.tries_left} {preview.tries_left === 1 ? 'try' : 'tries'} left.
                </p>
              )}
              <label htmlFor="import-without-secrets" className="flex items-center gap-3 text-ui text-ink">
                <Checkbox id="import-without-secrets" checked={without} onCheckedChange={setWithout} />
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
          {preview.backup_first.projects === 1 ? 'Project' : 'Projects'}, {preview.backup_first.threads}{' '}
          {preview.backup_first.threads === 1 ? 'Thread' : 'Threads'}) and their Copilot sessions go to{' '}
          <span className="font-mono text-body">{preview.backup_first.path}</span>.
        </p>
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
        <Button onClick={onBack}>Cancel</Button>
        <Button variant="destructive" disabled={!!blocked} onClick={() => replace.ask(true)}>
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
        title="Replace UAM data?"
        description={`UAM replaces its Projects, Threads and settings with the ${countsText(preview.counts)} in this backup, then restarts. The current data is backed up first; Restore on that backup puts it back.`}
        confirmLabel="Replace UAM data"
        danger
        busy={busy}
        onConfirm={() => void restore()}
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
        const suggested = !!p.suggestion && value === p.suggestion.dir;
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
                  Skipped. It comes in archived, with its Threads.
                </p>
                <Button size="sm" variant="secondary" onClick={() => onRemap(p.id, p.suggestion?.dir ?? '')}>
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
                    aria-expanded={choosing === p.id}
                    onClick={() => setChoosing(choosing === p.id ? null : p.id)}
                  >
                    <FolderOpen />
                    Choose
                  </Button>
                  <Button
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
                      start={value}
                      onUse={(dir) => {
                        onRemap(p.id, dir);
                        setChoosing(null);
                      }}
                      onClose={() => setChoosing(null)}
                    />
                  </Suspense>
                )}
                {suggested && (
                  <Mark ok>
                    {p.suggestion?.same_remote
                      ? `Folder found. Same remote${p.git_remote ? `, ${p.git_remote}` : ''}.`
                      : 'Folder found with the same name.'}
                  </Mark>
                )}
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}
