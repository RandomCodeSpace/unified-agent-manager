import { ChevronLeft } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useApi } from '../../../ApiContext';
import { describeError, isStatus, type BackupPreview } from '../../../api';
import { backupWhen, countsText, initialRemap, remapBody, unmapped } from '../../../lib/backups';
import { cn } from '../../../lib/cn';
import { Note, Skeleton } from '../../common';
import { AlertDialog, useConfirm } from '../../ui/dialog';
import { Button, corner } from '../../ui/button';
import { Checkbox } from '../../ui/checkbox';
import { Input } from '../../ui/input';
import { Mark, Heading } from './parts';
import { ProjectFolders } from './projectFolders';

/** The import preview, in place of the page: what comes in, where each Project goes, and Replace UAM data. */
export function ImportPreview({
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
