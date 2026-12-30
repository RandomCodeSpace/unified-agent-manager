import { Banner } from '@nodaic/ui';
// The bars across the top of the main pane: connection lost, a provider that is slow or signed out, threads that could
// not be saved, a full disk, unreadable entries, remote branches, and the red line of what failed.
import { useMemo } from 'react';
import type { Meta } from '../../api';
import type { Connection, State } from '../../state';
import { DiskNotice } from '../DiskNotice';
import { RemoteNotice } from '../RemoteNotice';
import type { SettingsPage } from '../SettingsNav';
import { ConnectionWords } from '../sidebar/connection';
import { Button } from '../ui/button';
import { UnreadableNotice } from '../UnreadableNotice';
import type { useNoticeLine } from '../../lib/useNoticeLine';

/** The providers that a bar is about, and the one that blocks the app. */
export function useProviderBars(meta: Meta | null) {
  // Providers that cannot work (signed out, or a CLI that is missing or too old): a banner over the pane says why until they can.
  const unavailable = useMemo(
    () =>
      (meta?.providers ?? []).filter(
        (p) => p.signed_out || (!p.available && !p.starting && !p.account_mismatch && p.reason),
      ),
    [meta],
  );
  // One whose CLI has not answered yet: the service asks it again by itself.
  const slowToStart = useMemo(() => (meta?.providers ?? []).filter((p) => p.starting), [meta]);
  // A provider signed in as another account than the one this server is linked to blocks the app: only Settings stays open.
  const mismatched = useMemo(() => (meta?.providers ?? []).find((p) => p.account_mismatch) ?? null, [meta]);
  return { unavailable, slowToStart, mismatched };
}

export function ConnectionBanner({ connection }: Readonly<{ connection: Connection }>) {
  if (connection === 'connected') return null;
  return (
    <Banner lasting role="status" tone={connection === 'offline' ? 'danger' : 'warning'}>
      <ConnectionWords connection={connection} />
    </Banner>
  );
}

export function PageBars({
  state,
  connection,
  providers: { unavailable, slowToStart },
  noticeLine: { notice, setNotice },
  onAccount,
  onSettingsPage,
}: Readonly<{
  state: State;
  /** As the pane shows it: a short loss is not told. */
  connection: Connection;
  providers: ReturnType<typeof useProviderBars>;
  noticeLine: ReturnType<typeof useNoticeLine>;
  /** Opens Settings on a provider's account; none while Settings is open. */
  onAccount: ((provider: string) => void) | undefined;
  onSettingsPage: (page: SettingsPage, setting?: string) => void;
}>) {
  return (
    <>
      <ConnectionBanner connection={connection} />
      {slowToStart.map((p) => (
        <Banner key={p.name} lasting role="status" tone="warning">
          {p.reason}
        </Banner>
      ))}
      {unavailable.map((p) => (
        <Banner
          key={p.name}
          lasting
          role="status"
          tone="warning"
          actions={
            onAccount && (
              <Button size="sm" variant="secondary" onClick={() => onAccount(p.name)}>
                Open Settings
              </Button>
            )
          }
        >
          {p.reason || `${p.display_name} is signed out. Sign in in Settings.`}
        </Banner>
      ))}
      {state.saveError && (
        <Banner lasting role="status" tone="danger">
          {/* shortcut: matches the store's ErrSetAside text, whose message says what to do instead; a typed field if more kinds need their own advice */}
          Threads could not be saved: {state.saveError}.
          {state.saveError.includes('was set aside') ? '' : ' UAM tries again every 30 seconds.'}
        </Banner>
      )}
      <DiskNotice disk={state.loaded ? state.diskLow : undefined} onOpen={onSettingsPage} />
      <UnreadableNotice entries={state.unreadable} />
      <RemoteNotice
        due={state.loaded && !!state.settings.remote_notice}
        onOpen={() => onSettingsPage('worktrees', 'delete-remote-branches')}
      />
      {notice && (
        <Banner role="alert" tone="danger" open onOpenChange={() => setNotice(null)}>
          {notice}
        </Banner>
      )}
    </>
  );
}
