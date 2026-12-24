import { MousePointerClick } from 'lucide-react';
import { Fragment } from 'react';
import type { CardPress } from '../lib/cardPress';

/** An old press of a card's button: "Pressed <button> · <card>", then each value it sent. */
export function CardPressChip({ press: { button, card, values } }: Readonly<{ press: CardPress }>) {
  const name = `You: Pressed ${button}${card ? ` · ${card}` : ''}`;
  return (
    <div
      role="group"
      aria-label={name}
      className="flex max-w-full min-w-0 flex-col gap-1 rounded-lg bg-bubble px-3.5 py-1.5 text-chat text-ink"
    >
      <p className="flex min-w-0 items-center gap-2">
        <MousePointerClick aria-hidden="true" className="size-3.5 shrink-0 text-muted" />
        <span className="min-w-0 truncate" title={card ? `${button} · ${card}` : button}>
          <span className="sr-only">You: </span>Pressed <span className="font-medium">{button}</span>
          {card && <span className="text-muted"> · {card}</span>}
        </span>
      </p>
      {values.length > 0 && (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 pl-5.5 text-caption tabular-nums">
          {values.map(({ label, value }, i) => (
            <Fragment key={i}>
              <dt className="text-muted">{label}</dt>
              <dd className="line-clamp-3 [overflow-wrap:anywhere] whitespace-pre-wrap text-ink" title={value}>
                {value}
              </dd>
            </Fragment>
          ))}
        </dl>
      )}
    </div>
  );
}
