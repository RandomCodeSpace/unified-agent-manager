import { Sparkles } from 'lucide-react';
import {
  createContext,
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { type AccountUsage, type Meta, type Settings } from '../../api';
import { cn } from '../../lib/cn';
import type { Action, Connection } from '../../state';
import { DEFAULT_SETTINGS } from '../../state/connection';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Spinner } from '../ui/spinner';
import { Tip } from '../ui/tooltip';

/** Values shared by most of the tree, each seldom new; avoids threading meta/dispatch through every layer. */
export interface AppContextValue {
  /** The catalogs; null until GET /api/meta answers. `metaError` says why it did not, once it failed. */
  meta: Meta | null;
  metaError: string | null;
  /** Whether the first snapshot has arrived: before that, nothing the service holds is known (skeletons, never empty states). */
  loaded: boolean;
  dispatch: (a: Action) => void;
  narrow: boolean;
  /** The service's settings (the send default the composer follows). */
  settings: Settings;
  /** Opens the shared account Usage popover, revealing the sidebar on phones. */
  openUsage?: () => void;
  /** Opens Settings on a provider's account section (sign-in); `providers` opens Custom providers. */
  openAccount?: (provider: string) => void;
  /** Opens Settings on Models (which models the menus show). */
  openModels?: () => void;
  /** Reads GET /api/meta again: the catalogs and each provider's cheapest_model. */
  refreshMeta: () => void;
}

const AppContext = createContext<AppContextValue>({
  meta: null,
  metaError: null,
  loaded: false,
  dispatch: () => {},
  narrow: false,
  settings: DEFAULT_SETTINGS,
  refreshMeta: () => {},
});

const SettingsContext = createContext<Settings>(DEFAULT_SETTINGS);
const UsageContext = createContext<AccountUsage | null>(null);
const StreamLostContext = createContext(false);
const CodeLostContext = createContext<() => void>(() => {});

/** Apart, so that new usage draws only what shows it, and a new catalog nothing that reads the settings alone. */
export function AppProvider({
  value,
  usage = null,
  connection = 'connecting',
  onCodeLost = () => {},
  children,
}: Readonly<{
  value: AppContextValue;
  usage?: AccountUsage | null;
  connection?: Connection;
  onCodeLost?: () => void;
  children: ReactNode;
}>) {
  return (
    <AppContext value={value}>
      <SettingsContext value={value.settings}>
        <UsageContext value={usage}>
          <StreamLostContext value={connection === 'reconnecting' || connection === 'offline'}>
            <CodeLostContext value={onCodeLost}>{children}</CodeLostContext>
          </StreamLostContext>
        </UsageContext>
      </SettingsContext>
    </AppContext>
  );
}

/** The catalogs, the app's actions and the settings. What reads the settings alone takes `useSettings`. */
export const useApp = () => useContext(AppContext);
export const useSettings = () => useContext(SettingsContext);
/** The accounts' usage: read again and again while the page is open. */
export const useUsage = () => useContext(UsageContext);
/** Whether the live stream is lost: what did not load without it can be asked for again once it is back. */
export const useStreamLost = () => useContext(StreamLostContext);
/** What to call when code that a press waits for did not come: the page says so, or gives way to a new version's. */
export const useCodeLost = () => useContext(CodeLostContext);

/** True while the media query matches; follows changes. */
export function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const on = () => setMatches(m.matches);
    on();
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, [query]);
  return matches;
}

export function relTime(iso: string, now = Date.now()): string {
  const ms = now - new Date(iso).getTime();
  const m = Math.round(ms / 60000);
  if (m < 1) return 'now';
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}

/**
 * One formatter per format, made on first use: the Date methods build one per call, about an eighth of the CPU time
 * of history scrolling on a phone. They keep the locale and time zone the page loaded with.
 */
const formats = new Map<string, Intl.DateTimeFormat>();
function formatted(at: Date | string, name: string, options: Intl.DateTimeFormatOptions): string {
  const date = new Date(at);
  // As the Date methods: an unreadable time reads "Invalid Date" (a formatter would throw).
  if (Number.isNaN(date.getTime())) return 'Invalid Date';
  let format = formats.get(name);
  if (!format) formats.set(name, (format = new Intl.DateTimeFormat(undefined, options)));
  return format.format(date);
}

/** A clock time in the browser's locale ("2:05 PM" or "14:05"); `seconds` adds them for step timelines. */
export function clockTime(at: Date | string, seconds = false): string {
  return formatted(at, seconds ? 'clock-seconds' : 'clock', {
    hour: 'numeric',
    minute: '2-digit',
    ...(seconds && { second: '2-digit' }),
  });
}

/** A full date and time in the browser's locale ("Oct 5, 2026, 2:05 PM"): tooltips and records. */
export function dateTime(at: Date | string): string {
  return formatted(at, 'date-time', { dateStyle: 'medium', timeStyle: 'short' });
}

/** A past time in words: "just now", else "5m ago". */
export function timeAgo(iso: string, now = Date.now()): string {
  const t = relTime(iso, now);
  return t === 'now' ? 'just now' : `${t} ago`;
}

/**
 * Whether a scroll container has been scrolled away from its top, for the pane header's fade
 * (`data-scrolled`). Watches a sentinel placed first inside the container through an
 * IntersectionObserver, so nothing runs per scroll event; the returned ref goes on the sentinel.
 * The fade is a transition: reaching the top must not restart a history page's render under way.
 */
export function useScrolled(): [boolean, (el: HTMLElement | null) => void] {
  const [scrolled, setScrolled] = useState(false);
  const ref = useCallback((el: HTMLElement | null) => {
    if (!el?.parentElement) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        // A pane skipped under Settings (content-visibility: hidden) reads as scrolled away; keep its last state, or the fade flashes on the way back.
        if (el.checkVisibility?.() === false) return;
        startTransition(() => setScrolled(!entry.isIntersecting));
      },
      { root: el.parentElement },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [scrolled, ref];
}

/** True while `el` is off screen (scrolled away, or the dock under a phone's keyboard), so its animation pauses. */
export function useOffScreen(el: HTMLElement | null): boolean {
  const [off, setOff] = useState(false);
  useEffect(() => {
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const watch = new IntersectionObserver(([entry]) => setOff(!entry.isIntersecting));
    watch.observe(el);
    return () => watch.disconnect();
  }, [el]);
  return off;
}

/** The sentinel `useScrolled` watches: the first child of the scroll container (its last tells of more below), taking no room. */
export function ScrollSentinel({ sentinelRef }: Readonly<{ sentinelRef: (el: HTMLElement | null) => void }>) {
  return <div ref={sentinelRef} aria-hidden="true" className="-mb-px h-px" />;
}

/**
 * A skeleton (DESIGN.md Placeholder and loading states): `rows` bars of `sunken` in the shape
 * of what is coming, with the delayed quiet ring and label while a list or transcript first
 * loads. Decorative companion skeletons stay still; the caller marks the region `aria-busy`.
 */
const SKELETON_WIDTHS = ['w-3/4', 'w-full', 'w-1/2'];

export function Skeleton({
  label,
  rows = 3,
  className,
  rowClassName,
  children,
  ...props
}: Readonly<{
  label: string;
  rows?: number;
  className?: string;
  rowClassName?: string;
  children?: ReactNode;
  'aria-hidden'?: boolean | 'true';
}>) {
  const hidden = !!props['aria-hidden'];
  return (
    <div aria-hidden={hidden || undefined} className={cn('flex flex-col gap-3', className)}>
      {!hidden && <Loading label={label} />}
      {Array.from({ length: rows }, (_, i) => (
        <div
          key={i}
          aria-hidden="true"
          className={cn('h-4 rounded-sm bg-fill', SKELETON_WIDTHS[i % 3], rowClassName)}
        />
      ))}
      {children}
    </div>
  );
}

/** The conversation's skeleton: a user bubble at the right, then assistant lines, in the transcript's gutters. */
export function TranscriptSkeleton({ label = 'Loading the conversation…' }: Readonly<{ label?: string }>) {
  return (
    <div className="flex flex-col gap-6 px-3 pt-6 sm:px-4 md:px-6">
      <Skeleton label={label} rows={0} className="items-end">
        <div aria-hidden="true" className="h-11 w-[min(60%,480px)] rounded-lg bg-fill" />
      </Skeleton>
      <Skeleton label="" rows={4} aria-hidden="true" />
    </div>
  );
}

/** True once `active` has held for `ms`; false again as soon as it ends. Keeps brief waits (a Task switch, a reconnect) from flashing. */
export function useLate(active: boolean, ms: number): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const id = window.setTimeout(() => setLate(active), active ? ms : 0);
    return () => window.clearTimeout(id);
  }, [active, ms]);
  return active && late;
}

/** The time now, again each second while `on`. */
export function useSecond(on = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [on]);
  return now;
}

/** Re-renders once a minute so relative times stay honest. */
export function useMinuteTick(): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setTick((t) => t + 1), 60_000);
    return () => window.clearInterval(id);
  }, []);
  return tick;
}

/** How long after it took the focus from the field a tap may take to click, in ms. */
const TAP_MS = 300;

/**
 * In-place rename (T3 Code): an input that takes the row's place, selects its text,
 * saves on Enter or blur and cancels on Esc. IME composition is left alone. An empty
 * value is allowed: it clears the name so the provider's title shows again. `onSuggest`
 * puts "Suggest a title" at its end, which ends the edit without saving what is typed.
 */
export function InlineName({
  initial,
  onSave,
  onCancel,
  onSuggest,
  suggesting = false,
  className,
  label = 'Name',
}: Readonly<{
  initial: string;
  onSave: (value: string) => void;
  onCancel: () => void;
  /** Has a model write the name; absent where none can. */
  onSuggest?: () => void;
  /** One is being written: another waits for it. */
  suggesting?: boolean;
  className?: string;
  label?: string;
}>) {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const pressed = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    if (save) onSave(value.trim());
    else onCancel();
  };
  const onBlur = (e: FocusEvent<HTMLElement>) => {
    if (e.currentTarget.contains(e.relatedTarget)) return;
    if (!pressed.current) return finish(true);
    // On iOS a tap on the button takes the focus from the field, to nowhere, and then clicks: the click goes first.
    pressed.current = false;
    window.setTimeout(() => finish(true), TAP_MS);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Enter' && e.target === ref.current) {
      e.preventDefault();
      finish(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      finish(false);
    }
  };
  return (
    // The field and its button are one: the name is saved when the focus leaves both.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- It only hears what its field and button do.
    <span
      className={cn('relative flex min-w-0 flex-1 items-center', className)}
      onKeyDown={onKeyDown}
      onBlur={onBlur}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <Input
        ref={ref}
        size="sm"
        aria-label={label}
        className={cn('h-full', onSuggest && 'pr-8')}
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      {onSuggest && (
        <Tip label={suggesting ? 'A title is being written' : 'Suggest a title'}>
          <Button
            size="icon-sm"
            aria-label="Suggest a title"
            // Not `disabled`: a press on a disabled button takes the focus out of the field, which saves it.
            aria-disabled={suggesting || undefined}
            className="absolute right-0.5"
            tone="neutral"
            // The press leaves the focus in the field, so nothing is saved before the click.
            onPointerDown={() => {
              pressed.current = true;
            }}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              pressed.current = false;
              if (suggesting || done.current) return;
              finish(false);
              onSuggest();
            }}
          >
            <Sparkles />
          </Button>
        </Tip>
      )}
    </span>
  );
}

/**
 * The quiet loading indicator: nothing for `delay` ms (a wait that short shows nothing new),
 * then a spinner and a word. Replaces skeleton placeholders; what was on screen stays.
 */
export function Loading({
  label = 'Loading…',
  delay = 300,
  className,
}: Readonly<{ label?: string; delay?: number; className?: string }>) {
  const late = useLate(true, delay);
  return (
    <output aria-busy="true" className={cn('flex min-h-8 items-center gap-2 text-caption text-muted', className)}>
      {late && (
        <span className="flex items-center gap-2 animate-fade-in">
          <Spinner className="border-2 border-current/22 border-t-current text-muted" />
          {label}
        </span>
      )}
      {!late && <span className="sr-only">{label}</span>}
    </output>
  );
}

/** A `caption` line for feedback: `error` and `warn` are the only coloured ones. */
export function Note({
  tone = 'muted',
  className,
  children,
  role,
  id,
  quiet,
}: Readonly<{
  tone?: 'muted' | 'error' | 'warn' | 'info';
  className?: string;
  children: ReactNode;
  role?: 'alert' | 'status';
  id?: string;
  /** For the eye alone: the same words are read elsewhere. */
  quiet?: boolean;
}>) {
  return (
    <p
      id={id}
      aria-hidden={quiet || undefined}
      role={role}
      className={cn(
        'text-caption animate-fade-in',
        tone === 'error' && 'text-error',
        tone === 'warn' && 'text-warning',
        tone === 'info' && 'text-info',
        tone === 'muted' && 'text-muted',
        className,
      )}
    >
      {children}
    </p>
  );
}
