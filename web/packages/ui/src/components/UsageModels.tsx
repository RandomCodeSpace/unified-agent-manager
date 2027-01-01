import { InfoTip, MeterKey, Row, RowList, ShareMeter } from '@nodaic/ui';
import type { Meta } from '../api';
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

export function Count({ value }: Readonly<{ value: number }>) {
  return <span title={`${fullNumber(value)} tokens`}>{formatCount(value)}</span>;
}

/** The tokens of all models by part, which is the key to the shades of their bars too. */
export function TokenSplit({ value }: Readonly<{ value: UsageModel }>) {
  const split = splitTokens(value);
  return (
    <MeterKey
      tone="neutral"
      aria-label="Total token split"
      className="justify-between rounded-sm bg-rail px-3 py-1.5"
      parts={PARTS.map(({ key, label }) => ({
        label,
        valueText: formatCount(split[key]),
        title: `${fullNumber(split[key])} tokens`,
      }))}
    />
  );
}

/** All of a model that its line has no room for. */
function ModelTip({ model, name }: Readonly<{ model: UsageModel; name: string }>) {
  const split = splitTokens(model);
  const covered = split.input + split.output + split.cache;
  return (
    <InfoTip label={name}>
      <span className="flex flex-col gap-1.5 tabular-nums">
        {model.model && model.model !== name && <span className="[overflow-wrap:anywhere]">{model.model}</span>}
        <span className="grid grid-cols-[1fr_auto] gap-x-4">
          {PARTS.map(({ key, label }) => (
            <span key={key} className="contents">
              <span>{label}</span>
              <span className="text-right">
                {formatCount(split[key])} ({Math.round((split[key] / Math.max(1, covered)) * 100)}%)
              </span>
            </span>
          ))}
        </span>
        <span>
          Cache: {formatCount(model.cache_read)} read, {formatCount(model.cache_write)} written. Only what was read
          counts as cached.
        </span>
        {model.total !== covered && (
          <span>
            The split covers {formatCount(covered)} of {formatCount(model.total)} reported tokens.
          </span>
        )}
        {model.cost_partial && model.cost_usd !== null && <span>The cost leaves out what has no price.</span>}
        {model.tools.length > 1 && (
          <span className="grid grid-cols-[1fr_auto] gap-x-4">
            {model.tools.map((tool) => (
              <span key={tool.provider} className="contents">
                <span>{tool.provider}</span>
                <span className="text-right">{formatCount(tool.total)}</span>
              </span>
            ))}
          </span>
        )}
      </span>
    </InfoTip>
  );
}

/**
 * One line for each model: its logo and name, then the cost, the tokens and the part from the cache, over a bar of its
 * tokens. With `limit`, the models after it are one line.
 */
export function ModelRows({
  models,
  names,
  limit = models.length,
}: Readonly<{ models: UsageModel[]; names?: Names; limit?: number }>) {
  const rest = models.slice(limit);
  const rows = rest.length
    ? [
        ...models.slice(0, limit),
        aggregateUsageModels(rest, rest.length === 1 ? '1 other model' : `${rest.length} other models`),
      ]
    : models;
  // A model of the owner can have no price: with none at all there is nothing to say about costs.
  const priced = models.some((model) => model.cost_usd !== null);
  return (
    <RowList label="Model usage">
      {rows.map((model) => {
        const name = modelName(model, names);
        const split = splitTokens(model);
        return (
          <Row
            key={model.model}
            size="tiny"
            mark={<ModelIcon model={model.model} className="size-4" />}
            end={
              <span className="whitespace-nowrap tabular-nums">
                {priced && (
                  <>
                    <span className="text-ink">{costText(model.cost_usd)}</span>
                    {' · '}
                  </>
                )}
                <Count value={model.total} />
                {` · ${cacheHitText(model)} cached`}
              </span>
            }
            below={
              <ShareMeter
                label={`${name} token split`}
                tone="neutral"
                whole={Math.max(1, split.input + split.output + split.cache)}
                parts={PARTS.map(({ key, label }) => ({ label, value: split[key], valueText: fullNumber(split[key]) }))}
              />
            }
          >
            <span className="flex items-center gap-1" data-model-name="">
              <span
                className="truncate"
                title={model.model && name !== model.model ? `${name} · ${model.model}` : name}
              >
                {name}
              </span>
              <ModelTip model={model} name={name} />
            </span>
          </Row>
        );
      })}
    </RowList>
  );
}
