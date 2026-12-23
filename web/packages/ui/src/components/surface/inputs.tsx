// The inputs of a surface card: each writes to the card's local data model.
import { useId, type CSSProperties, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { boundPath, resolve, text } from '../../lib/surface';
import { rowClass } from '../ui/button';
import { Checkbox, Radio, RadioGroup } from '../ui/checkbox';
import { Input } from '../ui/input';
import { Segmented } from '../ui/segmented';
import { Textarea } from '../ui/textarea';
import { type Ctx, type Place, labelHidden, ariaName, type Part } from './shared';

/**
 * What a bound input says about its value under it: "Required" in `error` once a press it
 * blocks marked it empty, or "Updated by the agent" where the agent changed a value the owner
 * had edited; `aria` wires it to the input. Where the input's label is not shown either (a
 * table row), "Required" is only read: the error ring and the Button's message say it.
 */
function fieldNote(ctx: Ctx, path: string | null, id: string, labelShown: boolean) {
  const error = !!path && ctx.invalid.has(path);
  const updated = !error && !!path && ctx.updated.has(path);
  const noteId = `${id}-note`;
  return {
    aria: { 'aria-invalid': error || undefined, 'aria-describedby': error || updated ? noteId : undefined },
    note: error ? (
      <span id={noteId} className={labelShown ? 'text-caption text-error' : 'sr-only'}>
        Required
      </span>
    ) : updated ? (
      <span id={noteId} className="text-caption text-muted">
        Updated by the agent
      </span>
    ) : null,
  };
}

function Labelled({
  id,
  label,
  weight,
  place,
  note,
  children: body,
}: Readonly<{
  id: string;
  label: string;
  weight?: CSSProperties;
  place?: Place;
  note?: ReactNode;
  children: ReactNode;
}>) {
  return (
    <div style={weight} className="flex min-w-0 flex-col gap-1">
      {label && (
        <label htmlFor={id} className={labelHidden(place) ? 'sr-only' : 'text-caption text-muted'}>
          {label}
        </label>
      )}
      {body}
      {note}
    </div>
  );
}

export function SurfaceField({ ctx, c, base, weight, place, name }: Part) {
  const id = useId();
  const path = boundPath(c.value, base);
  const label = text(c.label, ctx.model, base);
  const { aria, note } = fieldNote(ctx, path, id, !!label && !labelHidden(place));
  const common = {
    id,
    value: text(c.value, ctx.model, base),
    placeholder: text(c.placeholder, ctx.model, base) || undefined,
    readOnly: !path,
    'aria-label': ariaName(label, place, name),
    ...aria,
  };
  return (
    <Labelled id={id} label={label} weight={weight} place={place} note={note}>
      {c.variant === 'longText' ? (
        <Textarea {...common} className="min-h-20" onChange={(e) => path && ctx.write(path, e.target.value)} />
      ) : (
        <Input
          {...common}
          type={c.variant === 'number' ? 'number' : c.variant === 'obscured' ? 'password' : 'text'}
          onChange={({ target }) => {
            if (!path) return;
            const value =
              c.variant === 'number' && Number.isFinite(target.valueAsNumber) ? target.valueAsNumber : target.value;
            ctx.write(path, value);
          }}
        />
      )}
    </Labelled>
  );
}

export function SurfaceSlider({ ctx, c, base, weight, place, name }: Part) {
  const id = useId();
  const path = boundPath(c.value, base);
  const label = text(c.label, ctx.model, base);
  const { aria, note } = fieldNote(ctx, path, id, !!label && !labelHidden(place));
  const min = typeof c.min === 'number' ? c.min : 0;
  const max = typeof c.max === 'number' ? c.max : 100;
  const raw = Number(resolve(c.value, ctx.model, base));
  const value = Number.isFinite(raw) ? raw : min;
  const step = typeof c.steps === 'number' && c.steps > 0 ? (max - min) / c.steps : 'any';
  return (
    <Labelled id={id} label={label} weight={weight} place={place} note={note}>
      <div className="flex items-center gap-3">
        <input
          id={id}
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={!path}
          aria-label={ariaName(label, place, name)}
          {...aria}
          className="h-8 min-w-0 flex-1 accent-accent pointer-coarse:h-11"
          onChange={(e) => path && ctx.write(path, e.target.valueAsNumber)}
        />
        <output htmlFor={id} className="w-10 shrink-0 text-right text-ui text-ink tabular-nums">
          {Number.isInteger(value) ? value : value.toFixed(2)}
        </output>
      </div>
    </Labelled>
  );
}

export function SurfaceCheck({ ctx, c, base, weight, name }: Part) {
  const id = useId();
  const path = boundPath(c.value, base);
  const label = text(c.label, ctx.model, base);
  const { aria, note } = fieldNote(ctx, path, id, !!label);
  return (
    <div style={weight} className="flex min-w-0 flex-col gap-0.5">
      <label className="flex min-h-8 cursor-pointer items-center gap-2 text-ui text-ink pointer-coarse:min-h-11">
        <Checkbox
          checked={!!resolve(c.value, ctx.model, base)}
          disabled={!path}
          aria-label={label ? undefined : name || undefined}
          {...aria}
          onCheckedChange={(on) => path && ctx.write(path, on)}
        />
        <span className="min-w-0">{label}</span>
      </label>
      {note}
    </div>
  );
}

export function SurfaceChoice({ ctx, c, base, weight, place, name }: Part) {
  const id = useId();
  const path = boundPath(c.value, base);
  const raw = resolve(c.value, ctx.model, base);
  const chosen = Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' ? [raw] : [];
  const options = (Array.isArray(c.options) ? c.options : []).map((o: { label?: unknown; value?: unknown }) => ({
    value: String(o?.value ?? ''),
    label: text(o?.label, ctx.model, base),
  }));
  const label = text(c.label, ctx.model, base);
  // An unlabelled picker is named by its row's words, so six of them in a list are not six "Choice"s.
  const named = ariaName(label, place, name) ?? (label ? undefined : 'Choice');
  const { aria, note } = fieldNote(ctx, path, id, !!label && !labelHidden(place));
  const multiple = c.variant === 'multipleSelection';
  const choose = (v: string[]) => path && ctx.write(path, v);
  if (!multiple && options.length <= 5) {
    return (
      <div style={weight} className="flex min-w-0 flex-col gap-1">
        {label && (
          <span id={id} className={labelHidden(place) ? 'sr-only' : 'text-caption text-muted'}>
            {label}
          </span>
        )}
        {/* Sized to its segments' words, never stretched across the card. With nothing chosen yet (or a value no segment has) the thumb hides, so no segment reads as picked. */}
        <Segmented
          aria-labelledby={label && !named ? id : undefined}
          aria-label={named}
          aria-invalid={aria['aria-invalid']}
          aria-describedby={aria['aria-describedby']}
          value={chosen[0] ?? ''}
          disabled={!path}
          items={options}
          onValueChange={(v) => choose([v])}
          className={cn(
            'max-w-full min-w-48 self-start',
            !options.some((o) => o.value === chosen[0]) && '[&>span:first-child]:opacity-0',
            aria['aria-invalid'] && 'shadow-[inset_0_0_0_1px_var(--color-error)]',
          )}
        />
        {note}
      </div>
    );
  }
  const group = {
    style: weight,
    className: 'flex min-w-0 flex-col gap-0.5',
    'aria-label': named,
    'aria-describedby': aria['aria-describedby'],
  };
  const rows = (
    <>
      {label && <legend className={labelHidden(place) ? 'sr-only' : 'mb-1 text-caption text-muted'}>{label}</legend>}
      {options.map((o) => {
        const on = chosen.includes(o.value);
        return (
          <label
            key={o.value}
            data-selected={on || undefined}
            data-disabled={!path || undefined}
            className={cn(
              rowClass,
              'min-h-8 cursor-pointer py-0 pointer-coarse:min-h-11 data-disabled:pointer-events-none',
            )}
          >
            {multiple ? (
              <Checkbox
                name={id}
                checked={on}
                disabled={!path}
                onCheckedChange={() => choose(on ? chosen.filter((x) => x !== o.value) : [...chosen, o.value])}
                aria-invalid={aria['aria-invalid']}
              />
            ) : (
              <Radio value={o.value} aria-invalid={aria['aria-invalid']} />
            )}
            <span className="min-w-0 flex-1">{o.label}</span>
          </label>
        );
      })}
      {note}
    </>
  );
  // Base UI controls ignore a fieldset's `disabled`, so the checkboxes and the radio group take it too. The group keeps a fieldset's role.
  if (multiple)
    return (
      <fieldset {...group} disabled={!path}>
        {rows}
      </fieldset>
    );
  return (
    <RadioGroup
      render={<fieldset disabled={!path} />}
      role="group"
      name={id}
      value={chosen[0] ?? ''}
      disabled={!path}
      onValueChange={(v) => choose([v as string])}
      {...group}
    >
      {rows}
    </RadioGroup>
  );
}

export function SurfaceDateTime({ ctx, c, base, weight, place, name }: Part) {
  const id = useId();
  const path = boundPath(c.value, base);
  const label = text(c.label, ctx.model, base);
  const { aria, note } = fieldNote(ctx, path, id, !!label && !labelHidden(place));
  const date = c.enableDate === true;
  const clock = c.enableTime === true;
  const type = date && clock ? 'datetime-local' : clock ? 'time' : 'date';
  // shortcut: datetime-local shows no zone or seconds, so a stored "…T14:30:00Z" shows its first 16 characters; convert zones if agents send them.
  const shown = (s: string) => (type === 'datetime-local' ? s.slice(0, 16) : s);
  return (
    <Labelled id={id} label={label} weight={weight} place={place} note={note}>
      <Input
        id={id}
        aria-label={ariaName(label, place, name)}
        {...aria}
        type={type}
        value={shown(text(c.value, ctx.model, base))}
        min={shown(text(c.min, ctx.model, base)) || undefined}
        max={shown(text(c.max, ctx.model, base)) || undefined}
        readOnly={!path}
        className="w-auto min-w-44 self-start"
        onChange={(e) => path && ctx.write(path, e.target.value)}
      />
    </Labelled>
  );
}
