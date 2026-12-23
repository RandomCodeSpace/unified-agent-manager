import { Gauge } from 'lucide-react';
import { lazy, Suspense, useContext, useEffect, useId, useState } from 'react';
import type { Quota } from '../api';
import { cn } from '../lib/cn';
import { accountQuota, quotaFace, quotaLabel, quotaPace } from '../lib/cost';
import { Skeleton, useApp } from './common/primitives';
import { callsInFlight, ModelCallsContext } from './ModelPhase';
import { plural } from '../lib/plural';
import { Button } from './ui/button';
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

/** Account allowance and live activity share one Usage reader. */
export function UsageButton({
  variant = 'chip',
  side = variant === 'rail' ? 'right' : 'bottom',
  onAddPrices,
}: Readonly<{ side?: UsageSide; variant?: 'chip' | 'rail'; onAddPrices?: () => void }>) {
  const { usage } = useApp();
  const calls = useContext(ModelCallsContext);
  const rail = variant === 'rail';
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
  const available = quota && pace.remaining !== null;
  const remaining = pace.remaining === null ? 'N/A' : quota?.unlimited ? '∞' : `${Math.round(pace.remaining)}%`;
  const allowance = available ? `${allowanceName(quota)}: ${quotaFace(quota)}` : 'Account usage unavailable';
  const reset =
    available && !quota.unlimited && pace.daysUntilReset !== null ? `. Resets in ${daysText(pace.daysUntilReset)}` : '';
  const assessment = available ? pace.label + reset : '';
  const ai = calls ? callsInFlight(calls) : null;
  const local = calls?.local;
  const breakdown =
    calls && ai
      ? `${plural(calls.threads, 'thread')} · ${plural(calls.subagents, 'subagent')} · ${calls.background} background`
      : '';
  const activity = calls ? `Active AI calls · ${ai}` : 'Activity unavailable';
  const tools = calls ? `Local tools · ${plural(calls.local, 'thread')}` : '';
  const hint = (
    <span className="flex flex-col gap-1 py-0.5 tabular-nums">
      <span>
        <span className="block font-medium">{allowance}</span>
        {assessment && <span className="block text-on-primary/80">{assessment}</span>}
      </span>
      <span>
        <span className="block font-medium">{activity}</span>
        {breakdown && <span className="block text-on-primary/80">{breakdown}</span>}
      </span>
      {tools && <span className="font-medium">{tools}</span>}
    </span>
  );
  return (
    <>
      <Tip label={hint} side={side} disabled={open}>
        <Button
          {...opener}
          size="sm"
          data-account-usage=""
          data-tone={pace.tone}
          aria-describedby={descriptionId}
          className={cn(
            'aria-expanded:bg-tint-selected tabular-nums',
            rail
              ? 'h-auto w-11 flex-col gap-0.5 px-0 py-1.5 text-meta [&>span]:max-w-full [&>span]:whitespace-normal'
              : 'h-8 gap-2 px-1.5 text-caption',
          )}
        >
          {/* The name starts with what it opens and goes on with the words in sight, which a voice command says. */}
          <span className="sr-only">Usage</span>
          <span className={cn('flex items-center', QUOTA_TONES[pace.tone], rail ? 'flex-col gap-0.5' : 'gap-1.5')}>
            <Gauge aria-hidden="true" />
            <span>
              {remaining}
              {!rail && available && !quota.unlimited ? ' left' : ''}
            </span>
          </span>
          {!rail && <span className="h-3 w-px bg-hairline-strong" aria-hidden="true" />}
          <span className={ai ? 'text-activity' : 'text-muted'}>AI {ai ?? '?'}</span>
          <span className={local ? 'text-success' : 'text-muted'}>Local {local ?? '?'}</span>
        </Button>
      </Tip>
      <span id={descriptionId} className="sr-only">
        {[allowance, assessment, activity, breakdown, tools].filter(Boolean).join('. ')}
      </span>
      {panel}
    </>
  );
}
