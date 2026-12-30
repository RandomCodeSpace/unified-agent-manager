import { MenuContent, MenuItem, StopTrack } from '@nodaic/ui';
import { RotateCcw } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { effortLabel } from '../../lib/composer';
import { formatCount } from '../../lib/cost';
import { effortStops } from '../../lib/models';
import { Segmented } from '../ui/segmented';
import { contextReason, sizeWords } from './shared';
import type { NextSettings } from './useNextSettings';

/**
 * How hard the model works and how much it reads, under the list of models: the effort on a track, and the context
 * size where the model has a choice. Neither closes the menu. Nothing at all for a model with neither.
 */
export function ModelSettings({
  settings: { selection, selectedModel },
  contextSizes,
  busy,
  onEffort,
  onContextSize,
}: Readonly<{
  settings: NextSettings;
  /** The provider takes a context size. */
  contextSizes: boolean;
  busy: boolean;
  onEffort: (effort: string) => void;
  onContextSize: (size: string) => void;
}>) {
  const stops = effortStops(selectedModel);
  const { effort, context_size: size } = selection;
  // A model with one size has nothing to choose here.
  const sizes = contextReason(selectedModel, contextSizes) ? [] : (selectedModel?.context_sizes ?? []);
  // The arrow keys choose as they go: a choice made while a save runs shows at once and goes out after it.
  const [picked, setPicked] = useState<string>();
  const shownEffort = busy ? (picked ?? effort) : effort;
  const queued = useRef(false);
  useEffect(() => {
    if (busy || !queued.current) return;
    queued.current = false;
    if (picked !== undefined && picked !== effort) onEffort(picked);
  }, [busy, picked, effort, onEffort]);
  if (!stops.length && !effort && !sizes.length) return null;
  return (
    <>
      {/* A level removed from a custom model can still be reset. */}
      {!stops.length && effort && (
        <MenuItem icon={<RotateCcw />} hint={effortLabel(effort)} disabled={busy} onClick={() => onEffort('')}>
          Default effort
        </MenuItem>
      )}
      {stops.length > 0 && (
        <StopTrack
          label="Effort"
          value={shownEffort}
          names="title"
          emptyText="Default"
          ends={stops.length > 1 ? ['Faster', 'More thorough'] : undefined}
          onValueChange={(next) => {
            setPicked(next);
            if (busy) queued.current = true;
            else onEffort(next);
          }}
          options={stops.map((s) => ({
            value: s.effort,
            label: effortLabel(s.effort),
            disabled: !!s.reason,
            reason: s.reason,
          }))}
          action={
            effort
              ? {
                  label: 'Default',
                  'aria-label': 'Default effort',
                  icon: <RotateCcw />,
                  disabled: busy,
                  onClick: () => {
                    setPicked(undefined);
                    onEffort('');
                  },
                }
              : undefined
          }
        />
      )}
      {sizes.length > 0 && (
        <>
          <MenuContent
            label="Context size"
            labelPlace={sizes.length === 2 && sizes.some((s) => s.id === 'default') ? 'beside' : 'above'}
          >
            <Segmented
              aria-label="Context size"
              value={size}
              disabled={busy}
              onValueChange={onContextSize}
              items={[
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
              ]}
            />
          </MenuContent>
          {size === 'long_context' && <p className="mx-2 mt-1 text-caption text-muted">Long context may cost more.</p>}
        </>
      )}
    </>
  );
}
