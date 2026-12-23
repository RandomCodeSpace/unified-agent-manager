import { Check, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { countsText, markImportSeen, seenImport } from '../../lib/backups';
import { cn } from '../../lib/cn';
import { Note, Skeleton, useApp } from '../common';
import type { SettingsPage } from '../SettingsNav';
import { Button, corner } from '../ui/button';
import { PendingSection, Section, type AddSetting } from './parts';
import { MakeBackup } from './backups/makeBackup';
import { BackupList } from './backups/list';
import { ImportPreview } from './backups/importPreview';
import { useBackups } from './backups/useBackups';

/** The page's subtitle under its title and switch. */
export const BACKUPS_SUBTITLE =
  'Move projects, threads and settings to another machine. Copilot sign-in never leaves this machine.';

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
  const { meta } = useApp();
  const [seen, setSeen] = useState(seenImport);
  const {
    data,
    loadError,
    retry,
    refresh,
    apply,
    restoring,
    stalled,
    stopWaiting,
    preview,
    openPreview,
    closePreview,
    startRestore,
  } = useBackups(enabled);

  if (preview && enabled)
    return (
      <ImportPreview
        key={preview.id}
        id={preview.id}
        name={preview.name}
        onBack={closePreview}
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
            <Button size="sm" onClick={retry}>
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
              stalled={stalled}
              refresh={refresh}
              apply={apply}
              onStopWaiting={stopWaiting}
              onPreview={openPreview}
              onRestore={startRestore}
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
