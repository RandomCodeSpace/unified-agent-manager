// Backups: make one, keep the newest on the server, and bring one in from another machine.
import { Note as NdNote, SettingGroup } from '@nodaic/ui';
import { useState } from 'react';
import { countsText, markImportSeen, seenImport } from '../../lib/backups';
import { Skeleton, useApp } from '../common';
import { Button } from '../ui/button';
import { ImportPreview } from './backups/importPreview';
import { BackupList } from './backups/list';
import { MakeBackup } from './backups/makeBackup';
import { useBackups } from './backups/useBackups';
import { Page, Refusal, type AddSetting, type SearchSources } from './parts';

export function searchBackups(add: AddSetting, { settings }: SearchSources) {
  if (!settings.backups) return;
  add('backups', 'backup-usage', 'Include the detailed usage database', 'make backup export');
  add('backups', 'backup-keys', 'Include keys and tokens', 'make backup export secrets passphrase');
}

type Open = (page: string, setting?: string) => void;

export function BackupsPage({ open }: Readonly<{ open: Open }>) {
  const { settings } = useApp();
  return (
    <Page>
      {settings.backups ? (
        <Backups open={open} />
      ) : (
        <SettingGroup
          title="This feature is off"
          detail="UAM makes no copy of its projects, threads and settings."
          aside={
            <Button size="sm" variant="secondary" onClick={() => open('features', 'backups')}>
              Turn on in Features
            </Button>
          }
        />
      )}
    </Page>
  );
}

/**
 * A restore is the server's running job (kind `restore`); once UAM has restarted, `last_import` says what came in until
 * this browser dismisses it.
 */
function Backups({ open }: Readonly<{ open: Open }>) {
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
  } = useBackups();
  if (preview)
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
  return (
    <>
      {last && last.at !== seen && !restoring && (
        <NdNote
          form="area"
          tone="success"
          role="status"
          title={`Imported ${countsText(last.counts)}`}
          onOpenChange={() => {
            markImportSeen(last.at);
            setSeen(last.at);
          }}
          action={
            signedOut && (
              <Button size="sm" variant="primary" onClick={() => open('accounts', 'account-copilot')}>
                Sign in to Copilot
              </Button>
            )
          }
        >
          {signedOut && 'Threads cannot run until you sign in to GitHub Copilot.'}
        </NdNote>
      )}
      {loadError && <Refusal text={`Could not read the backups: ${loadError}`} again={retry} />}
      {!data && !loadError && <Skeleton label="Loading backups…" rows={3} />}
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
    </>
  );
}
