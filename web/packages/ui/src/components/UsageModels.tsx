import { MeterColor, ShareMeter, Table, type Column } from '@nodaic/ui';
import type { Meta, TokenCounts } from '../api';
import { formatCount, fullNumber } from '../lib/cost';
import { aggregateUsageModels, cacheHitRate, splitTokens, type UsageModel } from '../lib/token-usage';
import { ModelIcon } from './ModelIcon';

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

/** How many models lack a price for some or all of their tokens. */
const withoutPrice = (models: readonly UsageModel[]) =>
  models.filter((model) => model.cost_usd === null || model.cost_partial).length;

function Count({ value }: Readonly<{ value: number }>) {
  return <span title={`${fullNumber(value)} tokens`}>{formatCount(value)}</span>;
}

/** Input, output and cache are disjoint. Every bar uses the same denominator, including very small rows. */
export function ModelRows({
  models,
  names,
  total,
  price,
}: Readonly<{
  models: UsageModel[];
  names?: Names;
  total?: TokenCounts;
  price?: number | null;
}>) {
  const combined = aggregateUsageModels(models, 'All models');
  const all = { ...combined, ...total, cost_usd: price === undefined ? combined.cost_usd : price };
  const count = (
    label: string,
    key: string,
    value: (m: UsageModel) => number,
    part?: 1 | 2 | 3,
  ): Column<UsageModel> => ({
    key,
    header: (
      <>
        {part && <MeterColor part={part} tone="neutral" />} {label}
      </>
    ),
    numeric: true,
    cell: (m) => <Count value={value(m)} />,
    sum: <Count value={value(all)} />,
  });
  const partly = (value: number | null, part?: boolean) =>
    costText(value) + (part && value !== null ? ' (partial)' : '');
  /** Only when a model has a price: a custom one can have none, and then there is nothing to say about costs. */
  const cost: Column<UsageModel> = {
    key: 'cost',
    header: 'Estimated cost',
    numeric: true,
    cell: (m) => partly(m.cost_usd, m.cost_partial),
    sum: partly(all.cost_usd, withoutPrice(models) > 0),
  };
  return (
    <Table
      plain
      size="small"
      caption="Model usage"
      rows={models}
      rowKey={(m) => m.model}
      columns={[
        {
          key: 'model',
          header: 'Model',
          cell: (m) => {
            const name = modelName(m, names);
            const split = m.input + m.output;
            return (
              <div className="min-w-34 [overflow-wrap:anywhere]">
                <span
                  className="flex items-center gap-2"
                  title={m.model && m.model !== name ? name + ' · ' + m.model : name}
                >
                  <ModelIcon model={m.model} className="size-4 shrink-0" />
                  {name}
                </span>
                {m.tools.length > 1 &&
                  m.tools.map((tool) => (
                    <div key={tool.provider} className="text-caption text-muted">
                      {tool.provider} <Count value={tool.total} />
                    </div>
                  ))}
                {split !== m.total && (
                  <div className="text-caption text-muted">
                    The split covers {formatCount(split)} of {formatCount(m.total)} reported tokens.
                  </div>
                )}
              </div>
            );
          },
          sum: 'All models',
        },
        {
          key: 'share',
          header: 'Share of all tokens',
          meter: true,
          cell: (m) => {
            const split = splitTokens(m);
            return (
              <ShareMeter
                label={`${modelName(m, names)} token split`}
                tone="neutral"
                title={`Of ${formatCount(m.input)} input tokens, ${formatCount(split.cache)} used the cache.`}
                whole={all.total}
                parts={PARTS.map(({ key, label }) => ({ label, value: split[key], valueText: fullNumber(split[key]) }))}
              />
            );
          },
        },
        count('All', 'total', (m) => m.total),
        count('Input', 'input', (m) => splitTokens(m).input, 1),
        count('Output', 'output', (m) => m.output, 2),
        count('Cache read', 'read', (m) => m.cache_read, 3),
        count('Cache written', 'write', (m) => m.cache_write, 3),
        { key: 'hit', header: 'From cache', numeric: true, cell: cacheHitText, sum: cacheHitText(all) },
        // A period without a model has no cost to estimate, so no column for it.
        ...(all.cost_usd === null || !models.length ? [] : [cost]),
      ]}
      empty="No models recorded for this period."
    />
  );
}
