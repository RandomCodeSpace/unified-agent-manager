import { DiffCount, Dot as NodaicDot, Tag, Text, Tile, type TileProps, type Tone as NodaicTone } from '@nodaic/ui';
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
  type LucideProps,
} from 'lucide-react';
import { Suspense, useEffect, useState, type ComponentType, type ReactElement, type ReactNode } from 'react';
import { taskName, type Badge, type BadgeColor, type Project, type SessionSummary } from '../../api';
import { cn } from '../../lib/cn';
import { COMPACT_FROM, formatCount, fullNumber } from '../../lib/cost';
import { lazyAgain } from '../../lib/lazyAgain';
import type { ShownState } from '../../lib/tasks';
import { VisualBoundary } from '../VisualBoundary';
import type { BlockTone } from '../ui/blocks';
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

/** The names of Nodaic for UAM's tones. */
export const NODAIC_TONE: Record<Tone, NodaicTone> = {
  accent: 'work',
  attention: 'attention',
  success: 'success',
  error: 'danger',
  warning: 'warning',
  muted: 'neutral',
  faint: 'neutral',
};

/**
 * The top bars (DESIGN.md Thread header, Sidebar): the 44px row keeps its box, and inside it a 36px box flat on its
 * ground, 4px from the row's top and bottom, so the sidebar's and the Thread's top rows line up.
 */
export const BAR_ROW = 'relative z-10 flex h-header shrink-0 items-center px-1.5 sm:px-2';
export const BAR_BOX = 'flex h-9 min-w-0 flex-1 items-center gap-1.5 pr-1 pl-1.5';

const INTERRUPTED_TEXT = 'UAM stopped while this turn was running; it was not resumed or resent.';
/** Why a Thread is interrupted: the service's own sentence when it has one (it names the subagents and commands that stopped), else that its turn was cut. */
export const interruptedText = (s: Pick<SessionSummary, 'state_detail'>) =>
  s.state_detail?.startsWith('UAM stopped ') ? s.state_detail : INTERRUPTED_TEXT;

/**
 * What works, in a list, a count or the frame: a still dot in the colour of work. Only the live line of the open Thread has
 * a mark that moves, so the cost is the same with one Thread at work and with sixty.
 */
export function WorkingMark() {
  return (
    <span aria-hidden="true" data-working="" className="inline-flex size-3 shrink-0 items-center justify-center">
      <NodaicDot tone="work" />
    </span>
  );
}

/**
 * A Thread's state in a word (DESIGN.md State labels), by how much it asks of the owner: `now` waits on them and is the
 * one filled tag, in `attention` like the request's own chip (`plain` on a Thread row, which has no fill); `live` and `bad` colour the glyph and the word; `done` uses success for both; `off` has no colour.
 */
const STATUS_MARKS = {
  'Needs answer': { icon: MessageCircleQuestion, tone: 'attention', rung: 'now' },
  'Needs permission': { icon: ShieldQuestionMark, tone: 'attention', rung: 'now' },
  'Ship stuck': { icon: ShipIcon, tone: 'attention', rung: 'now' },
  Starting: { icon: WorkingMark, tone: 'accent', rung: 'live' },
  Working: { icon: WorkingMark, tone: 'accent', rung: 'live' },
  'Waiting to start': { icon: Hourglass, tone: 'faint', rung: 'off' },
  Finished: { icon: CircleCheck, tone: 'success', rung: 'done' },
  Retrying: { icon: RotateCw, tone: 'warning', rung: 'live' },
  Error: { icon: TriangleAlert, tone: 'error', rung: 'bad' },
  Interrupted: { icon: Pause, tone: 'warning', rung: 'bad' },
  Stopped: { icon: Square, tone: 'faint', rung: 'off' },
  Idle: { icon: Clock, tone: 'faint', rung: 'off' },
  Settled: { icon: CircleCheck, tone: 'faint', rung: 'off' },
  Archived: { icon: Archive, tone: 'faint', rung: 'off' },
} as const;
export type StatusWord = keyof typeof STATUS_MARKS;

/** A glyph may be fainter than words. */
const GLYPH_TONE: Record<Tone, string> = { ...TONE_TEXT, faint: 'text-faint' };

/** A state's glyph alone, in its colour. */
export function StateGlyph({ status }: Readonly<{ status: StatusWord }>) {
  const { icon: Icon, tone } = STATUS_MARKS[status];
  return <Icon aria-hidden="true" className={cn('size-3.5 shrink-0', GLYPH_TONE[tone])} />;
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
  tint,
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
  /** The colour of the word in place of the state's; the glyph keeps its own. */ tint?: NodaicTone;
  className?: string;
}>) {
  const { icon: Icon, tone, rung } = STATUS_MARKS[status];
  const fresh = unread && status === 'Finished';
  const glyph =
    icon ??
    (fresh ? (
      <Eye aria-hidden="true" className="size-3.5 shrink-0 text-badge-teal" />
    ) : (
      <Icon aria-hidden="true" className={cn('size-3.5 shrink-0', GLYPH_TONE[tone])} />
    ));
  const words = (
    <>
      {glyph && <span className="flex shrink-0">{glyph}</span>}
      {short && !bare && <span aria-hidden="true">{short}</span>}
      {bare || short ? <span className="sr-only">{text}</span> : text}
    </>
  );
  if (rung === 'now' && !bare && !plain) {
    // -my-0.5: the tag takes a text line's room.
    return (
      <Tag tone="attention" title={title} data-rung={rung} className={cn('-my-0.5', className)}>
        {words}
      </Tag>
    );
  }
  return (
    <Text
      as="span"
      size="s"
      tone={fresh ? undefined : (tint ?? NODAIC_TONE[tone])}
      strong={fresh || (plain && 'medium')}
      title={title}
      data-rung={rung}
      className={cn('flex shrink-0 items-center gap-1 whitespace-nowrap', className)}
    >
      {words}
    </Text>
  );
}

/** The data colour of Nodaic for each colour of a badge. */
export const BADGE_SERIES = {
  red: 8,
  orange: 2,
  amber: 4,
  lime: 7,
  green: 3,
  teal: 3,
  cyan: 5,
  blue: 1,
  violet: 1,
  pink: 6,
} as const satisfies Record<BadgeColor, TileProps['series']>;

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

type ProjectGlyph = ComponentType<Pick<LucideProps, 'strokeWidth'>>;

/** The first icons of a project's badge. A badge without one gets one of these, from its letter pair: keep them. */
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
/** The other icons that the owner can choose. Their code comes with the first project that has one. */
const LATE = new Map(
  [
    'rocket',
    'puzzle',
    'palette',
    'zap',
    'flame',
    'sprout',
    'turtle',
    'test-tube',
    'orbit',
    'package',
    'bot',
    'library',
    'bar-chart',
    'lock',
    'app-window',
    'save',
    'wrench',
    'smartphone',
    'gamepad',
    'message',
  ].map((name) => [name, lateIcon(name)]),
);

function lateIcon(name: string): ProjectGlyph {
  const Glyph = lazyAgain(() =>
    import('./moreIcons').then(({ MORE_ICONS }) => ({ default: MORE_ICONS.find(([key]) => key === name)![2] })),
  );
  // The tile is there without it.
  return (props) => (
    <VisualBoundary fallback={null}>
      <Suspense fallback={null}>
        <Glyph {...props} />
      </Suspense>
    </VisualBoundary>
  );
}

/** The icon of a badge and its glyph. An emoji of an earlier version has no glyph, and stays until the owner chooses. */
export function projectIcon({ icon = '', text }: Badge): readonly [icon: string, Glyph?: ProjectGlyph] {
  const late = LATE.get(icon);
  if (late) return [icon, late];
  const chosen = PROJECT_ICONS.find(([key]) => key === icon);
  if (!chosen && /\p{Emoji_Presentation}/u.test(icon)) return [icon];
  const [key, , Glyph] = chosen ?? PROJECT_ICONS[(Number.parseInt(text, 36) || 0) % PROJECT_ICONS.length];
  return [key, Glyph];
}

/** The mark of a Project. The adjacent project name supplies the accessible label. */
export function ProjectBadge({
  badge,
  size = 's',
  className,
}: Readonly<{ badge: Badge } & Pick<TileProps, 'size' | 'className'>>) {
  const [failed, setFailed] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const again = () => {
    setFailed(undefined);
    setAttempt((n) => n + 1);
  };
  // A picture that did not load, for example while the service restarts or a phone wakes, is asked for again when the
  // stream is back, and when the page is online or looked at again.
  const lost = useStreamLost();
  const [wasLost, setWasLost] = useState(lost);
  if (wasLost !== lost) {
    setWasLost(lost);
    if (!lost && failed) again();
  }
  useEffect(() => {
    if (!failed) return;
    const seen = () => {
      if (document.visibilityState === 'visible') again();
    };
    window.addEventListener('online', seen);
    document.addEventListener('visibilitychange', seen);
    return () => {
      window.removeEventListener('online', seen);
      document.removeEventListener('visibilitychange', seen);
    };
  }, [failed]);
  const image = badge.pinned ? undefined : badge.image?.url;
  const [icon, Glyph] = projectIcon(badge);
  return (
    <Tile
      size={size}
      src={image}
      attempt={attempt}
      onImageError={() => setFailed(image)}
      {...(Glyph ? { icon: <Glyph strokeWidth={2.25} /> } : { text: icon })}
      series={BADGE_SERIES[badge.color]}
      data-project-icon={image && image !== failed ? 'project' : icon}
      className={className}
    />
  );
}

/** A Project's badge as data, for the row of a list: its picture, and its symbol for when that does not load. */
export function projectTile(badge: Badge): Pick<TileProps, 'src' | 'series'> & { icon?: ReactElement; text?: string } {
  const [icon, Glyph] = projectIcon(badge);
  return {
    src: badge.pinned ? undefined : badge.image?.url,
    ...(Glyph ? { icon: <Glyph strokeWidth={2.25} /> } : { text: icon }),
    series: BADGE_SERIES[badge.color],
  };
}

/** What a Project's badge draws (ProjectBadge): its picture, else its symbol, chosen or not, in its colour. */
function badgeLook(badge: Badge): string {
  if (badge.image && !badge.pinned) return badge.image.url;
  return `${projectIcon(badge)[0]} ${BADGE_SERIES[badge.color]}`;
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
  return <NodaicDot tone={NODAIC_TONE[tone]} className={className} />;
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

/** "+12 −3": a change's line counts; one that changed no line says so. */
export function LineCounts({ additions, deletions }: Readonly<{ additions: number; deletions: number }>) {
  return additions || deletions ? <DiffCount added={additions} removed={deletions} /> : '+0 −0';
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

/** The mark of the host a web link opens: GitHub's; GitLab's for a host Settings → Accounts names, or by its address (GitLab's tree paths have `/-/`); a plain external link otherwise. */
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
