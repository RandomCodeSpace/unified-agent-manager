import { MousePointerClick } from 'lucide-react';
import { Fragment } from 'react';
import { actionLabel, useKnownSurface, type SurfaceActionLine } from '../lib/surface';

const shown = (v: unknown): string =>
  Array.isArray(v)
    ? v.map(shown).join(', ')
    : v && typeof v === 'object'
      ? JSON.stringify(v)
      : v === null || v === undefined || v === ''
        ? '—'
        : String(v);

/**
 * A user message a card's Button sent (`[uam_surface action] {…}`, the line the model reads):
 * "Pressed <button> · <card>", named from the card when this view loaded it and from the
 * action's name otherwise, then each value sent under the label of the field that asked for it,
 * so the answer stays readable after the agent changes or removes the card.
 */
export function SurfaceActionChip({ action, sessionId }: Readonly<{ action: SurfaceActionLine; sessionId?: string }>) {
  const { button, card } = actionLabel(action, useKnownSurface(sessionId, action.surfaceId));
  const values = Object.entries(action.context);
  const name = `You: Pressed ${button}${card ? ` · ${card}` : ''}`;
  return (
    <div
      role="group"
      aria-label={name}
      className="flex max-w-full min-w-0 flex-col gap-1 rounded-lg bg-bubble px-3.5 py-1.5 text-chat text-ink"
    >
      <p className="flex min-w-0 items-center gap-2">
        <MousePointerClick aria-hidden="true" className="size-3.5 shrink-0 text-muted" />
        <span className="min-w-0 truncate" title={card ? `${button} · ${card}` : button}>
          <span className="sr-only">You: </span>Pressed <span className="font-medium">{button}</span>
          {card && <span className="text-muted"> · {card}</span>}
        </span>
      </p>
      {values.length > 0 && (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 pl-5.5 text-caption tabular-nums">
          {values.map(([key, value]) => (
            <Fragment key={key}>
              <dt className="text-muted">{action.fields[key] ?? key}</dt>
              <dd className="line-clamp-3 [overflow-wrap:anywhere] whitespace-pre-wrap text-ink" title={shown(value)}>
                {shown(value)}
              </dd>
            </Fragment>
          ))}
        </dl>
      )}
    </div>
  );
}
