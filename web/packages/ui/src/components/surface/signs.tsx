// The signs of a surface card: a status, a progress and an icon.
import {
  ArrowLeft,
  ArrowRight,
  Bell,
  BellOff,
  Calendar,
  CalendarDays,
  Camera,
  Check,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleQuestionMark,
  CircleUserRound,
  CircleX,
  CreditCard,
  Download,
  Ellipsis,
  EllipsisVertical,
  Eye,
  EyeOff,
  FastForward,
  Folder,
  Heart,
  HeartOff,
  House,
  Image,
  Info,
  Lock,
  LockOpen,
  Mail,
  MapPin,
  Menu,
  Paperclip,
  Pause,
  Pencil,
  Phone,
  PhoneCall,
  Play,
  Plus,
  Printer,
  RefreshCw,
  Rewind,
  Search,
  Send,
  Settings,
  Share2,
  ShoppingCart,
  SkipBack,
  SkipForward,
  Square,
  Star,
  StarHalf,
  StarOff,
  Trash,
  TriangleAlert,
  Upload,
  User,
  Volume,
  Volume1,
  Volume2,
  VolumeX,
  X,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '../../lib/cn';
import { resolve, text } from '../../lib/surface';
import { Chip } from '../ui/chip';
import { Meter } from '../ui/meter';
import type { Part } from './shared';

const TONE = {
  neutral: { chip: 'muted', Icon: CircleDashed },
  running: { chip: 'accent', Icon: null },
  ok: { chip: 'success', Icon: CircleCheck },
  warn: { chip: 'warning', Icon: CircleAlert },
  // A failed job reads as UAM's pipeline marks do (GitLabStrip, Finish); `warning` keeps the triangle.
  fail: { chip: 'error', Icon: CircleX },
} as const;

// The basic catalog's icon names on lucide; where lucide has no exact match the nearest stands in (noted).
const ICONS: Record<string, LucideIcon> = {
  accountCircle: CircleUserRound,
  add: Plus,
  arrowBack: ArrowLeft,
  arrowForward: ArrowRight,
  attachFile: Paperclip,
  calendarToday: Calendar,
  call: PhoneCall,
  camera: Camera,
  check: Check,
  close: X,
  delete: Trash,
  download: Download,
  edit: Pencil,
  event: CalendarDays,
  error: CircleAlert,
  fastForward: FastForward,
  favorite: Heart,
  favoriteOff: HeartOff,
  folder: Folder,
  help: CircleQuestionMark,
  home: House,
  info: Info,
  locationOn: MapPin,
  lock: Lock,
  lockOpen: LockOpen,
  mail: Mail,
  menu: Menu,
  moreVert: EllipsisVertical,
  moreHoriz: Ellipsis,
  notificationsOff: BellOff,
  notifications: Bell,
  pause: Pause,
  payment: CreditCard,
  person: User,
  phone: Phone,
  photo: Image,
  play: Play,
  print: Printer,
  refresh: RefreshCw,
  rewind: Rewind,
  search: Search,
  send: Send,
  settings: Settings,
  share: Share2,
  shoppingCart: ShoppingCart,
  skipNext: SkipForward,
  skipPrevious: SkipBack,
  star: Star,
  starHalf: StarHalf,
  starOff: StarOff,
  stop: Square, // nearest: lucide has no plain stop glyph
  upload: Upload,
  visibility: Eye,
  visibilityOff: EyeOff,
  volumeDown: Volume1,
  volumeMute: Volume, // nearest: the speaker without waves
  volumeOff: VolumeX,
  volumeUp: Volume2,
  warning: TriangleAlert,
};
const SVG_PATH = /^[MmLlHhVvCcSsQqTtAaZz0-9.,\s-]{1,2048}$/;

/** A status as a chip: its tone's glyph, or a dot while it runs, and its words. */
export function SurfaceStatus({ ctx, c, base, weight }: Part) {
  const { model } = ctx;
  const tone = TONE[String(resolve(c.tone, model, base)) as keyof typeof TONE] ?? TONE.neutral;
  const Icon = tone.Icon;
  return (
    <Chip style={weight} tone={tone.chip} className="px-0">
      {Icon ? (
        <Icon aria-hidden="true" className="size-3.5" />
      ) : (
        <span aria-hidden="true" className="mx-1 size-1.5 rounded-full bg-accent" />
      )}
      {text(c.label, model, base)}
    </Chip>
  );
}

/** A share as a bar with its label or percentage. */
export function SurfaceProgress({ ctx, c, base, weight }: Part) {
  const { model } = ctx;
  const raw = resolve(c.value, model, base);
  // No value is not zero: a skipped or not yet reported job shows an empty track and a dash, never 0%.
  const value = typeof raw === 'number' || (typeof raw === 'string' && raw.trim()) ? Number(raw) : NaN;
  const known = Number.isFinite(value);
  const top = Number(resolve(c.max, model, base));
  const max = top > 0 ? top : 100;
  const own = text(c.label, model, base).trim();
  // The component's own name is no label: the bar shows its share instead of repeating "Progress" on every row.
  const label = own.toLowerCase() === 'progress' ? '' : own;
  const share = known ? Math.min(1, Math.max(0, value / max)) : 0;
  const shown = label || (known ? `${Math.round(share * 100)}%` : '—');
  return (
    <div
      style={weight}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={known ? share * max : undefined}
      aria-valuetext={known ? shown : label ? `${label}, no value` : 'No value'}
      aria-label={label || 'Progress'}
      className="flex min-w-24 flex-1 items-center gap-2.5"
    >
      <Meter share={share} fill={share >= 1 ? 'bg-success' : 'bg-accent'} className="flex-1" />
      <span
        className={cn('shrink-0 text-right text-caption text-muted tabular-nums', label ? 'max-w-32 truncate' : 'w-9')}
      >
        {shown}
      </span>
    </div>
  );
}

/** An icon by its catalog name, or the agent's own path. */
export function SurfaceIcon({ ctx, c, base, weight }: Part) {
  const { model } = ctx;
  const name = c.name && typeof c.name === 'object' && !('@path' in c.name) ? c.name : resolve(c.name, model, base);
  const svgPath = name && typeof name === 'object' ? (name as { svgPath?: unknown }).svgPath : undefined;
  if (typeof svgPath === 'string' && SVG_PATH.test(svgPath)) {
    return (
      <svg
        style={weight}
        aria-hidden="true"
        viewBox="0 0 24 24"
        fill="currentColor"
        className="size-4 shrink-0 text-muted"
      >
        <path d={svgPath} />
      </svg>
    );
  }
  const Icon = typeof name === 'string' && Object.hasOwn(ICONS, name) ? ICONS[name] : undefined;
  return Icon ? <Icon style={weight} aria-hidden="true" className="size-4 shrink-0 text-muted" /> : null;
}
