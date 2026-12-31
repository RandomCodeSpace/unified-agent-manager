import { Card, ChevronLeftIcon, Heading as NdHeading, Question, Separator, Stat } from '@nodaic/ui';
import { backupWhen, countsText, unmapped } from '../../../lib/backups';
import { Note, Skeleton } from '../../common';
import { Button } from '../../ui/button';
import { Checkbox } from '../../ui/checkbox';
import { Input } from '../../ui/input';
import { Refusal } from '../parts';
import { Mark, Heading } from './parts';
import { ProjectFolders } from './projectFolders';
import { useImportPreview } from './useImportPreview';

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
  const {
    preview,
    loadError,
    remap,
    setRemap,
    passphrase,
    setPassphrase,
    without,
    setWithout,
    unlocking,
    unlockError,
    unlock,
    busy,
    error,
    asked,
    setAsked,
    restore,
    title,
  } = useImportPreview(id, onRestore);

  const crumbs = (
    <nav aria-label="Breadcrumb" className="flex items-center gap-1 text-ui">
      <Button size="sm" tone="neutral" disabled={busy} onClick={onBack}>
        <ChevronLeftIcon />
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
    <NdHeading level={2} size="m" ref={title} tabIndex={-1} id="import-preview-title" className="break-all">
      {name}
    </NdHeading>
  );
  if (!preview)
    return (
      // The same section, nav and heading box as the loaded page: the heading (focused on open) stays the same element.
      <section aria-labelledby="import-preview-title" className="flex max-w-3xl flex-col gap-5 pt-3">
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
    <section aria-labelledby="import-preview-title" className="flex max-w-3xl flex-col gap-5 pt-3">
      {crumbs}
      <div className="flex flex-col gap-0.5">
        {heading}
        <p className="text-caption text-muted">
          {[madeAt && `Made ${backupWhen(madeAt)}.`, secretsLine ?? 'Keys and tokens encrypted.']
            .filter(Boolean)
            .join(' ')}
        </p>
      </div>
      <div className="grid grid-cols-3 gap-2">
        {(
          [
            ['Projects', preview.counts.projects],
            ['Threads', preview.counts.threads],
            ['Routines', preview.counts.routines],
          ] as const
        ).map(([label, n]) => (
          <Card key={label}>
            <Stat label={label} value={n.toLocaleString()} />
          </Card>
        ))}
      </div>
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
              <Checkbox
                checked={without}
                disabled={busy}
                onCheckedChange={(on) => {
                  setWithout(on);
                  if (on) setPassphrase('');
                }}
              >
                Import without keys and tokens
              </Checkbox>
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
      <Separator />
      <Question
        open={asked}
        title={`UAM replaces its projects, threads and settings with the ${countsText(preview.counts)} in this backup, then restarts. The current data is backed up first; Restore on that backup puts it back.`}
        onCancel={() => setAsked(false)}
        actions={
          <Button variant="destructive" onClick={() => void restore(preview)}>
            Replace UAM data
          </Button>
        }
      >
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" loading={busy} disabled={!!blocked} onClick={() => setAsked(true)}>
            Replace UAM data…
          </Button>
          <Button variant="ghost" disabled={busy} onClick={onBack}>
            Cancel
          </Button>
          <p className="min-w-0 flex-1 text-caption text-muted">{blocked ?? 'UAM restarts when it is done.'}</p>
        </div>
      </Question>
      {error && <Refusal text={error} />}
    </section>
  );
}
