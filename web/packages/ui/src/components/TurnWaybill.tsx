import { Package } from 'lucide-react';
import { useId, useRef, type ReactNode } from 'react';
import { modelDisplayName, type Meta, type TurnTiming } from '../api';
import { cn } from '../lib/cn';
import { formatCount, formatCredits } from '../lib/cost';
import { completedDuration, formatMs } from '../lib/transcript';
import { clockTime, useApp } from './common';
import { Key } from './InlinePicker';
import { plural } from './TimeSplit';
import { PanelFoot, PanelHead } from './ui/panel';
import { AnchoredReader } from './ui/reader';
import { uamText } from './ui/uam';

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
          <span title="Each model call's premium multiplier, added up. Tools > Usage shows the premium request count.">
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

/** What the turn weighed, which model carried it, what it cost and how it went: uam's own count from the provider's usage events, no fetch. */
export function TurnWaybill({
  timing,
  anchor,
  phone,
  open,
  onClose,
  onClosed,
}: Readonly<{
  timing: TurnTiming;
  anchor: HTMLElement | null;
  phone: boolean;
  open: boolean;
  onClose: () => void;
  onClosed: () => void;
}>) {
  const { meta } = useApp();
  const heading = useRef<HTMLHeadingElement>(null);
  const id = useId();
  const took = completedDuration(timing);
  const facts = [`Ended ${clockTime(timing.ended_at ?? timing.started_at)}`, took ? `took ${took}` : '']
    .filter(Boolean)
    .join(' · ');
  const sheet = phone || !anchor;
  const body = (close: ReactNode) => (
    <div className="flex min-h-0 flex-col">
      <PanelHead className={cn('gap-1 pt-2 pb-2 pl-4', sheet ? 'pr-2' : 'pr-3')}>
        <div className="flex min-h-7 min-w-0 items-center gap-2">
          <Package aria-hidden="true" className="size-4 shrink-0 text-muted" />
          <h2 ref={heading} tabIndex={-1} className="min-w-0 flex-1 truncate text-title text-ink outline-hidden">
            Waybill
          </h2>
          {close}
        </div>
        <p className="pl-6 text-caption tabular-nums text-muted">{facts}</p>
      </PanelHead>
      <dl className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-baseline gap-x-3 gap-y-2.5 px-4 pt-1 pb-3">
        {lines(timing, meta).map(({ label, value }) => (
          <div key={label} className="contents">
            <dt className="text-eyebrow uppercase text-muted">{label}</dt>
            <dd className="min-w-0 text-ui tabular-nums text-body [overflow-wrap:anywhere]">{value}</dd>
          </div>
        ))}
      </dl>
      {sheet ? (
        <p className="flex min-h-11 shrink-0 items-center px-4 pb-2 text-caption text-muted">
          {uamText('Counted by uam from the provider’s usage')}
        </p>
      ) : (
        <PanelFoot>
          <span className="flex items-center gap-1.5">
            <Key>Esc</Key>close
          </span>
          <span className="flex-1" />
          <span>{uamText('Counted by uam from the provider’s usage')}</span>
        </PanelFoot>
      )}
    </div>
  );
  return (
    <AnchoredReader
      id={id}
      open={open}
      sheet={sheet}
      anchor={anchor}
      label="This turn's waybill"
      className="w-[420px]"
      initialFocus={heading}
      finalFocus={() => anchor}
      onClose={onClose}
      onClosed={onClosed}
    >
      {body}
    </AnchoredReader>
  );
}
