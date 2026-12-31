import { RadioGroup } from '@nodaic/ui';
import { PROVIDER_STYLE, type OutputStyle, type Settings } from '../api';
import { cn } from '../lib/cn';
import type { SelectOption } from './ui/select';

export const PROVIDER_LABEL = "Copilot's own";

export const firstLine = (text: string) => text.split('\n', 1)[0];

/** The styles on offer: the built-in ones (from meta) first, then the owner's library. */
const offered = (settings: Settings, builtin: readonly OutputStyle[]) => [
  ...builtin,
  ...(settings.output_styles ?? []),
];

/** Select items for a Project's choice: the default (named), the provider's own, then the styles on offer. A name no longer offered stays, marked. */
export function styleItems(settings: Settings, chosen: string, builtin: readonly OutputStyle[] = []): SelectOption[] {
  const lib = offered(settings, builtin);
  return [
    { value: '', label: `Default (${settings.output_style || PROVIDER_LABEL})` },
    { value: PROVIDER_STYLE, label: PROVIDER_LABEL },
    ...(chosen && chosen !== PROVIDER_STYLE && !lib.some((s) => s.name === chosen)
      ? [{ value: chosen, label: `${chosen} (not in the library)`, disabled: true }]
      : []),
    ...lib.map((s) => ({ value: s.name, label: s.name, description: firstLine(s.text) })),
  ];
}

export interface ChoiceRow {
  id: string;
  name: string;
  description?: string;
  disabled?: boolean;
}

export function ChoiceRadioGroup({
  label,
  value,
  disabled,
  rows,
  clampDescription,
  onChange,
}: Readonly<{
  label: string;
  value: string;
  disabled: boolean;
  rows: ChoiceRow[];
  clampDescription?: boolean;
  onChange: (next: string) => void;
}>) {
  return (
    <RadioGroup
      aria-label={label}
      value={value}
      disabled={disabled}
      onValueChange={(v) => v !== value && onChange(v)}
      className="gap-1"
      options={rows.map((r) => ({
        value: r.id,
        disabled: r.disabled,
        label: (
          <span className="flex min-w-0 flex-col">
            <span>{r.name} </span>
            {r.description && (
              <span className={cn('text-caption text-muted', clampDescription && 'line-clamp-2')}>{r.description}</span>
            )}
          </span>
        ),
      }))}
    />
  );
}

/**
 * A Thread's output style, as the Tools panel's Style tab: picked before the first message (its Project's,
 * else the default, unless the owner picks one here), then fixed for the Thread's life.
 */
export function StyleChoices({
  settings,
  builtin = [],
  chosen,
  reason,
  onChange,
}: Readonly<{
  settings: Settings;
  builtin?: readonly OutputStyle[];
  chosen: string;
  reason?: string;
  onChange: (style: string) => void;
}>) {
  const lib = offered(settings, builtin);
  const missing = chosen && chosen !== PROVIDER_STYLE && !lib.some((s) => s.name === chosen);
  const rows = [
    {
      id: '',
      name: 'Project or default',
      description: `The Project's style, else the default (${settings.output_style || PROVIDER_LABEL}).`,
      disabled: false,
    },
    { id: PROVIDER_STYLE, name: PROVIDER_LABEL, description: '', disabled: false },
    ...(missing
      ? [
          {
            id: chosen,
            name: chosen,
            description: `No longer in the library: ${PROVIDER_LABEL} applies.`,
            disabled: true,
          },
        ]
      : []),
    ...lib.map((s) => ({ id: s.name, name: s.name, description: firstLine(s.text), disabled: false })),
  ];
  return (
    <div className="flex flex-col gap-1.5">
      <ChoiceRadioGroup
        label="Output style"
        value={chosen}
        disabled={!!reason}
        rows={rows}
        clampDescription
        onChange={onChange}
      />
      <p className="text-caption text-muted">
        {reason ?? 'Fixed when the thread starts. The Project default is in Edit project.'}
      </p>
    </div>
  );
}
