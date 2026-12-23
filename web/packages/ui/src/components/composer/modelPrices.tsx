import type { Model } from '../../api';
import { COST_TIER_LABEL, modelDiscount } from '../../lib/cost';

/** The one unit every price column reads in: shown once, above the columns. */
export const PRICE_UNIT = 'AI credits per 1M tokens';
const MILLION = 1_000_000;

/** A model's input and output prices in AI credits per 1M tokens, from its own batch size; null where none is reported. */
export function pricePerMillion(model: Pick<Model, 'prices'>): { input: number | null; output: number | null } {
  const p = model.prices;
  const scale = MILLION / (p?.batch_size || MILLION);
  return {
    input: p?.input === undefined ? null : p.input * scale,
    output: p?.output === undefined ? null : p.output * scale,
  };
}

/** Whether a price of the model is known. */
export const hasPrice = (model: Pick<Model, 'prices'>): boolean => {
  const { input, output } = pricePerMillion(model);
  return input !== null || output !== null;
};

const PRICE = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });

/** A price cell's words: the number as short as it reads (1, 2.5, 0.25), or "Unknown" so a missing price never reads as free or as a gap. */
export const priceText = (n: number | null): string =>
  n === null ? 'Unknown' : n > 0 && n < 0.005 ? '<0.01' : PRICE.format(n);

/** A recent route illustrates the current rate. Fusion can use other models on the next request. */
export function costNotes(model: Model, effort: string, recent?: Model): string[] {
  const discount = modelDiscount(model, effort);
  const notes = [model.cost_tier ? COST_TIER_LABEL[model.cost_tier] : '', discount.label];
  if (model.id === 'auto' && !model.prices && recent?.prices && discount.percent) {
    const { input, output } = pricePerMillion(recent);
    if (input !== null && output !== null) {
      const rate = (100 - discount.percent) / 100;
      notes.push(
        `Example · ${recent.name} · ${priceText(input * rate)} in / ${priceText(output * rate)} out after discount`,
      );
    }
  }
  return notes.filter(Boolean);
}

/** One price column's width, shared by the head and every row so the numbers line up. */
const CELL = 'w-14 shrink-0 text-right tabular-nums';

/** The head over the price columns: the unit once, then Model, Input and Output. Visual only; each row names its own. */
export function PriceHead() {
  return (
    <div aria-hidden="true" className="flex flex-col text-caption text-muted">
      <span>{PRICE_UNIT}</span>
      <span className="flex items-center gap-2">
        <span className="flex-1">Model</span>
        <span className={CELL}>Input</span>
        <span className={CELL}>Output</span>
      </span>
    </div>
  );
}

/** A row's two price cells, aligned under the head; a screen reader hears them as one sentence with the unit. */
export function PriceCells({ model }: Readonly<{ model: Model }>) {
  const { input, output } = pricePerMillion(model);
  if (model.id === 'auto' && input === null && output === null) {
    return <span className="shrink-0 text-caption text-muted">Varies by model</span>;
  }
  const spoken =
    input === null && output === null
      ? 'Price unknown'
      : `Input ${priceText(input)}, output ${priceText(output)} ${PRICE_UNIT}`;
  return (
    <>
      <span aria-hidden="true" className={`${CELL} text-caption ${input === null ? 'text-muted' : 'text-ink'}`}>
        {priceText(input)}
      </span>
      <span aria-hidden="true" className={`${CELL} text-caption ${output === null ? 'text-muted' : 'text-ink'}`}>
        {priceText(output)}
      </span>
      <span className="sr-only">. {spoken}</span>
    </>
  );
}
