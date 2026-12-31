// What the page has to say, as one line for each fact: above the message field of a thread, in the head of Home, and at
// the foot of a view without a message field. Nothing lies over the work.
import { Banner, Note, type NoteProps } from '@nodaic/ui';
import { CircleX, TriangleAlert } from 'lucide-react';
import { createContext, memo, Suspense, useContext, useMemo, type ReactElement, type ReactNode, type Ref } from 'react';
import type { Meta } from '../../api';
import { lazyAgain } from '../../lib/lazyAgain';
import { usePage } from '../../lib/page';
import { PaneContext, usePane } from '../../lib/shownPane';
import type { PutAway } from '../../lib/undo';
import { LINK_GONE, type useNoticeLine } from '../../lib/useNoticeLine';
import { useDiskLine, useRemoteNotice, useUnreadableLine } from '../../lib/usePageLines';
import type { Offer } from '../NotifyOffer';
import type { SettingsPage } from '../SettingsNav';
import { ConnectionWords } from '../sidebar/connection';
import { Button } from '../ui/button';

/** Only a thread that is put away from its own menu needs it. */
const UndoLine = lazyAgain(() => import('./UndoLine').then((m) => ({ default: m.UndoLine })));

interface Line {
  id: string;
  tone: 'danger' | 'warning' | 'info' | 'neutral';
  /** Strong, with the icon of the tone. */
  title?: string;
  text?: ReactNode;
  /** In the head of Home. */
  short?: string;
  action?: ReactNode;
  onClose?: () => void;
  /** What a screen reader hears by itself; without it, the line itself. */
  said?: string;
  /** Without it, a red line interrupts a screen reader, and each other one waits. */
  role?: 'alert' | 'status';
}

const ICON: Partial<Record<Line['tone'], ReactElement>> = { danger: <CircleX />, warning: <TriangleAlert /> };

/** One line of 36 px, on a phone with its button below the text. */
export function NoticeLine({
  line: { tone, title, text, action, onClose, said, role: own },
  at,
}: Readonly<{ line: Omit<Line, 'id'>; at?: Ref<HTMLDivElement> }>) {
  const role = said === undefined ? (own ?? (tone === 'danger' ? 'alert' : 'status')) : 'group';
  // Nodaic allows only some pairs of these: an icon stands at a title, and `open` comes with its close button.
  const props = {
    ref: at,
    tabIndex: at ? -1 : undefined,
    role,
    'aria-label': said === undefined ? undefined : title,
    tone,
    title,
    icon: title ? ICON[tone] : undefined,
    action,
    ...(onClose && { open: true, onOpenChange: onClose }),
  } as NoteProps;
  return (
    <>
      {said !== undefined && <output className="sr-only">{said}</output>}
      <Note {...props}>{text && <p className="[overflow-wrap:anywhere]">{text}</p>}</Note>
    </>
  );
}

export interface Undo {
  /** The thread that was just settled or archived, and that no row says. */
  last: PutAway | null;
  undo: (away: PutAway) => void;
  end: () => void;
}

interface Notices {
  lines: readonly Line[];
  undo: Undo;
}

const NONE: Notices = { lines: [], undo: { last: null, undo: () => {}, end: () => {} } };
const NoticesContext = createContext(NONE);

/** The providers that a line is about, and the one that blocks the app. */
export function useProviderBars(meta: Meta | null) {
  // Providers that cannot work (signed out, or a CLI that is missing or too old): a line says why until they can.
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

export function PageNoticesProvider({
  providers: { unavailable, slowToStart },
  noticeLine: { notice, setNotice, said, setSaid },
  updated,
  offer,
  undo,
  onAccount,
  onSettingsPage,
  children,
}: Readonly<{
  providers: ReturnType<typeof useProviderBars>;
  noticeLine: ReturnType<typeof useNoticeLine>;
  /** A newer version of UAM waits for a Reload. */
  updated: boolean;
  /** To turn notifications on. */
  offer: Offer | null;
  undo: Undo;
  /** Opens Settings on a provider's account; none while Settings is open. */
  onAccount: ((provider: string) => void) | undefined;
  onSettingsPage: (page: SettingsPage, setting?: string) => void;
  children: ReactNode;
}>) {
  const { connection } = useContext(PaneContext);
  const saveError = usePage((s) => s.saveError);
  const disk = useDiskLine();
  const unreadable = useUnreadableLine();
  const remote = useRemoteNotice();
  const gone = usePane((pane) => pane.kind === 'gone');
  const lines = useMemo(() => {
    const all: (Line | false | null | undefined)[] = [
      !!notice && { id: 'notice', tone: 'danger', text: notice, onClose: () => setNotice(null) },
      !!saveError && {
        id: 'save',
        tone: 'danger',
        role: 'status',
        // shortcut: matches the store's ErrSetAside text, whose message says what to do instead; a typed field if more kinds need their own advice
        text: `Threads could not be saved: ${saveError}.${saveError.includes('was set aside') ? '' : ' UAM tries again every 30 seconds.'}`,
      },
      connection !== 'connected' && {
        id: 'connection',
        tone: connection === 'offline' ? 'danger' : 'warning',
        role: 'status',
        text: <ConnectionWords connection={connection} />,
      },
      ...unavailable.map((p): Line => ({
        id: `provider ${p.name}`,
        tone: 'warning',
        text: p.reason || `${p.display_name} is signed out. Sign in in Settings.`,
        action: onAccount && (
          <Button size="sm" variant="secondary" onClick={() => onAccount(p.name)}>
            Open Settings
          </Button>
        ),
      })),
      ...slowToStart.map((p): Line => ({ id: `starts ${p.name}`, tone: 'warning', text: p.reason })),
      disk && {
        id: 'disk',
        tone: disk.full ? 'danger' : 'warning',
        title: disk.title,
        text: disk.text,
        short: disk.short,
        said: disk.said,
        onClose: disk.close,
        action: disk.settings ? (
          <Button size="sm" variant="secondary" onClick={() => onSettingsPage('health')}>
            Open Health
          </Button>
        ) : (
          <Button size="sm" variant="secondary" onClick={() => onSettingsPage('worktrees')}>
            Remove old worktrees
          </Button>
        ),
      },
      unreadable && {
        id: 'unreadable',
        tone: 'warning',
        text: `This UAM version cannot use ${unreadable.entries}. They stay saved unchanged. Update UAM to use them again.`,
        onClose: unreadable.close,
      },
      remote && {
        id: 'remote',
        tone: 'info',
        text: 'When UAM deletes a merged branch that it made, it now deletes it on origin too. New threads now start in a worktree from origin.',
        onClose: remote.close,
        action: (
          <Button size="sm" variant="secondary" onClick={() => onSettingsPage('worktrees', 'delete-remote-branches')}>
            Open the settings
          </Button>
        ),
      },
      updated && {
        id: 'updated',
        tone: 'info',
        text: 'UAM was updated.',
        action: (
          <Button size="sm" variant="secondary" onClick={() => window.location.reload()}>
            Reload
          </Button>
        ),
      },
      offer && {
        id: 'offer',
        tone: 'neutral',
        text: offer.text,
        action: (
          <>
            <Button size="sm" onClick={offer.later}>
              Not now
            </Button>
            {offer.turnOn && (
              <Button size="sm" variant="secondary" onClick={offer.turnOn}>
                Turn on
              </Button>
            )}
          </>
        ),
      },
      (!!said || gone) && {
        id: 'said',
        tone: 'neutral',
        text: said ?? LINK_GONE,
        onClose: said ? () => setSaid(null) : undefined,
      },
    ];
    return all.filter((line) => !!line);
  }, [
    notice,
    setNotice,
    saveError,
    connection,
    unavailable,
    slowToStart,
    onAccount,
    disk,
    unreadable,
    remote,
    updated,
    offer,
    said,
    setSaid,
    gone,
    onSettingsPage,
  ]);
  const value = useMemo(() => ({ lines, undo }), [lines, undo]);
  return <NoticesContext value={value}>{children}</NoticesContext>;
}

/** What stands in the head of Home. */
const inHead = ({ id }: Line) => id === 'said' || id === 'disk';

/** The lines above a message field, or at the foot of Home (`home`), whose head has the others. */
export const PageNotices = memo(function PageNotices({
  home,
  className,
}: Readonly<{ home?: boolean; className?: string }>) {
  const { lines, undo } = useContext(NoticesContext);
  const { last } = undo;
  const shown = home ? lines.filter((line) => !inHead(line)) : lines;
  if (!shown.length && !last) return null;
  return (
    <div data-notices="" className={className ?? 'flex flex-col gap-1.5 pb-1.5'}>
      {shown.map((line) => (
        <NoticeLine key={line.id} line={line} />
      ))}
      {last && (
        <Suspense>
          <UndoLine {...undo} last={last} />
        </Suspense>
      )}
    </div>
  );
});

/** The quiet line in the head of Home, and the disk. */
export function HomeNotices() {
  const { lines } = useContext(NoticesContext);
  return lines.filter(inHead).map(({ id, tone, title, text, short, action }) => (
    <div
      key={id}
      role="status"
      className={
        tone === 'neutral'
          ? 'text-caption text-muted'
          : `flex flex-wrap items-center gap-2 text-caption ${tone === 'danger' ? 'text-error' : 'text-warning'}`
      }
    >
      {tone !== 'neutral' && <span className="[&>svg]:size-4">{ICON[tone]}</span>}
      <span className="min-w-0">
        {title} {short ?? text}
      </span>
      {action}
    </div>
  ));
}

/** At the foot of what has no message field: Home, a page over the thread, and a view that waits or says why there is none. */
export function FootNotices() {
  const covered = usePane((pane) => pane.covered);
  const kind = usePane((pane) => pane.kind);
  const listShown = usePane((pane) => pane.listShown);
  if (!covered && (kind === 'thread' || kind === 'new')) return null;
  return (
    <PageNotices
      home={listShown}
      className="flex shrink-0 flex-col gap-1.5 px-3 pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:px-6"
    />
  );
}

/** In Settings, which covers the page: a short loss is not told. */
export function ConnectionBanner() {
  const { connection } = useContext(PaneContext);
  if (connection === 'connected') return null;
  return (
    <Banner lasting role="status" tone={connection === 'offline' ? 'danger' : 'warning'}>
      <ConnectionWords connection={connection} />
    </Banner>
  );
}
