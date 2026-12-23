import { Radio } from '@base-ui/react/radio';
import { RadioGroup } from '@base-ui/react/radio-group';
import { RotateCcw } from 'lucide-react';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from 'react';
import { cn } from '../../lib/cn';
import { effortLabel } from '../../lib/composer';
import { formatCount } from '../../lib/cost';
import { effortStops, type EffortStop } from '../../lib/models';
import { Button, corner } from '../ui/button';
import { Menu } from '../ui/menu';
import { Segmented } from '../ui/segmented';
import { contextReason, sizeWords } from './shared';
import type { NextSettings } from './useNextSettings';

/** Where the settings stand: under the model menu's list, or under the list of the phone's sheet. */
export type ModelSettingsPlace = 'menu' | 'sheet';

interface GroupProps {
  ref?: Ref<HTMLDivElement>;
  value: string;
  onValueChange: (value: unknown) => void;
  readOnly?: boolean;
  className?: string;
  'aria-label': string;
  onKeyDown?: (e: KeyboardEvent<HTMLElement>) => void;
  children: ReactNode;
}
interface StopProps {
  value: string;
  disabled?: boolean;
  className?: string;
  'aria-label'?: string;
  'aria-describedby'?: string;
  onFocus?: () => void;
  onBlur?: () => void;
  children?: ReactNode;
}
/** The one radio group of both places: a menu holds only menu items, a sheet plain radios. */
const RADIOS = {
  menu: { Group: Menu.RadioGroup, Stop: Menu.RadioStop },
  sheet: { Group: RadioGroup, Stop: Radio.Root },
} as unknown as Record<ModelSettingsPlace, { Group: ComponentType<GroupProps>; Stop: ComponentType<StopProps> }>;

const LINE = 'flex min-h-[30px] items-center gap-2 text-ui pointer-coarse:min-h-11';

/**
 * How hard the model works and how much it reads, under the list of models: the effort on a track, and the context
 * size where the model has a choice. Neither closes the menu. Nothing at all for a model with neither.
 */
export function ModelSettings({
  place,
  settings: { selection, selectedModel },
  contextSizes,
  busy,
  onEffort,
  onContextSize,
}: Readonly<{
  place: ModelSettingsPlace;
  settings: NextSettings;
  /** The provider takes a context size. */
  contextSizes: boolean;
  busy: boolean;
  onEffort: (effort: string) => void;
  onContextSize: (size: string) => void;
}>) {
  const stops = effortStops(selectedModel);
  // A level removed from a custom model can still be reset to Default.
  const effort = stops.length > 0 || !!selection.effort;
  // A model with one size has nothing to choose here.
  const sizes = contextReason(selectedModel, contextSizes) ? [] : (selectedModel?.context_sizes ?? []);
  if (!effort && !sizes.length) return null;
  return (
    <div className="flex shrink-0 flex-col">
      {place === 'menu' ? <Menu.Separator /> : <div aria-hidden="true" className="fade-rule mb-1" />}
      <div className={place === 'menu' ? 'px-2 pb-1' : 'px-4 pb-3'}>
        {effort && <Effort place={place} stops={stops} value={selection.effort} busy={busy} onChoose={onEffort} />}
        {sizes.length > 0 && (
          <ContextSize
            place={place}
            sizes={sizes}
            value={selection.context_size}
            busy={busy}
            onChoose={onContextSize}
          />
        )}
      </div>
    </div>
  );
}

function Effort({
  place,
  stops,
  value,
  busy,
  onChoose,
}: Readonly<{
  place: ModelSettingsPlace;
  stops: EffortStop[];
  value: string;
  busy: boolean;
  onChoose: (effort: string) => void;
}>) {
  const id = useId();
  const group = useRef<HTMLDivElement>(null);
  // The stop under the pointer or the focus is named under the track, since the line above keeps the chosen one.
  const [pointed, setPointed] = useState('');
  const { Group, Stop } = RADIOS[place];
  const chosen = stops.findIndex((s) => s.effort === value);
  const refused = stops.filter((s) => s.reason);
  // The action leaves with the choice it took back, and the focus with it: it goes on from the first stop that can be chosen.
  const wasReset = useRef(false);
  const first = stops.findIndex((s) => !s.reason);
  useEffect(() => {
    if (value || !wasReset.current) return;
    wasReset.current = false;
    group.current?.querySelectorAll<HTMLElement>('[role]')[first]?.focus();
  }, [value, first]);
  function reset() {
    wasReset.current = true;
    onChoose('');
  }
  const back = (
    <>
      <RotateCcw aria-hidden="true" className="!size-3" />
      Default
    </>
  );
  /** In a menu the arrows go from row to row; on the track left and right go from stop to stop. */
  function onKeyDown(e: KeyboardEvent<HTMLElement>) {
    if (place !== 'menu' || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    const next = all[all.indexOf(document.activeElement as HTMLElement) + (e.key === 'ArrowRight' ? 1 : -1)];
    e.preventDefault();
    e.stopPropagation();
    next?.focus();
  }
  return (
    <>
      <div className={LINE}>
        <span className="flex-1 text-body">Effort</span>
        {value &&
          (place === 'menu' ? (
            <Menu.Item
              closeOnClick={false}
              disabled={busy}
              aria-label="Default effort"
              className="min-h-6 w-auto gap-1 px-1.5 py-0 text-caption text-accent data-highlighted:text-accent pointer-coarse:min-w-11 [&_svg]:text-accent data-highlighted:[&_svg]:text-accent"
              onClick={reset}
            >
              {back}
            </Menu.Item>
          ) : (
            <Button size="sm" variant="subtle" aria-label="Default effort" className="text-accent" onClick={reset}>
              {back}
            </Button>
          ))}
        <span className={value ? 'text-ink' : 'text-muted'}>{effortLabel(value)}</span>
      </div>
      {stops.length > 0 && (
        <Group
          ref={group}
          aria-label="Effort"
          value={value}
          onValueChange={(v) => !busy && onChoose(v as string)}
          {...(place === 'sheet' && { readOnly: busy })}
          onKeyDown={onKeyDown}
          className="relative flex"
        >
          {/* The track from end to end, filled up to the chosen stop. */}
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 overflow-hidden rounded-full bg-fill-strong forced-colors:bg-[GrayText]"
          >
            <span
              className="absolute inset-0 origin-left bg-accent-fill transition-transform duration-150 ease-app forced-colors:bg-[Highlight]"
              style={{ transform: `scaleX(${(chosen + 0.5) / stops.length})`, opacity: chosen < 0 ? 0 : 1 }}
            />
          </span>
          {stops.map((s, i) => (
            <Stop
              key={s.effort}
              value={s.effort}
              disabled={!!s.reason || (place === 'menu' && busy)}
              aria-label={effortLabel(s.effort)}
              aria-describedby={s.reason ? `${id}-${s.effort}` : undefined}
              onFocus={() => setPointed(effortLabel(s.effort))}
              onBlur={() => setPointed('')}
              className={cn(
                "group/stop relative flex h-7 flex-1 cursor-default items-center justify-center before:absolute before:size-6 before:rounded-full before:content-[''] hover:before:bg-fill data-highlighted:before:bg-fill-strong focus-visible:-outline-offset-2 pointer-coarse:h-11",
                corner.sm,
              )}
            >
              <span
                className={cn(
                  'relative rounded-full',
                  i === chosen
                    ? 'size-3.5 bg-accent-fill shadow-thumb forced-colors:bg-[Highlight]'
                    : s.reason
                      ? 'size-2 border border-faint bg-float'
                      : i < chosen
                        ? 'size-2 bg-accent-fill forced-colors:bg-[Highlight]'
                        : 'size-2 bg-faint forced-colors:bg-[ButtonText]',
                )}
              />
            </Stop>
          ))}
        </Group>
      )}
      {stops.length > 1 && (
        <div aria-hidden="true" className="flex justify-between gap-2 pb-1 text-caption text-muted">
          <span>Faster</span>
          <span className="min-w-0 truncate text-body">{pointed}</span>
          <span>More thorough</span>
        </div>
      )}
      {refused.map((s) => (
        <p key={s.effort} id={`${id}-${s.effort}`} className="pb-1 text-caption text-muted">
          {effortLabel(s.effort)}: {s.reason}
        </p>
      ))}
    </>
  );
}

function ContextSize({
  place,
  sizes,
  value,
  busy,
  onChoose,
}: Readonly<{
  place: ModelSettingsPlace;
  sizes: { id: string; tokens: number }[];
  value: string;
  busy: boolean;
  onChoose: (size: string) => void;
}>) {
  const items = [
    ...(sizes.some((s) => s.id === 'default') ? [] : [{ value: 'default', label: 'Default' as ReactNode }]),
    ...sizes.map((s) => ({
      value: s.id,
      label: (
        <>
          {formatCount(s.tokens)}
          <span className="sr-only"> tokens, {sizeWords(s.id).toLowerCase()}</span>
        </>
      ),
    })),
  ];
  return (
    <>
      <div className={LINE}>
        <span className="flex-1 text-body">Context size</span>
        {place === 'sheet' ? (
          <Segmented aria-label="Context size" value={value} items={items} disabled={busy} onValueChange={onChoose} />
        ) : (
          <Menu.RadioGroup
            aria-label="Context size"
            value={value}
            onValueChange={(v) => onChoose(v as string)}
            className={cn('flex h-7 shrink-0 bg-fill p-0.5 shadow-well forced-edge pointer-coarse:h-11', corner.sm)}
          >
            {items.map((s) => (
              <Menu.RadioStop
                key={s.value}
                value={s.value}
                disabled={busy}
                className={cn(
                  'flex min-w-11 cursor-default items-center justify-center px-2.5 text-caption font-medium text-muted hover:text-ink data-highlighted:text-ink data-checked:bg-raised data-checked:text-ink data-checked:shadow-thumb focus-visible:-outline-offset-2 in-data-[theme=dark]:data-checked:bg-fill-press data-checked:forced-chosen',
                  corner.xs,
                )}
              >
                {s.label}
              </Menu.RadioStop>
            ))}
          </Menu.RadioGroup>
        )}
      </div>
      {value === 'long_context' && <p className="text-caption text-muted">Long context may cost more.</p>}
    </>
  );
}
