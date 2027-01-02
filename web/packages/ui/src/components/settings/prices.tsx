// The prices of the models, in USD for 1M tokens: UAM estimates the cost of the tokens with them. Those of Copilot's own
// models come from Copilot. The owner sets those of the others.
import { Field, InfoTip, InlineForm, Link, List, ListCell, ListItem } from '@nodaic/ui';
import { useCallback, useContext, useEffect, useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type TokenPrice, type TokenPriceCatalog } from '../../api';
import { ownPrice } from '../../lib/cost';
import { useSettings } from '../common';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { ClosedLine, PageFrameContext, Refusal, RowAnswer } from './parts';
import { useKept, useRows } from './save';
import { PRICES } from './names';

const FIELDS = [
  { key: 'input', label: 'Input', required: true },
  { key: 'output', label: 'Output', required: true },
  { key: 'cache_read', label: 'Cache read', required: false },
  { key: 'cache_write', label: 'Cache write', required: false },
] as const;
type Draft = Record<keyof TokenPrice, string>;
type Priced = TokenPriceCatalog['models'][number];
const draftOf = (rates: TokenPrice | null | undefined) =>
  Object.fromEntries(FIELDS.map(({ key }) => [key, String(rates?.[key] ?? '')])) as Draft;
const usd = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 });
const priceText = (rates: TokenPrice | null | undefined) =>
  rates ? `${usd(rates.input)} in, ${usd(rates.output)} out` : 'No price';

/** The prices as the service has them, read again after each change. */
export function usePrices() {
  const api = useApi();
  const [catalog, setCatalog] = useState<TokenPriceCatalog | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () =>
      api.tokenPrices().then(
        (next) => {
          setCatalog(next);
          setError(null);
        },
        (e: unknown) => setError(describeError(e)),
      ),
    [api],
  );
  useEffect(() => {
    void load();
  }, [load]);
  return { catalog, error, load };
}
export type Prices = ReturnType<typeof usePrices>;

const idOf = (provider: string, model: string) => `price ${provider} ${model}`;

/** It waits for a price of the owner. */
export const unpriced = (m: Priced) => !m.rates && ownPrice(m.provider, m.model);

/** The price of a model at its row. Where the owner sets it, a press opens the form below the row. */
export function PriceButton({
  prices,
  provider,
  id,
  name,
}: Readonly<{ prices: Prices; provider: string; id: string; name: string }>) {
  const [draft, setDraft] = useKept<Draft | null>(idOf(provider, id), null);
  const row = prices.catalog?.models.find((m) => m.provider === provider && m.model === id);
  const { rates } = row ?? {};
  if (!prices.catalog) return null;
  if (!ownPrice(provider, id))
    return <span className="text-muted">{rates ? priceText(rates) : id === 'auto' ? 'Varies by model' : ''}</span>;
  return (
    <Button
      size="sm"
      variant="ghost"
      tone="neutral"
      flush="end"
      aria-label={`Price of ${name}: ${priceText(rates)}`}
      aria-expanded={!!draft}
      onClick={() => setDraft(draft ? null : draftOf(rates))}
    >
      {priceText(rates)}
    </Button>
  );
}

const SOURCE = {
  provider: 'From the provider.',
  manual: 'These prices are yours.',
  bundled: 'From LiteLLM.',
  unpriced: 'No price yet.',
};
/** What the prices are for, behind the info icon after where they come from. */
const ABOUT = {
  provider: 'For the estimates in Usage only.',
  manual: 'For the estimates in Usage only.',
  bundled: 'For the estimates in Usage only. Prices that you save take their place.',
  unpriced: 'For the estimates in Usage only. Input and output are necessary for an estimate.',
};

/** The form of one model's prices, while it is open. */
export function PriceForm({
  prices,
  provider,
  id,
  name,
}: Readonly<{ prices: Prices; provider: string; id: string; name: string }>) {
  const settings = useSettings();
  const { save, waits } = useRows();
  const key = idOf(provider, id);
  const [draft, setDraft] = useKept<Draft | null>(key, null);
  if (!draft) return null;
  const { source = 'unpriced', rates } =
    prices.catalog?.models.find((m) => m.provider === provider && m.model === id) ?? {};
  const saved = draftOf(rates);
  const busy = waits(key);
  const close = () => setDraft(null);
  const valid = FIELDS.every(({ key: field, required }) => {
    const n = Number(draft[field]);
    return draft[field].trim() === '' ? !required : Number.isFinite(n) && n >= 0 && n <= 1e9;
  });
  async function send(rates: TokenPrice | null) {
    const models = { ...settings.token_prices?.[provider] };
    if (rates) models[id] = rates;
    else delete models[id];
    const token_prices = { ...settings.token_prices, [provider]: models };
    if (!Object.keys(models).length) delete token_prices[provider];
    if (!(await save(key, { token_prices }))) return;
    close();
    await prices.load();
  }
  return (
    <ListItem title={null}>
      <InlineForm
        aria-label={`Prices of ${name}`}
        onCancel={() => FIELDS.every(({ key: field }) => draft[field] === saved[field]) && close()}
        onSubmit={(e) => {
          e.preventDefault();
          if (!valid || busy) return;
          void send({
            input: Number(draft.input),
            output: Number(draft.output),
            ...(draft.cache_read.trim() ? { cache_read: Number(draft.cache_read) } : {}),
            ...(draft.cache_write.trim() ? { cache_write: Number(draft.cache_write) } : {}),
          });
        }}
        actions={
          <>
            <Button type="submit" variant="primary" loading={busy} disabled={!valid}>
              Save prices
            </Button>
            <Button variant="secondary" disabled={busy} onClick={close}>
              Cancel
            </Button>
            {source === 'manual' && (
              <Button variant="secondary" disabled={busy} onClick={() => void send(null)}>
                Remove my prices
              </Button>
            )}
          </>
        }
        note="USD for 1M tokens"
      >
        <p className="flex flex-wrap items-center gap-x-1 text-caption text-muted">
          {SOURCE[source]}
          <InfoTip label="these prices">{ABOUT[source]}</InfoTip>
        </p>
        <div className="grid grid-cols-2 items-start gap-3 sm:grid-cols-4">
          {FIELDS.map(({ key: field, label, required }) => (
            <Field key={field} label={label} info={required ? undefined : 'Empty: the input price. 0 is free.'}>
              <Input
                type="number"
                min="0"
                max="1000000000"
                step="any"
                required={required}
                readOnly={busy}
                value={draft[field]}
                onChange={(e) => setDraft({ ...draft, [field]: e.target.value })}
              />
            </Field>
          ))}
        </div>
        <RowAnswer id={key} />
      </InlineForm>
    </ListItem>
  );
}

/** The models that only the records of the usage name; one without a price is where "Add prices" leads. */
export function OtherPrices({ prices, others }: Readonly<{ prices: Prices; others: Priced[] }>) {
  const { catalog, error, load } = prices;
  const wanted = useContext(PageFrameContext).at.setting === PRICES;
  const missing = others.find(unpriced);
  if (error) return <Refusal text={`Could not read the prices: ${error}`} again={() => void load()} />;
  if (!catalog || !others.length) return null;
  return (
    <ClosedLine
      key={String(wanted)}
      scrolls
      defaultOpen={wanted}
      title="Prices of models that are not in the list"
      holds={others
        .slice(0, 2)
        .map((m) => `${m.model}: ${m.rates ? priceText(m.rates) : 'no price'}`)
        .join('. ')}
    >
      <List columns dense aria-label="Prices of other models">
        {others.flatMap((m) => [
          <ListItem
            key={m.model}
            data-setting={m === missing ? PRICES : undefined}
            title={m.model}
            cells={
              <ListCell numeric width="xl">
                <PriceButton prices={prices} provider={m.provider} id={m.model} name={m.model} />
              </ListCell>
            }
          />,
          <PriceForm key={`${m.model} form`} prices={prices} provider={m.provider} id={m.model} name={m.model} />,
        ])}
      </List>
      <p className="text-caption text-muted">
        Prices from{' '}
        <Link
          href={`https://github.com/BerriAI/litellm/blob/${catalog.commit}/model_prices_and_context_window.json`}
          external
        >
          LiteLLM, {catalog.commit.slice(0, 7)}
        </Link>
      </p>
    </ClosedLine>
  );
}
