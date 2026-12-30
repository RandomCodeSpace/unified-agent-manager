import { MeterKey, ShareMeter, Text } from '@nodaic/ui';
import type { Meta, TokenCounts } from '../api';
import { formatCount, fullNumber } from '../lib/cost';
import { aggregateUsageModels, cacheHitRate, splitTokens, type UsageModel } from '../lib/token-usage';
import { HelpTip } from './ui/tooltip';

const PARTS = [
  { key: 'input', label: 'Input' },
  { key: 'output', label: 'Output' },
  { key: 'cache', label: 'Cache' },
] as const;
type Names = ReadonlyMap<string, string>;
const modelName = (model: UsageModel, names?: Names) => names?.get(model.model) || model.model || 'Unspecified model';

/** Model IDs to the names the providers' catalogs give them, as Settings shows them. */
export function modelNames(meta: Meta | null | undefined): Names {
  const names = new Map<string, string>();
  for (const provider of meta?.providers ?? [])
    for (const model of provider.models) if (model.name && !names.has(model.id)) names.set(model.id, model.name);
  return names;
}

function cacheHitText(model: UsageModel): string {
  return cacheHitRate(model)?.toLocaleString('en-US', { style: 'percent', maximumFractionDigits: 1 }) ?? '—';
}

export function costText(value: number | null): string {
  if (value === null) return '—';
  if (value >= 1e6) {
    const scale = value >= 1e9 ? 1e9 : 1e6;
    return `${(value / scale).toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 2 })}${scale === 1e9 ? 'B' : 'M'}`;
  }
  return value > 0 && value < 0.01 ? '<$0.01' : value.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
}

export function Count({ value }: Readonly<{ value: number }>) {
  return <span title={`${fullNumber(value)} tokens`}>{formatCount(value)}</span>;
}

/** The parts of a token split for a meter and its key: shades of one neutral colour, the row's name tells the models apart. */
const meterParts = (split: ReturnType<typeof splitTokens>, format: (n: number) => string) =>
  PARTS.map(({ key, label }) => ({ label, value: split[key], valueText: format(split[key]) }));

/** The totals, which are the key to the bars too; the title has the exact figures. */
export function TokenSplitValues({ value }: Readonly<{ value: TokenCounts }>) {
  const split = splitTokens(value);
  return (
    <MeterKey
      tone="neutral"
      parts={meterParts(split, formatCount)}
      title={PARTS.map(({ key, label }) => `${label} ${fullNumber(split[key])} tokens`).join(', ')}
    />
  );
}

function TokenBar({ model, names }: Readonly<{ model: UsageModel; names?: Names }>) {
  const parts = meterParts(splitTokens(model), (n) => n.toLocaleString('en-US'));
  return (
    <ShareMeter
      label={`${modelName(model, names)} token split`}
      valueText={parts.map((part) => `${part.label} ${part.valueText}`).join('; ')}
      tone="neutral"
      parts={parts}
    />
  );
}

function TokenSplitTip({ model, names }: Readonly<{ model: UsageModel; names?: Names }>) {
  const split = splitTokens(model);
  const total = split.input + split.output + split.cache;
  const name = modelName(model, names);
  return (
    <HelpTip label={`${name} token split`}>
      <span className="block font-medium [overflow-wrap:anywhere]">{name}</span>
      {name !== model.model && model.model && (
        <Text as="span" size="xs" tone="neutral" className="block [overflow-wrap:anywhere]">
          {model.model}
        </Text>
      )}
      <span className="mt-2 block space-y-1 tabular-nums">
        {PARTS.map(({ key, label }) => (
          <span key={key} className="flex justify-between gap-4">
            <span>{label}</span>
            <span>
              {formatCount(split[key])}{' '}
              <Text as="span" tone="neutral">
                ({Math.round((split[key] / Math.max(1, total)) * 100)}%)
              </Text>
            </span>
          </span>
        ))}
      </span>
      <Text as="span" size="xs" tone="neutral" className="mt-2 block">
        Cache: {formatCount(model.cache_read)} read · {formatCount(model.cache_write)} written.
      </Text>
      <span className="mt-2 block">
        {model.input > 0
          ? `Cache hit: ${cacheHitText(model)} of input tokens served by cache reads. Cache writes are not hits.`
          : 'Cache hit unavailable: no recorded input tokens.'}
      </span>
      {model.total !== total && (
        <span className="mt-2 block">
          Reported total: {formatCount(model.total)} tokens. The available split accounts for {formatCount(total)}{' '}
          tokens.
        </span>
      )}
      {model.cost_usd === null ? (
        <span className="mt-2 block">Cost unavailable: prices or token counts are missing for this model.</span>
      ) : (
        model.cost_partial && (
          <span className="mt-2 block">Partial cost estimate: includes known costs only. Some usage is unpriced.</span>
        )
      )}
      {model.tools.length > 1 && (
        <span className="mt-2 block space-y-1 pt-2">
          <Text as="span" size="xs" tone="neutral" className="block">
            By tool
          </Text>
          {model.tools.map((tool) => (
            <span key={tool.provider} className="flex justify-between gap-4 tabular-nums">
              <span className="min-w-0 [overflow-wrap:anywhere]">{tool.provider}</span>
              <span className="shrink-0">
                <Count value={tool.total} /> tokens
              </span>
            </span>
          ))}
        </span>
      )}
    </HelpTip>
  );
}

function ModelName({ model, names }: Readonly<{ model: UsageModel; names?: Names }>) {
  const name = modelName(model, names);
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <span
        className="min-w-0 truncate text-ink"
        title={model.model && name !== model.model ? `${name} · ${model.model}` : name}
      >
        {name}
      </span>
      <TokenSplitTip model={model} names={names} />
    </div>
  );
}

/**
 * Model rows, one line each (name, then cost, tokens and cache hit) over the model's token bar. With
 * `limit`, the rows past it fold into one "n other models" row (or "1 other model"); without it, every model shows.
 */
export function ModelRows({ models, names, limit }: Readonly<{ models: UsageModel[]; names?: Names; limit?: number }>) {
  const remainder = limit === undefined ? [] : models.slice(limit);
  const rows = remainder.length
    ? [
        ...models.slice(0, limit),
        aggregateUsageModels(remainder, remainder.length === 1 ? '1 other model' : `${remainder.length} other models`),
      ]
    : models;
  const other = remainder.length ? rows.length - 1 : -1;
  return (
    <figure aria-label="Token proportions by model, with total tokens and estimated cost in USD" className="pb-1 pt-1">
      {/* To a finger the rows stand 44px apart: the tip of one takes no taps meant for the next. */}
      <div className="space-y-1 pointer-coarse:space-y-2">
        {rows.map((model, i) => (
          <div key={i === other ? 'other' : model.model}>
            <div className="relative z-[1] mb-1 flex min-w-0 items-center gap-2 text-caption">
              <ModelName model={model} names={names} />
              {/* One line: cost, tokens, cache hit; the tip says each in full. */}
              <span
                className="shrink-0 whitespace-nowrap text-right tabular-nums"
                title={`Estimated cost ${costText(model.cost_usd)} in USD · ${formatCount(model.total)} tokens · ${cacheHitText(model)} cache hit`}
              >
                {costText(model.cost_usd)}{' '}
                <span className="text-muted">
                  · <Count value={model.total} /> · {cacheHitText(model)} cached
                </span>
              </span>
            </div>
            <TokenBar model={model} names={names} />
          </div>
        ))}
      </div>
      <figcaption className="sr-only">
        Each full-width bar shows the model's recorded Input, Output, and Cache proportions.
      </figcaption>
    </figure>
  );
}
