import { Brain, Gauge, SquareTerminal } from 'lucide-react';
import { lazy, Suspense, useContext, useEffect, useId, useState } from 'react';
import type { ModelCalls, Quota } from '../api';
import { cn } from '../lib/cn';
import { accountQuota, quotaFace, quotaLabel, quotaPace } from '../lib/cost';
import { Skeleton, useApp } from './common';
import { ModelCallsContext, modelCallsLines } from './ModelPhase';
import { Button, iconBadgeClass } from './ui/button';
import { PHONE } from './ui/dialog';
import { AnchoredReader } from './ui/reader';
import { Tip } from './ui/tooltip';

// The popover's content (Usage.tsx) loads apart from the app: with its first opening, or once the page is
// idle. The module, once here, is rendered directly: it never suspends, so an opening never waits for
// React's fallback throttle (about 300 ms) the lazy wrapper incurs on its first render.
let usageModule: typeof import('./Usage') | null = null;
const loadUsage = () =>
  import('./Usage').then((m) => {
    usageModule = m;
    return m;
  });
const UsageContentLazy = lazy(() => loadUsage().then((m) => ({ default: m.UsageContent })));

export const QUOTA_TONES = {
  healthy: 'text-success',
  attention: 'text-warning',
  danger: 'text-error',
  muted: 'text-muted',
};

export function daysText(days: number, unit = 'day'): string {
  if (days < 1) return `less than 1 ${unit}`;
  const count = Math.round(days);
  return `${count} ${unit}${count === 1 ? '' : 's'}`;
}

export const QUOTA_FILLS = { healthy: 'bg-success', attention: 'bg-warning', danger: 'bg-error', muted: 'bg-faint' };

/** "Premium requests", "AI credits": the allowance's unit, as a label. */
export function allowanceName(quota: Pick<Quota, 'type' | 'unit'>): string {
  const label = quotaLabel(quota).replace(/\bai\b/, 'AI');
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** Live model calls include main agents, subagents and Background AI. */
export const callsInFlight = (calls: ModelCalls) => calls.threads + calls.subagents + calls.background;

type UsageSide = 'top' | 'bottom' | 'right';

function useUsageReader(side: UsageSide, onAddPrices?: () => void) {
  const id = useId();
  const [now, setNow] = useState(Date.now);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  // The phone sheet or the anchored reader, chosen as it opens, so a resize does not remount it.
  const [reader, setReader] = useState<{ open: boolean; phone: boolean } | null>(null);
  const open = !!reader?.open;
  // Chosen as it opens: turning from the lazy wrapper to the module while open would remount the content.
  const [UsageContent, setUsageContent] = useState(() => usageModule?.UsageContent ?? UsageContentLazy);
  const close = () => setReader((r) => r && { ...r, open: false });
  const show = () => {
    if (open) return close();
    setNow(Date.now());
    setUsageContent(() => usageModule?.UsageContent ?? UsageContentLazy);
    setReader({ open: true, phone: window.matchMedia(PHONE).matches });
  };
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60000);
    return () => window.clearInterval(timer);
  }, []);
  const opener = {
    ref: setAnchor,
    'aria-haspopup': 'dialog' as const,
    'aria-expanded': open,
    'aria-controls': open ? id : undefined,
    onClick: show,
  };
  const panel = reader && (
    <AnchoredReader
      id={id}
      open={reader.open}
      sheet={reader.phone}
      anchor={anchor}
      side={side}
      align="start"
      sideOffset={side === 'right' ? 12 : 6}
      label="Usage"
      className="w-[36rem] max-h-[min(50rem,calc(100dvh-2rem),var(--available-height))]"
      initialFocus={() => document.getElementById(id)}
      finalFocus={() => anchor}
      onClose={close}
      onClosed={() => setReader(null)}
    >
      {() => (
        <Suspense fallback={<Skeleton label="Loading usage…" rows={3} className="p-4" />}>
          <UsageContent now={now} onClose={close} onAddPrices={onAddPrices} />
        </Suspense>
      )}
    </AnchoredReader>
  );
  return { opener, panel, open, now };
}

/** One account allowance badge among the toolbar actions. */
export function UsageButton({
  variant = 'chip',
  side = variant === 'rail' ? 'right' : 'bottom',
  onAddPrices,
}: Readonly<{ side?: UsageSide; variant?: 'chip' | 'rail'; onAddPrices?: () => void }>) {
  const { usage } = useApp();
  const { opener, panel, open, now } = useUsageReader(side, onAddPrices);
  const descriptionId = useId();
  // Fetched once the page is idle, so the first opening is as fast as the next.
  useEffect(() => {
    if (usageModule) return;
    const idle = window.requestIdleCallback ?? ((cb: () => void) => window.setTimeout(cb, 1000));
    const cancel = window.cancelIdleCallback ?? window.clearTimeout;
    const handle = idle(() => {
      void loadUsage();
    });
    return () => cancel(handle);
  }, []);
  const quota = accountQuota(usage?.quotas);
  const pace = quotaPace(quota, now, usage?.stale);
  const remaining = pace.remaining === null ? null : quota?.unlimited ? '∞' : `${Math.round(pace.remaining)}%`;
  const description =
    quota && remaining
      ? `${allowanceName(quota)}: ${quotaFace(quota)}. ${pace.label}${!quota.unlimited && pace.daysUntilReset !== null ? `. Resets in ${daysText(pace.daysUntilReset)}` : ''}`
      : 'Account usage unavailable';
  return (
    <>
      <Tip label={`Usage · ${description}`} side={side} disabled={open}>
        <Button
          {...opener}
          size="icon"
          data-account-usage=""
          data-tone={pace.tone}
          aria-label="Usage"
          aria-describedby={descriptionId}
          className={cn('aria-expanded:bg-tint-selected', variant === 'chip' && 'mx-1 @max-[19rem]:mx-2')}
        >
          <Gauge aria-hidden="true" className={QUOTA_TONES[pace.tone]} />
          {remaining && (
            <span
              aria-hidden="true"
              className={cn(
                iconBadgeClass,
                variant === 'rail' ? '-top-2.5' : 'right-0.5 translate-x-1/2',
                pace.tone === 'healthy' ? 'bg-success' : pace.tone === 'danger' ? 'bg-error' : 'bg-muted',
              )}
            >
              {remaining === '100%' ? 'MAX' : remaining}
            </span>
          )}
        </Button>
      </Tip>
      <span id={descriptionId} className="sr-only">
        {description}
      </span>
      {panel}
    </>
  );
}

function CallIndicator({ count, rail, local = false }: Readonly<{ count: number; rail: boolean; local?: boolean }>) {
  const Icon = local ? SquareTerminal : Brain;
  return (
    <span
      aria-hidden="true"
      className={cn(
        'relative flex size-7 items-center justify-center',
        count ? (local ? 'text-success' : 'text-activity') : 'text-muted',
      )}
    >
      <Icon className={rail ? 'size-4' : 'size-3.5'} />
      {count > 0 && (
        <span className={cn(iconBadgeClass, rail && '-top-2.5', local ? 'bg-success' : 'bg-activity')}>{count}</span>
      )}
    </span>
  );
}

/** Keep both icons in place even before the first activity snapshot arrives. */
export function CallsStatus({ rail = false }: Readonly<{ rail?: boolean }>) {
  const calls = useContext(ModelCallsContext);
  const descriptionId = useId();
  const count = calls ? callsInFlight(calls) : 0;
  const lines = calls ? modelCallsLines(calls) : ['Activity unavailable'];
  if (calls && !calls.local) lines.push('No local tools running');
  return (
    <>
      <Tip
        label={lines.map((line) => (
          <span key={line} className="block">
            {line}
          </span>
        ))}
        side={rail ? 'right' : 'top'}
      >
        <span
          role="group"
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Keyboard focus exposes the same live activity details as hover.
          tabIndex={0}
          data-model-calls={calls ? count : undefined}
          aria-label="AI and local activity"
          aria-describedby={descriptionId}
          className={cn(
            'flex shrink-0 cursor-default items-center text-caption',
            rail ? 'flex-col gap-[inherit]' : 'gap-2 pr-2 pl-0.5',
          )}
        >
          <CallIndicator count={count} rail={rail} />
          <CallIndicator count={calls?.local ?? 0} rail={rail} local />
        </span>
      </Tip>
      <span id={descriptionId} className="sr-only">
        {lines.join('. ')}
      </span>
    </>
  );
}
