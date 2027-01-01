import { DescriptionList } from '@nodaic/ui';
import { MousePointerClick } from 'lucide-react';
import type { CardPress } from '../lib/cardPress';

/** An old press of a card's button: "Pressed <button> · <card>", then each value it sent. */
export function CardPressChip({ press: { button, card, values } }: Readonly<{ press: CardPress }>) {
  return (
    <>
      <p className="flex min-w-0 items-center gap-2">
        <MousePointerClick aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate" title={card ? `${button} · ${card}` : button}>
          Pressed <span className="font-medium">{button}</span>
          {card && ` · ${card}`}
        </span>
      </p>
      {values.length > 0 && (
        <DescriptionList
          compact
          items={values.map(({ label, value }, i) => ({
            key: String(i),
            label,
            value: (
              <span title={value} className="line-clamp-3 whitespace-pre-wrap">
                {value}
              </span>
            ),
          }))}
        />
      )}
    </>
  );
}
