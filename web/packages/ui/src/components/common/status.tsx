import {
  Archive,
  BookOpen,
  ChartNoAxesCombined,
  CodeXml,
  Database,
  GitBranch,
  Globe,
  Server,
  ShieldCheck,
  Terminal,
  Workflow,
  ChevronRight,
  CircleCheck,
  Clock,
  CornerDownLeft,
  ExternalLink,
  Eye,
  Hourglass,
  MessageCircleQuestion,
  Pause,
  RotateCw,
  ShieldQuestionMark,
  Ship as ShipIcon,
  Square,
  TriangleAlert,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { taskName, type Badge, type BadgeColor, type Project, type SessionSummary } from '../../api';
import { cn } from '../../lib/cn';
import { COMPACT_FROM, formatCount, fullNumber } from '../../lib/cost';
import type { ShownState } from '../../lib/tasks';
import type { BlockTone } from '../ui/blocks';
import { chipVariants } from '../ui/chip';
import { Spinner } from '../ui/spinner';
import { useSettings, useStreamLost } from './primitives';
import { uamText } from '../ui/uam';

export const STATE_LABELS: Record<ShownState, string> = {
  idle: 'Idle',
  starting: 'Starting',
  working: 'Working',
  awaiting_permission: 'Needs permission',
  awaiting_answer: 'Needs answer',
  completed: 'Finished',
  cancelled: 'Stopped',
  failed: 'Error',
  retrying: 'Retrying',
  interrupted: 'Interrupted',
  closed: 'Idle',
};

export type Tone = 'accent' | 'attention' | 'success' | 'error' | 'warning' | 'muted' | 'faint';

export const TONE_TEXT: Record<Tone, string> = {
  accent: 'text-activity',
  attention: 'text-attention',
  success: 'text-success',
  error: 'text-error',
  warning: 'text-warning',
  muted: 'text-muted',
  // Faint text is muted text: the faint colour is for glyphs only (it is under AA for words).
  faint: 'text-muted',
};

const TONE_BG: Record<Tone, string> = {
  accent: 'bg-activity',
  attention: 'bg-attention',
  success: 'bg-positive',
  error: 'bg-error',
  warning: 'bg-warning',
  muted: 'bg-muted',
  faint: 'bg-faint',
};

/**
 * The top bars (DESIGN.md Thread header, Sidebar): the 44px row keeps its box, and inside it a 36px box flat on its
 * ground, 4px from the row's top and bottom, so the sidebar's and the Thread's top rows line up.
 */
export const BAR_ROW = 'relative z-10 flex h-header shrink-0 items-center px-1.5 sm:px-2';
export const BAR_BOX = 'flex h-9 min-w-0 flex-1 items-center gap-1.5 pr-1 pl-1.5';
/** The same bar as the header of a view that scrolls beneath it (Settings, Routines, a loading pane): `.pane-header` adds the canvas and the scroll fade. */
export const VIEW_BAR = `pane-header ${BAR_ROW}`;

const INTERRUPTED_TEXT = 'UAM stopped while this turn was running; it was not resumed or resent.';
/** Why a Thread is interrupted: the service's own sentence when it has one (it names the subagents and commands that stopped), else that its turn was cut. */
export const interruptedText = (s: Pick<SessionSummary, 'state_detail'>) =>
  s.state_detail?.startsWith('UAM stopped ') ? s.state_detail : INTERRUPTED_TEXT;

/**
 * A native disclosure's summary with the app's chevron: the browser's own marker is hidden everywhere (index.css).
 * The chevron turns with its own `<details>`, so one disclosure inside another keeps its own. Tactile: a tonal fill on
 * hover and press (no transition), keeping >= 24px fine / 44px coarse target height without horizontal negative margin overflow.
 */
export function Summary({ className, children }: Readonly<{ className?: string; children: ReactNode }>) {
  return (
    <summary
      className={cn(
        'flex min-h-6 cursor-pointer list-none items-center gap-1.5 rounded-sm px-1 py-0.5 hover:bg-fill-hover active:bg-fill-strong pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden',
        className,
      )}
    >
      <ChevronRight
        aria-hidden="true"
        className="size-4 shrink-0 text-muted transition-transform duration-120 ease-app [[open]>summary>&]:rotate-z-90"
      />
      {children}
    </summary>
  );
}

/**
 * The same quiet ring used by requests and buttons, at 14px for task activity.
 * Its one transform animation stops under the app's reduced-motion setting.
 */
export function WorkingMark({ className }: Readonly<{ className?: string }>) {
  return <Spinner className={cn('size-3.5 border-2 border-current/22 border-t-current text-activity', className)} />;
}

/** Model work on the strip's live line: a 7px activity dot that breathes (opacity and scale only); still under reduced motion. */
export function BreathingDot() {
  return (
    <span
      aria-hidden="true"
      data-breathing-dot=""
      className="inline-block size-[7px] shrink-0 animate-breathe rounded-full bg-activity motion-reduce:animate-none"
    />
  );
}

/**
 * A Thread's state in a word (DESIGN.md State labels), by how much it asks of the owner: `now` waits on them and is the
 * one filled tag, in `attention` like the request's own chip (`plain` on a Thread row, which has no fill); `live` and `bad` colour the glyph and the word; `done` uses success for both; `off` has no colour.
 */
const STATUS_MARKS = {
  'Needs answer': { icon: MessageCircleQuestion, tone: 'text-attention', rung: 'now' },
  'Needs permission': { icon: ShieldQuestionMark, tone: 'text-attention', rung: 'now' },
  'Ship stuck': { icon: ShipIcon, tone: 'text-attention', rung: 'now' },
  Starting: { icon: WorkingMark, tone: 'text-activity', rung: 'live' },
  Working: { icon: WorkingMark, tone: 'text-activity', rung: 'live' },
  'Waiting to start': { icon: Hourglass, tone: 'text-faint', rung: 'off' },
  Finished: { icon: CircleCheck, tone: 'text-success', rung: 'done' },
  Retrying: { icon: RotateCw, tone: 'text-warning', rung: 'live' },
  Error: { icon: TriangleAlert, tone: 'text-error', rung: 'bad' },
  Interrupted: { icon: Pause, tone: 'text-warning', rung: 'bad' },
  Stopped: { icon: Square, tone: 'text-faint', rung: 'off' },
  Idle: { icon: Clock, tone: 'text-faint', rung: 'off' },
  Settled: { icon: CircleCheck, tone: 'text-faint', rung: 'off' },
  Archived: { icon: Archive, tone: 'text-faint', rung: 'off' },
} as const;
export type StatusWord = keyof typeof STATUS_MARKS;

/** A state's glyph alone, in its colour. */
export function StateGlyph({ status }: Readonly<{ status: StatusWord }>) {
  const { icon: Icon, tone } = STATUS_MARKS[status];
  return <Icon aria-hidden="true" className={cn('size-3.5 shrink-0', tone)} />;
}

/** The state label of a Thread row and of the Thread header. An unread Finished keeps the word and takes its own glyph and `ink`. */
export function StateLabel({
  status,
  unread = false,
  bare = false,
  text = status,
  plain = false,
  short,
  icon,
  title,
  className,
}: Readonly<{
  status: StatusWord;
  unread?: boolean;
  /** The glyph alone, the word for screen readers (the phone's Thread header). */ bare?: boolean;
  /** Coloured text without the tag's fill (the Thread row). */ plain?: boolean;
  /** A shorter word to show; `text` is what a screen reader says. */ short?: string;
  /** The word in place of the state's ("Stopped: credit limit"). */ text?: string;
  /** The glyph in place of the state's; false for none. */ icon?: ReactNode;
  title?: string;
  className?: string;
}>) {
  const { icon: Icon, tone, rung } = STATUS_MARKS[status];
  const fresh = unread && status === 'Finished';
  const glyph =
    icon ??
    (fresh ? (
      <Eye aria-hidden="true" className="size-3.5 shrink-0 text-badge-teal" />
    ) : (
      <Icon aria-hidden="true" className={cn('size-3.5 shrink-0', tone)} />
    ));
  // The glyph springs in when the state changes in place, never when the label first appears: lists and Thread switches stay immediate.
  const shown = `${status}:${fresh}`;
  const [prev, setPrev] = useState(shown);
  const [swapped, setSwapped] = useState(false);
  if (shown !== prev) {
    setPrev(shown);
    setSwapped(true);
  }
  return (
    <span
      title={title}
      data-rung={rung}
      className={cn(
        'flex shrink-0 items-center gap-1 text-caption font-normal whitespace-nowrap transition-colors duration-120 ease-app',
        // The one filled tag is the attention Chip's own classes. -my-0.5: the 20px tag takes a text line's room.
        rung === 'now' &&
          !bare &&
          !plain && [chipVariants({ tone: 'attention' }), '-my-0.5 gap-1 rounded-full font-medium'],
        (plain || rung !== 'now') && rung !== 'off' && tone,
        rung === 'off' && 'text-muted',
        fresh && 'font-medium',
        className,
      )}
    >
      {glyph && (
        <span key={shown} className={cn('flex shrink-0', swapped && 'animate-glyph-in')}>
          {glyph}
        </span>
      )}
      {short && !bare && <span aria-hidden="true">{short}</span>}
      {bare || short ? <span className="sr-only">{text}</span> : text}
    </span>
  );
}

// Full class names so Tailwind emits every tone (DESIGN.md Badges).
const BADGE_BG: Record<BadgeColor, string> = {
  red: 'bg-badge-red/12',
  orange: 'bg-badge-orange/12',
  amber: 'bg-badge-amber/12',
  lime: 'bg-badge-lime/12',
  green: 'bg-badge-green/12',
  teal: 'bg-badge-teal/12',
  cyan: 'bg-badge-cyan/12',
  blue: 'bg-badge-blue/12',
  violet: 'bg-badge-blue/12',
  pink: 'bg-badge-pink/12',
};

/** A badge tone as text: a Project's name on its Thread row, a subagent's name in its identity tone. */
export const BADGE_TEXT: Record<BadgeColor, string> = {
  red: 'text-badge-red',
  orange: 'text-badge-orange',
  amber: 'text-badge-amber',
  lime: 'text-badge-lime',
  green: 'text-badge-green',
  teal: 'text-badge-teal',
  cyan: 'text-badge-cyan',
  blue: 'text-badge-blue',
  violet: 'text-badge-blue',
  pink: 'text-badge-pink',
};

// Keep the order stable. Existing badges use their permanent letter pair as a seed.
export const PROJECT_ICONS = [
  ['workflow', 'Workflow', Workflow],
  ['database', 'Database', Database],
  ['book', 'Book', BookOpen],
  ['git-branch', 'Git branch', GitBranch],
  ['terminal', 'Terminal', Terminal],
  ['server', 'Server', Server],
  ['chart', 'Chart', ChartNoAxesCombined],
  ['shield', 'Shield', ShieldCheck],
  ['globe', 'Globe', Globe],
  ['code', 'Code', CodeXml],
] as const;
export const PROJECT_EMOJI = [
  ['🚀', 'Rocket'],
  ['🧩', 'Puzzle'],
  ['🎨', 'Palette'],
  ['⚡', 'Lightning'],
  ['🔥', 'Fire'],
  ['🌱', 'Seedling'],
  ['🐙', 'Octopus'],
  ['🧪', 'Test tube'],
  ['🪐', 'Planet'],
  ['📦', 'Package'],
  ['🤖', 'Robot'],
  ['📚', 'Books'],
  ['📊', 'Bar chart'],
  ['🔒', 'Lock'],
  ['🌐', 'Web'],
  ['💾', 'Disk'],
  ['🔧', 'Wrench'],
  ['📱', 'Phone'],
  ['🎮', 'Game controller'],
  ['💬', 'Speech bubble'],
] as const;

export function projectIcon(badge: Badge) {
  return (
    PROJECT_ICONS.find(([key]) => key === badge.icon) ??
    PROJECT_EMOJI.find(([key]) => key === badge.icon) ??
    PROJECT_ICONS[(Number.parseInt(badge.text, 36) || 0) % PROJECT_ICONS.length]
  );
}

/** The adjacent project name supplies the accessible label. */
export function ProjectBadge({ badge, className }: Readonly<{ badge: Badge; className?: string }>) {
  const [failed, setFailed] = useState<string>();
  // A picture that did not load, for example while the service restarts or a phone wakes, is asked for again when the
  // stream is back, and when the page is online or looked at again.
  const lost = useStreamLost();
  const [wasLost, setWasLost] = useState(lost);
  if (wasLost !== lost) {
    setWasLost(lost);
    if (!lost) setFailed(undefined);
  }
  useEffect(() => {
    if (!failed) return;
    const again = () => {
      if (document.visibilityState === 'visible') setFailed(undefined);
    };
    window.addEventListener('online', again);
    document.addEventListener('visibilitychange', again);
    return () => {
      window.removeEventListener('online', again);
      document.removeEventListener('visibilitychange', again);
    };
  }, [failed]);
  const image = !badge.pinned && badge.image?.url !== failed ? badge.image : undefined;
  const [icon, , Glyph] = projectIcon(badge);
  return (
    <span
      aria-hidden="true"
      data-project-icon={image ? 'project' : icon}
      className={cn(
        'inline-flex size-4.5 shrink-0 items-center justify-center rounded-xs text-title leading-none',
        !image && BADGE_BG[badge.color],
        !image && BADGE_TEXT[badge.color],
        className,
      )}
    >
      {image ? (
        <img
          src={image.url}
          alt=""
          className="size-full rounded-[inherit] object-contain"
          onError={() => setFailed(image.url)}
        />
      ) : Glyph ? (
        <Glyph className="size-[0.95em]!" strokeWidth={2.25} />
      ) : (
        icon
      )}
    </span>
  );
}

/** What a Project's badge draws (ProjectBadge): its picture, else its symbol, chosen or not, in its colour. */
function badgeLook(badge: Badge): string {
  if (badge.image && !badge.pinned) return badge.image.url;
  return `${projectIcon(badge)[0]} ${BADGE_TEXT[badge.color]}`;
}

/** The Projects a badge alone does not name: those whose badge looks the same as another's in `projects`. */
export function unclearBadges(projects: Iterable<Project>): ReadonlySet<string> {
  const byLook = new Map<string, Set<string>>();
  for (const { id, badge } of projects) {
    const look = badgeLook(badge);
    byLook.set(look, (byLook.get(look) ?? new Set<string>()).add(id));
  }
  return new Set([...byLook.values()].flatMap((ids) => (ids.size > 1 ? [...ids] : [])));
}

export const DOT_TONE: Record<BlockTone, Tone> = {
  success: 'success',
  accent: 'accent',
  warning: 'warning',
  error: 'error',
  attention: 'attention',
  none: 'muted',
};

/** A tiny dot in a tone; used for connection status and unread marks. */
export function Dot({ tone, className }: Readonly<{ tone: Tone; className?: string }>) {
  return (
    <span
      aria-hidden="true"
      data-tone={tone}
      className={cn(
        'inline-block size-2 shrink-0 rounded-full',
        TONE_BG[tone],
        'forced-colors:bg-[CanvasText]',
        className,
      )}
    />
  );
}

export function SubagentIdleIcon({ className }: Readonly<{ className?: string }>) {
  return <CornerDownLeft aria-hidden="true" className={cn('size-3.5', className)} />;
}

/** Display name: name, else title, else a placeholder that says whether the server is making a title. */
export function TaskTitle({ session, className }: Readonly<{ session: SessionSummary; className?: string }>) {
  const name = taskName(session);
  if (name) return <span className={className}>{uamText(name)}</span>;
  return (
    <span className={cn('text-muted', className)}>{session.title_pending ? 'Waiting for a title…' : 'New thread'}</span>
  );
}

/** Visually hidden separator so adjacent labels do not run together in accessible names. */
export function Sep() {
  return <span className="sr-only">, </span>;
}

/**
 * Parts two words of a control's name that a margin parts on screen: a plain space would move the second one. Between
 * flex items a plain space draws nothing.
 */
export const WordGap = () => <span className="sr-only"> </span>;

/** A token, credit or other count in the one format (`formatCount`, or `format`); once compacted, its exact value is the title. */
export function Num({ value, format = formatCount }: Readonly<{ value: number; format?: (n: number) => string }>) {
  const text = format(value);
  return Math.abs(value) >= COMPACT_FROM ? <span title={fullNumber(value)}>{text}</span> : <>{text}</>;
}

/** "+12 −3": a change's line counts, coloured, in the one format (lineCountsText). */
export function LineCounts({ additions, deletions }: Readonly<{ additions: number; deletions: number }>) {
  // A side with nothing is left out, unless both have nothing.
  const none = !additions && !deletions;
  return (
    <>
      {(additions > 0 || none) && (
        <span className="text-diff-add-text">
          +<Num value={additions} />
        </span>
      )}
      {(additions > 0 && deletions > 0) || none ? ' ' : null}
      {(deletions > 0 || none) && (
        <span className="text-diff-del-text">
          −<Num value={deletions} />
        </span>
      )}
    </>
  );
}

/** GitLab's mark (Tabler `brand-gitlab`, MIT), drawn on Lucide's grid and stroke. */
export function GitLabMark({ className }: Readonly<{ className?: string }>) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn('inline size-3.5 shrink-0 align-[-2px]', className)}
    >
      <path d="M21 14l-9 7l-9 -7l3 -11l3 7h6l3 -7l3 11" />
    </svg>
  );
}

/** GitHub's mark (Tabler `brand-github`, MIT), drawn like GitLabMark. */
export function GitHubMark({ className }: Readonly<{ className?: string }>) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn('inline size-3.5 shrink-0 align-[-2px]', className)}
    >
      <path d="M9 19c-4.3 1.4 -4.3 -2.5 -6 -3m12 5v-3.5c0 -1 .1 -1.4 -.5 -2c2.8 -.3 5.5 -1.4 5.5 -6a4.6 4.6 0 0 0 -1.3 -3.2a4.2 4.2 0 0 0 -.1 -3.2s-1.1 -.3 -3.5 1.3a12.3 12.3 0 0 0 -6.2 0c-2.4 -1.6 -3.5 -1.3 -3.5 -1.3a4.2 4.2 0 0 0 -.1 3.2a4.6 4.6 0 0 0 -1.3 3.2c0 4.6 2.7 5.7 5.5 6c-.6 .6 -.6 1.2 -.5 2v3.5" />
    </svg>
  );
}

/** The mark of the host a web link opens: GitHub's; GitLab's for a host Settings → GitLab names, or by its address (GitLab's tree paths have `/-/`); a plain external link otherwise. */
export function HostMark({ href, branchLink }: Readonly<{ href: string; branchLink?: string }>) {
  const hosts = useSettings().gitlab_hosts;
  if (href.startsWith('https://github.com/')) return <GitHubMark />;
  // A project's web URL omits the GitLab tree suffix, even on a self-hosted instance.
  if (branchLink === `${href}/-/tree/{branch}`) return <GitLabMark />;
  const host = /^https:\/\/([^/?#]+)/i.exec(href)?.[1].toLowerCase() ?? '';
  const named = hosts?.some((h) => [host, host.replace(/:\d+$/, '')].includes(h.host.toLowerCase()));
  if (named || /^https:\/\/[^/]*gitlab/i.test(href) || href.includes('/-/')) return <GitLabMark />;
  return <ExternalLink />;
}
