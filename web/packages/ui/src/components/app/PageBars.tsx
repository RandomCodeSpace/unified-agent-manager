import { Banner } from '@nodaic/ui';
// The bars across the top of the main pane: connection lost, a provider that is slow or signed out, threads that could
// not be saved, a full disk, unreadable entries, remote branches, and the red line of what failed.
import { memo, Suspense, useContext, useMemo } from 'react';
import type { Meta } from '../../api';
import { lazyAgain } from '../../lib/lazyAgain';
import { usePage } from '../../lib/page';
import { PaneContext, usePane } from '../../lib/shownPane';
import { DiskNotice } from '../DiskNotice';
import type { SettingsPage } from '../SettingsNav';
import { ConnectionWords } from '../sidebar/connection';
import { Button } from '../ui/button';
import type { useNoticeLine } from '../../lib/useNoticeLine';

// Few pages ever show one of these.
const UnreadableNotice = lazyAgain(() => import('../UnreadableNotice').then((m) => ({ default: m.UnreadableNotice })));
const RemoteNotice = lazyAgain(() => import('../RemoteNotice').then((m) => ({ default: m.RemoteNotice })));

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

/** As the pane tells it: a short loss is not told. */
export function ConnectionBanner() {
  const { connection } = useContext(PaneContext);
  if (connection === 'connected') return null;
  return (
    <Banner lasting role="status" tone={connection === 'offline' ? 'danger' : 'warning'}>
      <ConnectionWords connection={connection} />
    </Banner>
  );
}

export type PageBarsProps = Readonly<{
  providers: ReturnType<typeof useProviderBars>;
  noticeLine: ReturnType<typeof useNoticeLine>;
  /** Opens Settings on a provider's account; none while Settings is open. */
  onAccount: ((provider: string) => void) | undefined;
  onSettingsPage: (page: SettingsPage, setting?: string) => void;
}>;

/** `place`: at the top of a view, or in the list of threads, which has the whole page on Home and for a search. */
export const PageBars = memo(function PageBars({
  providers: { unavailable, slowToStart },
  noticeLine: { notice, setNotice },
  onAccount,
  onSettingsPage,
  place,
  disk = true,
}: PageBarsProps &
  Readonly<{
    place: 'view' | 'list';
    /** Without it, something else says that the disk is full. */
    disk?: boolean;
  }>) {
  const listShown = usePane((pane) => pane.listShown);
  const loaded = usePage((s) => s.loaded);
  const saveError = usePage((s) => s.saveError);
  const diskLow = usePage((s) => s.diskLow);
  const unreadable = usePage((s) => s.unreadable);
  const remoteNotice = usePage((s) => !!s.settings.remote_notice);
  if (listShown !== (place === 'list')) return null;
  return (
    <>
      <ConnectionBanner />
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
      {saveError && (
        <Banner lasting role="status" tone="danger">
          {/* shortcut: matches the store's ErrSetAside text, whose message says what to do instead; a typed field if more kinds need their own advice */}
          Threads could not be saved: {saveError}.
          {saveError.includes('was set aside') ? '' : ' UAM tries again every 30 seconds.'}
        </Banner>
      )}
      {disk && <DiskNotice disk={loaded ? diskLow : undefined} onOpen={onSettingsPage} />}
      <Suspense>
        {unreadable && <UnreadableNotice entries={unreadable} />}
        {loaded && remoteNotice && (
          <RemoteNotice due onOpen={() => onSettingsPage('worktrees', 'delete-remote-branches')} />
        )}
      </Suspense>
      {notice && (
        <Banner role="alert" tone="danger" open onOpenChange={() => setNotice(null)}>
          {notice}
        </Banner>
      )}
    </>
  );
});
