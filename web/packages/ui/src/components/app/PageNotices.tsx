// What the page has to say, as one line for each fact: above the message field of a thread, in the head of Home, and at
// the foot of a view without a message field. Nothing lies over the work.
import { Note, type NoteProps } from '@nodaic/ui';
import { CircleX, TriangleAlert } from 'lucide-react';
import { createContext, memo, Suspense, useContext, useMemo, type ReactElement, type ReactNode, type Ref } from 'react';
import type { Meta } from '../../api';
import { cn } from '../../lib/cn';
import { lazyAgain } from '../../lib/lazyAgain';
import { usePage } from '../../lib/page';
import { PaneContext, usePane } from '../../lib/shownPane';
import type { PutAway } from '../../lib/undo';
import { LINK_GONE, type useNoticeLine } from '../../lib/useNoticeLine';
import { ConnectionWords } from '../sidebar/connection';
import { Button } from '../ui/button';

/** Only a thread that is put away from its own menu needs it. */
const UndoLine = lazyAgain(() => import('./UndoLine').then((m) => ({ default: m.UndoLine })));

export interface Line {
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
  end: (away: PutAway) => void;
}

interface Notices {
  lines: readonly Line[];
  undo: Undo;
}

/** The lines of RareLines.tsx, whose code comes after the page. */
export interface Rare {
  facts: readonly Line[];
  /** To turn notifications on. */
  offer: Line | null;
}
export const NO_LINES: Rare = { facts: [], offer: null };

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
  rare,
  undo,
  onAccount,
  inAccounts,
  children,
}: Readonly<{
  providers: ReturnType<typeof useProviderBars>;
  noticeLine: ReturnType<typeof useNoticeLine>;
  /** A newer version of UAM waits for a Reload. */
  updated: boolean;
  rare: Rare;
  undo: Undo;
  /** Opens Settings on a provider's account; none while Settings is open. */
  onAccount: ((provider: string) => void) | undefined;
  /** True while Settings → Accounts is open, where sign-in controls are already on screen. */
  inAccounts?: boolean;
  children: ReactNode;
}>) {
  const { connection } = useContext(PaneContext);
  const saveError = usePage((s) => s.saveError);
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
      ...unavailable
        .filter((p) => !(inAccounts && p.signed_out))
        .map((p): Line => ({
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
      ...rare.facts,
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
      rare.offer,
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
    rare,
    inAccounts,
    updated,
    said,
    setSaid,
    gone,
  ]);
  const value = useMemo(() => ({ lines, undo }), [lines, undo]);
  return <NoticesContext value={value}>{children}</NoticesContext>;
}

/** What stands in the head of Home. */
const inHead = ({ id }: Line) => id === 'said' || id === 'disk';

/** One that can wait for the answer to a request: not a failure, nor the one that the service counts as read. */
const canWait = ({ id, tone }: Line) => tone !== 'danger' && id !== 'remote';

/**
 * The lines above a message field, or at the foot of Home (`home`), whose head has the others. `asks`: the field has a
 * request, and a low pane, such as a phone held sideways, shows only what cannot wait until it is answered.
 */
export const PageNotices = memo(function PageNotices({
  home,
  asks,
  className,
}: Readonly<{ home?: boolean; asks?: boolean; className?: string }>) {
  const { lines, undo } = useContext(NoticesContext);
  const { last } = undo;
  const shown = home ? lines.filter((line) => !inHead(line)) : lines;
  if (!shown.length && !last) return null;
  /** So that no empty space is left either. */
  const allWait = !last && shown.every(canWait);
  return (
    <div
      data-notices=""
      className={cn(
        className ?? 'flex flex-col gap-1.5 pb-1.5',
        asks && allWait && '[@container_(height<20rem)]:hidden',
      )}
    >
      {shown.map((line) => (
        <div key={line.id} className={cn(asks && canWait(line) && '[@container_(height<20rem)]:hidden')}>
          <NoticeLine line={line} />
        </div>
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
export const HomeNotices = memo(function HomeNotices() {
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
});

/** At the foot of what has no message field: Home (`home`), a page over the thread, and a view that waits or says why there is none. */
export function FootNotices({ home }: Readonly<{ home?: boolean }>) {
  const none = usePane((pane) => pane.home || (!pane.under && (pane.kind === 'thread' || pane.kind === 'new')));
  if (none && !home) return null;
  return (
    <PageNotices
      home={home}
      className="flex shrink-0 flex-col gap-1.5 px-3 pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:px-6"
    />
  );
}
