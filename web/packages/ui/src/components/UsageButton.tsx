import { Gauge } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import type { Quota } from '../api';
import { cn } from '../lib/cn';
import { accountQuota, quotaFace, quotaLabel, quotaPace } from '../lib/cost';
import { readAhead, useLateCode } from '../lib/useLateCode';
import { useCodeLost, useUsage } from './common/primitives';
import { Button } from './ui/button';
import { Tip } from './ui/tooltip';

/** The panel's code comes once the page is idle, else with the first press. */
const loadUsage = () => import('./Usage');

export const QUOTA_TONES = {
  healthy: 'text-ink',
  attention: 'text-warning',
  danger: 'text-error',
  muted: 'text-muted',
};

export function daysText(days: number, unit = 'day'): string {
  if (days < 1) return `less than 1 ${unit}`;
  const count = Math.round(days);
  return `${count} ${unit}${count === 1 ? '' : 's'}`;
}

/** "Premium requests", "AI credits": the allowance's unit, as a label. */
export function allowanceName(quota: Pick<Quota, 'type' | 'unit'>): string {
  const label = quotaLabel(quota).replace(/\bai\b/, 'AI');
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function useUsagePanel(onAddPrices?: () => void) {
  const id = useId();
  const [now, setNow] = useState(Date.now);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [panel, setPanel] = useState<{ open: boolean } | null>(null);
  const open = !!panel?.open;
  const close = () => setPanel((p) => p && { open: false });
  const codeLost = useCodeLost();
  const usage = useLateCode(!!panel && loadUsage, () => {
    setPanel(null);
    codeLost();
  });
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60000);
    return () => window.clearInterval(timer);
  }, []);
  const opener = {
    ref: setAnchor,
    'aria-haspopup': 'dialog' as const,
    'aria-expanded': open && !!usage,
    loading: open && !usage,
    'aria-controls': open && usage ? id : undefined,
    onClick: () => {
      if (open) return close();
      setNow(Date.now());
      setPanel({ open: true });
    },
  };
  const props = { id, open, anchor, now, onClose: close, onClosed: () => setPanel(null), onAddPrices };
  return { opener, panel: panel && usage && <usage.UsagePanel {...props} />, open, now };
}

/** What is left of the account's allowance; it opens Usage. The Threads at work have their own button (sidebar/working.tsx). */
export function UsageButton({
  variant = 'chip',
  side = variant === 'rail' ? 'right' : 'bottom',
  onAddPrices,
}: Readonly<{ side?: 'top' | 'bottom' | 'right'; variant?: 'chip' | 'rail'; onAddPrices?: () => void }>) {
  const usage = useUsage();
  const rail = variant === 'rail';
  const quota = accountQuota(usage?.quotas);
  const face = quota && `${allowanceName(quota)}: ${quotaFace(quota)}`;
  const { opener, panel, open, now } = useUsagePanel(onAddPrices);
  const descriptionId = useId();
  useEffect(() => {
    const idle = window.requestIdleCallback ?? ((cb: () => void) => window.setTimeout(cb, 1000));
    const cancel = window.cancelIdleCallback ?? window.clearTimeout;
    const handle = idle(() => readAhead(loadUsage));
    return () => cancel(handle);
  }, []);
  const pace = quotaPace(quota, now, usage?.stale);
  const available = quota && pace.remaining !== null;
  const remaining = pace.remaining === null ? 'N/A' : quota?.unlimited ? '∞' : `${Math.round(pace.remaining)}%`;
  const allowance = (available && face) || 'Account usage unavailable';
  const reset =
    available && !quota.unlimited && pace.daysUntilReset !== null ? `. Resets in ${daysText(pace.daysUntilReset)}` : '';
  const assessment = available ? pace.label + reset : '';
  const hint = (
    <span className="flex flex-col gap-1 py-0.5 tabular-nums">
      <span>
        <span className="block font-medium">{allowance}</span>
        {assessment && <span className="block text-muted">{assessment}</span>}
      </span>
    </span>
  );
  return (
    <>
      <Tip label={hint} side={side} disabled={open}>
        <Button
          {...opener}
          size={rail ? 'sm' : 'xs'}
          data-account-usage=""
          data-pace={pace.tone}
          aria-describedby={descriptionId}
          className={cn('tabular-nums', rail ? 'h-auto w-12 flex-col gap-0.5' : 'h-8 gap-2')}
        >
          {/* The name starts with what it opens and goes on with the words in sight, which a voice command says. */}
          <span className="sr-only">Usage</span>
          <span className={cn('flex items-center', QUOTA_TONES[pace.tone], rail ? 'flex-col gap-0.5' : 'gap-1.5')}>
            <Gauge aria-hidden="true" className="size-4" />
            <span className="whitespace-nowrap">{remaining}</span>
          </span>
        </Button>
      </Tip>
      <span id={descriptionId} className="sr-only">
        {[allowance, assessment].filter(Boolean).join('. ')}
      </span>
      {panel}
    </>
  );
}
