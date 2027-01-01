import { Gauge } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import type { Quota } from '../api';
import { cn } from '../lib/cn';
import { accountQuota, quotaFace, quotaLabel, quotaPace } from '../lib/cost';
import { closeUsage, openUsage, useUsageOpen } from '../lib/usageWindow';
import { readAhead, useLateCode } from '../lib/useLateCode';
import { useCodeLost, useSecond, useUsage } from './common/primitives';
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

/** Usage at its button. Its code comes with the idle preload of the gauge, else with the first press. */
export function UsageWindow({ onAddPrices }: Readonly<{ onAddPrices: () => void }>) {
  const open = useUsageOpen();
  // It stays in the page until it is out of view.
  const [drawn, setDrawn] = useState(false);
  if (open && !drawn) setDrawn(true);
  const lost = useCodeLost();
  const code = useLateCode(drawn && loadUsage, () => {
    closeUsage();
    setDrawn(false);
    lost();
  });
  // The next one starts closed.
  useEffect(() => closeUsage, []);
  return drawn && code ? <code.UsagePanel onClosed={() => setDrawn(false)} onAddPrices={onAddPrices} /> : null;
}

/** What is left of the account's allowance; it opens Usage. The Threads at work have their own button (sidebar/working.tsx). */
export function UsageButton({
  variant = 'chip',
  side = variant === 'rail' ? 'right' : 'bottom',
}: Readonly<{ side?: 'top' | 'bottom' | 'right'; variant?: 'chip' | 'rail' }>) {
  const usage = useUsage();
  const rail = variant === 'rail';
  const quota = accountQuota(usage?.quotas);
  const face = quota && `${allowanceName(quota)}: ${quotaFace(quota)}`;
  const open = useUsageOpen();
  const now = useSecond(true, 60000);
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
      <Tip label={hint} side={side}>
        <Button
          onClick={openUsage}
          aria-haspopup="dialog"
          aria-expanded={open}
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
            <span className="whitespace-nowrap">
              <span>{remaining}</span>
              {!rail && available && !quota.unlimited && ' left'}
            </span>
          </span>
        </Button>
      </Tip>
      <span id={descriptionId} className="sr-only">
        {[allowance, assessment].filter(Boolean).join('. ')}
      </span>
    </>
  );
}
