// The bars across the top of the main pane: connection lost, a provider that is slow or signed out, threads that could
// not be saved, a full disk, unreadable entries, remote branches, and the red line of what failed.
import { X } from 'lucide-react';
import { useMemo } from 'react';
import type { Meta } from '../../api';
import type { Connection, State } from '../../state';
import { Dot } from '../common/status';
import { DiskNotice } from '../DiskNotice';
import { RemoteNotice } from '../RemoteNotice';
import type { SettingsPage } from '../SettingsNav';
import { ConnectionWords } from '../sidebar/connection';
import { Button } from '../ui/button';
import { UnreadableNotice } from '../UnreadableNotice';
import { cn } from '../../lib/cn';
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
      {connection !== 'connected' && (
        <output
          className={cn(
            'flex items-center gap-2 px-4 py-1.5 text-caption animate-fade-in',
            connection === 'offline' ? 'bg-error-wash text-error' : 'bg-warning-wash text-warning',
          )}
        >
          <Dot tone={connection === 'offline' ? 'error' : 'warning'} />
          <ConnectionWords connection={connection} />
        </output>
      )}
      {slowToStart.map((p) => (
        <output
          key={p.name}
          className="flex items-center gap-2 bg-warning-wash px-4 py-1 text-caption text-warning animate-fade-in"
        >
          <Dot tone="warning" />
          {p.reason}
        </output>
      ))}
      {unavailable.map((p) => (
        <output
          key={p.name}
          className="flex items-center gap-2 bg-warning-wash px-4 py-1 text-caption text-warning animate-fade-in"
        >
          <Dot tone="warning" />
          <span className="flex-1">{p.reason || `${p.display_name} is signed out. Sign in in Settings.`}</span>
          {onAccount && (
            <Button size="sm" variant="secondary" onClick={() => onAccount(p.name)}>
              Open Settings
            </Button>
          )}
        </output>
      ))}
      {state.saveError && (
        <output className="flex items-center gap-2 bg-error-wash px-4 py-1 text-caption text-error animate-fade-in">
          <Dot tone="error" />
          {/* shortcut: matches the store's ErrSetAside text, whose message says what to do instead; a typed field if more kinds need their own advice */}
          <span className="flex-1">
            Threads could not be saved: {state.saveError}.
            {state.saveError.includes('was set aside') ? '' : ' UAM tries again every 30 seconds.'}
          </span>
        </output>
      )}
      <DiskNotice disk={state.loaded ? state.diskLow : undefined} onOpen={onSettingsPage} />
      <UnreadableNotice entries={state.unreadable} />
      <RemoteNotice
        due={state.loaded && !!state.settings.remote_notice}
        onOpen={() => onSettingsPage('worktrees', 'delete-remote-branches')}
      />
      {notice && (
        <p
          className="flex items-center gap-2 bg-error-wash px-4 py-1.5 text-caption text-error animate-fade-in"
          role="alert"
        >
          <span className="flex-1">{notice}</span>
          <Button
            size="icon"
            variant="ghost"
            aria-label="Dismiss"
            className="text-error hover:bg-error-wash hover:text-error"
            onClick={() => setNotice(null)}
          >
            <X />
          </Button>
        </p>
      )}
    </>
  );
}
