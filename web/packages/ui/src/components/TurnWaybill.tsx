import type { ReactNode } from 'react';
import { modelDisplayName, type Meta, type TurnTiming } from '../api';
import { formatCount, formatCredits } from '../lib/cost';
import { formatMs } from '../lib/transcript';
import { useApp } from './common';
import { plural } from '../lib/plural';

/** One line per section from the timing alone; a section without a figure is left out. `nano_aiu` is in billionths of an AI credit. */
function lines(timing: TurnTiming, meta: Meta | null): { label: string; value: ReactNode }[] {
  const input = timing.input_tokens ?? 0;
  const cached = timing.cache_read_tokens ?? 0;
  const share = input > 0 && cached > 0 ? Math.round((cached / input) * 100) : 0;
  const weight = [
    `${formatCount(input)} in`,
    cached > 0 ? `${formatCount(cached)} cache reads (${share}%)` : '',
    `${formatCount(timing.output_tokens ?? 0)} out`,
  ]
    .filter(Boolean)
    .join(' · ');
  const credits = (timing.nano_aiu ?? 0) / 1e9;
  const premium = timing.premium_cost ?? 0;
  const postage =
    credits > 0 ? (
      <>
        {formatCredits(credits)} AI credits
        {premium > 0 && (
          // Copilot counts premium requests per prompt, not per call, so this sum is not that count.
          <span title="Each model call's premium multiplier, added up. Context and usage shows the premium request cost.">
            {' '}
            · premium multiplier sum {formatCount(premium)}
          </span>
        )}
      </>
    ) : (
      <>
        Unpriced <span className="text-muted">· the provider reported no cost for this turn</span>
      </>
    );
  const route = [
    timing.calls ? plural(timing.calls, 'model call') : '',
    timing.generation_ms ? `${formatMs(timing.generation_ms)} generating` : '',
    timing.paused_ms ? `${formatMs(timing.paused_ms)} paused` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return [
    { label: 'Tokens', value: weight },
    ...(timing.model
      ? [
          {
            label: 'Model',
            value: (
              <span title={timing.model} className="text-ink">
                {modelDisplayName(meta, timing.model)}
              </span>
            ),
          },
        ]
      : []),
    { label: 'Cost', value: postage },
    ...(route ? [{ label: 'Steps', value: route }] : []),
  ];
}

/** What the turn weighed, which model carried it, what it cost and how it went, in the turn's details: uam's own count from the provider's usage events, no fetch. */
export function TurnWaybill({ timing }: Readonly<{ timing: TurnTiming }>) {
  const { meta } = useApp();
  return (
    <dl
      aria-label="This turn's waybill"
      title="Counted by UAM from the provider’s usage"
      className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1"
    >
      {lines(timing, meta).map(({ label, value }) => (
        <div key={label} className="contents">
          <dt className="text-muted">{label}</dt>
          <dd className="min-w-0 tabular-nums text-body [overflow-wrap:anywhere]">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
