// The tree of a surface card: each component, and the layouts that draw their children through it.
import { createContext, memo, useContext, useState, type CSSProperties, type ReactNode } from 'react';
import type { SurfaceComponent } from '../../api';
import { cn } from '../../lib/cn';
import { children, get, isHeading, leadTitle, MAX_DEPTH, resolve, rowName, stableKey, text } from '../../lib/surface';
import { ConnectedSurfaceList } from '../ConnectedSurfaceList';
import { Button } from '../ui/button';
import { Chip } from '../ui/chip';
import { Dialog } from '../ui/dialog';
import { Meter } from '../ui/meter';
import { Segmented } from '../ui/segmented';
import { type Ctx, instance, type Place, INPUTS, type Part } from './shared';
import { repeats, SurfaceImage } from './media';
import { TONE, ICONS, SVG_PATH } from './signs';
import { SurfaceField, SurfaceSlider, SurfaceCheck, SurfaceChoice, SurfaceDateTime } from './inputs';

const JUSTIFY: Record<string, string> = {
  start: 'justify-start',
  center: 'justify-center',
  end: 'justify-end',
  spaceBetween: 'justify-between',
  spaceAround: 'justify-around',
  spaceEvenly: 'justify-evenly',
  stretch: '[&>*]:flex-1',
};
const SPREAD = new Set(['spaceBetween', 'spaceAround', 'spaceEvenly']);
const ALIGN: Record<string, string> = {
  start: 'items-start',
  center: 'items-center',
  end: 'items-end',
  stretch: 'items-stretch',
};

const CONTROLS = new Set([...INPUTS, 'Button', 'Modal', 'CheckBox']);

const MEDIA = new Set(['Image', 'Video', 'AudioPlayer']);
const LABELLED = new Set([...MEDIA, 'Row']);
/** Words that name what follows rather than say something: short, one line, no sentence stop. */
const isLabel = (words: string) => words.length <= 40 && !words.includes('\n') && !/[.:;?!]$/.test(words);

/** A Button's look: its variant, and its label (a Text child in the button's own colour; any other child draws as itself). */
function buttonLook(ctx: Ctx, c: SurfaceComponent, base: string, depth: number) {
  const variant = c.variant === 'primary' ? 'primary' : c.variant === 'borderless' ? 'ghost' : 'secondary';
  const label = typeof c.child === 'string' ? ctx.byId.get(c.child) : undefined;
  return {
    variant,
    label:
      label?.component === 'Text' ? (
        text(label.text, ctx.model, base)
      ) : label ? (
        <Node ctx={ctx} id={label.id} base={base} depth={depth + 1} />
      ) : (
        'Send'
      ),
  } as const;
}

/** Short enough to sit in a packed row: icons, chips, buttons, a few words, or a group of only those. */
function compact(ctx: Ctx, c: SurfaceComponent | undefined, base: string, depth = 0): boolean {
  if (!c || depth > 2) return false;
  if (c.component === 'Text') return !isHeading(c) && text(c.text, ctx.model, base).length <= 32;
  if (c.component === 'Row' || c.component === 'Column')
    return (
      Array.isArray(c.children) && c.children.every((id) => compact(ctx, ctx.byId.get(String(id)), base, depth + 1))
    );
  return ['Icon', 'Button', 'Modal', 'Status', 'CheckBox'].includes(c.component);
}

/** A control small enough to end a table row: a CheckBox, a Button, or a single choice of up to five segments. */
const compactControl = (c: SurfaceComponent | undefined) =>
  c?.component === 'CheckBox' ||
  c?.component === 'Button' ||
  (c?.component === 'ChoicePicker' &&
    c.variant !== 'multipleSelection' &&
    Array.isArray(c.options) &&
    c.options.length <= 5);

/**
 * Template rows that read as a table, as each row's cells: a Row per item, or a Column per item
 * holding a Status or a Progress, a cell per child; or a Column per item of lines of text over
 * one compact control, the text one cell and the control the trailing one, so the controls line
 * up down the card instead of stretching under each item.
 */
function tableCells(ctx: Ctx, spec: unknown): string[][] | null {
  const id =
    spec && typeof spec === 'object' && !Array.isArray(spec)
      ? (spec as { componentId?: unknown }).componentId
      : undefined;
  const item = typeof id === 'string' ? ctx.byId.get(id) : undefined;
  if (!item || !Array.isArray(item.children) || item.children.length < 2) return null;
  const ids = item.children.filter((k): k is string => typeof k === 'string');
  const specs = ids.map((k) => ctx.byId.get(k));
  if (
    item.component === 'Row' ||
    (item.component === 'Column' && specs.some((k) => k?.component === 'Status' || k?.component === 'Progress'))
  )
    return ids.map((k) => [k]);
  const words = specs.slice(0, -1);
  return item.component === 'Column' &&
    words.every((k) => k?.component === 'Text' && !isHeading(k)) &&
    compactControl(specs.at(-1))
    ? [ids.slice(0, -1), ids.slice(-1)]
    : null;
}

type NodeProps = Readonly<{
  ctx: Ctx;
  id: string;
  base: string;
  depth: number;
  place?: Place;
  /** The row's words, naming an input that has no label. */ name?: string;
}>;

/** The part of the model a component's drawing depends on; a node redraws only when it changes, so a keystroke redraws its own row, not the card. */
const scope = (p: NodeProps) => {
  const r = p.ctx.reads(p.id);
  return r === 'none' ? null : r === 'absolute' ? p.ctx.model : get(p.ctx.model, p.base);
};

export const Node = memo(
  function Node({ ctx, id, base, depth, place, name }: NodeProps): ReactNode {
    const c = ctx.byId.get(id);
    // A cycle or a runaway tree draws nothing past this depth.
    if (!c || depth > MAX_DEPTH) return null;
    const { model } = ctx;
    // A weighted child shares the row by its weight, and wraps to its own line once the row is narrower than 8rem a child.
    const weight =
      place !== 'cell' && typeof c.weight === 'number'
        ? ({ flexGrow: c.weight, flexBasis: 0, minWidth: '8rem' } as CSSProperties)
        : undefined;
    switch (c.component) {
      case 'Text': {
        const value = text(c.text, model, base);
        if (!value) return null;
        const title = isHeading(c) || c.id === ctx.title;
        return (
          <p
            style={weight}
            className={cn(
              'min-w-0 [overflow-wrap:anywhere] whitespace-pre-wrap',
              title ? 'text-title text-ink' : c.variant === 'caption' ? 'text-caption text-muted' : 'text-ui text-body',
              place === 'tight' && '-mt-2',
              place === 'label' && '-mb-2',
              place === 'beside' && 'flex-1 basis-48',
            )}
          >
            {value}
          </p>
        );
      }
      case 'Row': {
        const list = children(c.children, model, base);
        const specs = list.map((k) => ctx.byId.get(k.id));
        const kinds = specs.map((k) => String(k?.component));
        // A row of only buttons starts at the start: uam's own prompts end theirs at the right, and a card must not look like one.
        const buttons = kinds.length > 0 && kinds.every((k) => k === 'Button' || k === 'Modal');
        // Short items pack to the start with the house gap: spreading three icons to the card's edges reads as a layout bug, not a design.
        // Two items, or words with a control, keep the spread the agent asked for.
        // Weights on such items spread them as surely as `justify` does, so they pack too.
        const mixed = kinds.includes('Text') && kinds.some((k) => CONTROLS.has(k));
        const spread = SPREAD.has(String(c.justify)) || specs.some((k) => typeof k?.weight === 'number');
        const packed =
          buttons || (spread && list.length !== 2 && !mixed && specs.every((k, i) => compact(ctx, k, list[i].base)));
        const beside = kinds.includes('Text') && kinds.some((k) => INPUTS.has(k));
        const row = (Array.isArray(c.children) ? rowName(ctx.byId, model, c.children, base) : '') || name;
        // An icon and its words read as one label.
        const gap = specs.some((k) => k?.component === 'Icon') ? 'gap-x-2' : 'gap-x-4';
        return (
          <div
            style={weight}
            className={cn(
              'flex min-w-0 flex-row flex-wrap gap-y-2',
              gap,
              packed ? undefined : JUSTIFY[String(c.justify)],
              ALIGN[String(c.align ?? 'center')],
            )}
          >
            {list.map((k) => (
              <Node
                key={k.key}
                ctx={ctx}
                id={k.id}
                base={k.base}
                depth={depth + 1}
                place={beside ? 'beside' : packed ? 'cell' : undefined}
                name={row}
              />
            ))}
          </div>
        );
      }
      case 'Column': {
        const cells = tableCells(ctx, c.children);
        if (cells)
          return <TableRows ctx={ctx} spec={c.children} cells={cells} base={base} depth={depth} weight={weight} />;
        const list = children(c.children, model, base);
        const specs = list.map((k) => ctx.byId.get(k.id));
        const tight = specs.every((k, i) => compact(ctx, k, list[i].base));
        // Each template item is a row: its own words name its unlabelled inputs, however deep they sit.
        const template = !Array.isArray(c.children);
        return (
          <div
            style={weight}
            className={cn('flex min-w-0 flex-col', tight ? 'gap-1' : 'gap-3', ALIGN[String(c.align ?? 'stretch')])}
          >
            {list.map((k, i) => {
              const own = specs[i];
              const before =
                specs[i - 1]?.component === 'Text' ? text(specs[i - 1]!.text, model, list[i - 1].base) : '';
              // A short caption over media or a row names it and hugs it; any other caption hugs the line of text above it (a title's subtitle, a name's path).
              const label =
                !tight &&
                own?.variant === 'caption' &&
                LABELLED.has(String(specs[i + 1]?.component)) &&
                isLabel(text(own.text, model, k.base));
              const caption = !tight && !label && i > 0 && own?.variant === 'caption' && !!before;
              // Media take the caption above them as their name; elsewhere the row's words pass through.
              const named = template
                ? rowName(ctx.byId, model, [k.id], k.base) || name
                : MEDIA.has(String(own?.component)) && before
                  ? before
                  : name;
              return (
                <Node
                  key={k.key}
                  ctx={ctx}
                  id={k.id}
                  base={k.base}
                  depth={depth + 1}
                  place={label ? 'label' : caption ? 'tight' : undefined}
                  name={named}
                />
              );
            })}
          </div>
        );
      }
      case 'List': {
        const cells = c.direction === 'horizontal' ? null : tableCells(ctx, c.children);
        const authored = cells ? (
          <TableRows ctx={ctx} spec={c.children} cells={cells} base={base} depth={depth} weight={weight} />
        ) : (
          <div
            style={weight}
            role="list"
            className={cn(
              'flex min-w-0',
              c.direction === 'horizontal' ? 'flex-row gap-4 overflow-x-auto' : 'flex-col gap-3',
              ALIGN[String(c.align)],
            )}
          >
            {children(c.children, model, base).map((k) => (
              <div key={k.key} role="listitem" className="min-w-0">
                <Node
                  ctx={ctx}
                  id={k.id}
                  base={k.base}
                  depth={depth + 1}
                  name={(Array.isArray(c.children) ? '' : rowName(ctx.byId, model, [k.id], k.base)) || name}
                />
              </div>
            ))}
          </div>
        );
        // A list the agent opted in with `uam_view` outside a template uses an absolute path.
        const connected = base ? undefined : ctx.connected.get(c.id);
        return connected ? (
          <ConnectedSurfaceList data={connected} sessionId={ctx.sessionId} callId={ctx.callId} authored={authored} />
        ) : (
          authored
        );
      }
      case 'Card':
        return <SurfaceGroup ctx={ctx} c={c} base={base} depth={depth} weight={weight} name={name} />;
      case 'Divider':
        return c.axis === 'vertical' ? (
          <span aria-hidden="true" className="w-px self-stretch fade-rule-y" />
        ) : (
          <div role="separator" className="fade-rule" />
        );
      case 'Tabs':
        return <SurfaceTabs ctx={ctx} c={c} base={base} depth={depth} />;
      case 'Button': {
        const { variant, label } = buttonLook(ctx, c, base, depth);
        const key = instance(c.id, stableKey(model, base));
        const blocked = ctx.blocked.get(key);
        return (
          <span style={weight} className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
            <Button
              variant={variant}
              disabled={!!ctx.sending && ctx.sending !== key}
              loading={ctx.sending === key}
              onClick={() => ctx.act(c, base)}
            >
              {label}
            </Button>
            {blocked ? (
              <span role="alert" className="text-caption text-error">
                {blocked}
              </span>
            ) : (
              ctx.sent === key &&
              !ctx.sending && (
                <span role="status" className="text-caption text-muted">
                  Sent to the agent
                </span>
              )
            )}
          </span>
        );
      }
      case 'CheckBox':
        return <SurfaceCheck ctx={ctx} c={c} base={base} weight={weight} name={name} />;
      case 'TextField':
        return <SurfaceField ctx={ctx} c={c} base={base} weight={weight} place={place} name={name} />;
      case 'Slider':
        return <SurfaceSlider ctx={ctx} c={c} base={base} weight={weight} place={place} name={name} />;
      case 'ChoicePicker':
        return <SurfaceChoice ctx={ctx} c={c} base={base} weight={weight} place={place} name={name} />;
      case 'Status': {
        const tone = TONE[String(resolve(c.tone, model, base)) as keyof typeof TONE] ?? TONE.neutral;
        const Icon = tone.Icon;
        return (
          <Chip style={weight} tone={tone.chip} className="px-0">
            {Icon ? (
              <Icon aria-hidden="true" className="size-3.5" />
            ) : (
              <span aria-hidden="true" className="mx-1 size-1.5 rounded-full bg-accent" />
            )}
            {text(c.label, model, base)}
          </Chip>
        );
      }
      case 'Progress': {
        const raw = resolve(c.value, model, base);
        // No value is not zero: a skipped or not yet reported job shows an empty track and a dash, never 0%.
        const value = typeof raw === 'number' || (typeof raw === 'string' && raw.trim()) ? Number(raw) : NaN;
        const known = Number.isFinite(value);
        const top = Number(resolve(c.max, model, base));
        const max = top > 0 ? top : 100;
        const own = text(c.label, model, base).trim();
        // The component's own name is no label: the bar shows its share instead of repeating "Progress" on every row.
        const label = own.toLowerCase() === 'progress' ? '' : own;
        const share = known ? Math.min(1, Math.max(0, value / max)) : 0;
        const shown = label || (known ? `${Math.round(share * 100)}%` : '—');
        return (
          <div
            style={weight}
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={max}
            aria-valuenow={known ? share * max : undefined}
            aria-valuetext={known ? shown : label ? `${label}, no value` : 'No value'}
            aria-label={label || 'Progress'}
            className="flex min-w-24 flex-1 items-center gap-2.5"
          >
            <Meter share={share} fill={share >= 1 ? 'bg-success' : 'bg-accent'} className="flex-1" />
            <span
              className={cn(
                'shrink-0 text-right text-caption text-muted tabular-nums',
                label ? 'max-w-32 truncate' : 'w-9',
              )}
            >
              {shown}
            </span>
          </div>
        );
      }
      case 'Icon': {
        const name =
          c.name && typeof c.name === 'object' && !('@path' in c.name) ? c.name : resolve(c.name, model, base);
        const svgPath = name && typeof name === 'object' ? (name as { svgPath?: unknown }).svgPath : undefined;
        if (typeof svgPath === 'string' && SVG_PATH.test(svgPath)) {
          return (
            <svg
              style={weight}
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="currentColor"
              className="size-4 shrink-0 text-muted"
            >
              <path d={svgPath} />
            </svg>
          );
        }
        const Icon = typeof name === 'string' && Object.hasOwn(ICONS, name) ? ICONS[name] : undefined;
        return Icon ? <Icon style={weight} aria-hidden="true" className="size-4 shrink-0 text-muted" /> : null;
      }
      case 'Image':
        return <SurfaceImage ctx={ctx} c={c} base={base} weight={weight} />;
      case 'Video': {
        const url = text(c.url, model, base);
        const poster = text(c.posterUrl, model, base);
        // An agent's clip has no captions to offer, as in the file preview (common.tsx).
        // At the clip's own shape (no bars beside it), up to the column's width and 320px high.
        return url ? (
          // eslint-disable-next-line jsx-a11y/media-has-caption
          <video
            style={weight}
            controls
            preload="metadata"
            src={ctx.media(url)}
            poster={poster ? ctx.media(poster) : undefined}
            className="block max-h-80 w-auto max-w-full min-w-0 self-start rounded-md bg-sunken"
          />
        ) : null;
      }
      case 'AudioPlayer': {
        const url = text(c.url, model, base);
        const description = text(c.description, model, base);
        // A description that repeats the caption just above says it once.
        const shown = description && !(name && repeats(name, description)) ? description : '';
        return url ? (
          <div style={weight} className="flex min-w-0 flex-col gap-1">
            {shown && <span className="text-caption text-muted">{shown}</span>}
            {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
            <audio
              controls
              preload="metadata"
              src={ctx.media(url)}
              aria-label={description || name || 'Audio'}
              className="h-10 w-full min-w-0"
            />
          </div>
        ) : null;
      }
      case 'Modal':
        return <SurfaceModal ctx={ctx} c={c} base={base} depth={depth} weight={weight} />;
      case 'DateTimeInput':
        return <SurfaceDateTime ctx={ctx} c={c} base={base} weight={weight} place={place} name={name} />;
      default:
        return null;
    }
  },
  (a, b) =>
    a.id === b.id &&
    a.base === b.base &&
    a.depth === b.depth &&
    a.place === b.place &&
    a.name === b.name &&
    a.ctx.shared === b.ctx.shared &&
    scope(a) === scope(b),
);

/**
 * A Card: the root and the Cards directly inside it draw flat, since the surface is already the
 * one house card and a box in a box reads as a grey slab; a Card inside one of those is a
 * hairline group, so a deliberate grouping still reads.
 */
function SurfaceGroup({ ctx, c, base, depth, weight, name }: Part & Readonly<{ depth: number }>) {
  const inner = useContext(InCard);
  const body = typeof c.child === 'string' && <Node ctx={ctx} id={c.child} base={base} depth={depth + 1} name={name} />;
  if (c.id === 'root')
    return (
      <div style={weight} className="flex min-w-0 flex-col gap-3">
        {body}
      </div>
    );
  return (
    <div style={weight} className={cn('flex min-w-0 flex-col gap-3', inner && 'rounded-md border border-hairline p-3')}>
      <InCard value>{body}</InCard>
    </div>
  );
}
const InCard = createContext(false);

/**
 * Template rows as one grid, so their names, chips, bars and controls line up down the card:
 * each cell is a shared column (a Progress takes the room left, else the first text-like cell
 * does; the rest keep their own width, weights dropped), and a missing value keeps its cell.
 * On a narrow card (under 32rem) each row wraps instead: the name takes a line of its own, so
 * a severity chip before it sits above it rather than squeezing it. A caption (a status word, a time) is
 * no name: it stays beside the cells before it.
 */
function TableRows({
  ctx,
  spec,
  cells,
  base,
  depth,
  weight,
}: Readonly<{ ctx: Ctx; spec: unknown; cells: string[][]; base: string; depth: number; weight?: CSSProperties }>) {
  const kinds = cells.map((ids) => (ids.length > 1 ? 'Column' : ctx.byId.get(ids[0])?.component));
  const bar = kinds.includes('Progress');
  const first = kinds.findIndex((k) => k === 'Text' || k === 'Column' || k === 'Row');
  const columns = kinds.map((k, i) => {
    if (k === 'Progress') return 'minmax(6rem,1fr)';
    if (i === first) return bar ? 'fit-content(24rem)' : 'minmax(0,1fr)';
    return k === 'Text' || k === 'Column' || k === 'Row' ? 'fit-content(16rem)' : 'auto';
  });
  const caption = cells[first]?.length === 1 && ctx.byId.get(cells[first][0])?.variant === 'caption';
  const narrow = (k: string | undefined, i: number) =>
    k === 'Progress' ? 'min-w-24 flex-1' : i === first && !caption ? 'basis-full' : undefined;
  return (
    // The container hides its contents from the card's width calculation. Reserve the grid breakpoint.
    <div style={weight} className="@container min-w-0 [contain-intrinsic-inline-size:32rem]">
      <div
        style={{ gridTemplateColumns: columns.join(' ') }}
        role="list"
        className="flex flex-col gap-2 @lg:grid @lg:gap-x-4 @lg:gap-y-0"
      >
        {children(spec, ctx.model, base).map((row) => {
          const name = rowName(ctx.byId, ctx.model, cells.flat(), row.base);
          return (
            <div
              key={row.key}
              role="listitem"
              className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 @lg:col-span-full @lg:grid @lg:min-h-8 @lg:grid-cols-subgrid @lg:py-1"
            >
              {cells.map((ids, i) => (
                <div key={ids[0]} className={cn('flex min-w-0 items-center', narrow(kinds[i], i))}>
                  {ids.length === 1 ? (
                    <Node ctx={ctx} id={ids[0]} base={row.base} depth={depth + 2} place="cell" name={name} />
                  ) : (
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      {ids.map((k) => (
                        <Node key={k} ctx={ctx} id={k} base={row.base} depth={depth + 2} place="cell" name={name} />
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function SurfaceTabs({
  ctx,
  c,
  base,
  depth,
}: Readonly<{ ctx: Ctx; c: SurfaceComponent; base: string; depth: number }>) {
  const tabs = (Array.isArray(c.tabs) ? c.tabs : []).map((t: { title?: unknown; child?: unknown }, i: number) => ({
    value: String(i),
    label: text(t?.title, ctx.model, base),
    child: typeof t?.child === 'string' ? t.child : '',
  }));
  const [at, setAt] = useState('0');
  const shown = tabs.find((t) => t.value === at) ?? tabs[0];
  if (!shown) return null;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <Segmented aria-label="Tabs" value={shown.value} items={tabs} onValueChange={setAt} className="self-start" />
      <Node ctx={ctx} id={shown.child} base={base} depth={depth + 1} />
    </div>
  );
}

/**
 * The trigger opens uam's dialog with the content inside and sends nothing; a Button in the
 * content acts and leaves the dialog open. The content's lead line, when it reads as a title,
 * titles the dialog; else the trigger's label does.
 */
function SurfaceModal({ ctx, c, base, depth, weight }: Part & Readonly<{ depth: number }>) {
  const [open, setOpen] = useState(false);
  const trigger = typeof c.trigger === 'string' ? ctx.byId.get(c.trigger) : undefined;
  if (!trigger || typeof c.content !== 'string') return null;
  // A Button trigger keeps its look but only opens the dialog; any other component is drawn inside a borderless button.
  const look =
    trigger.component === 'Button'
      ? buttonLook(ctx, trigger, base, depth)
      : ({ variant: 'ghost', label: <Node ctx={ctx} id={trigger.id} base={base} depth={depth + 1} /> } as const);
  const lead = leadTitle(ctx.byId, ctx.model, c.content, base);
  const content = ctx.byId.get(c.content);
  const body =
    lead && content?.component === 'Column' && Array.isArray(content.children)
      ? content.children.slice(1).map(String)
      : [c.content];
  return (
    <span style={weight} className="inline-flex">
      <Button variant={look.variant} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {look.label}
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={lead?.text || (typeof look.label === 'string' ? look.label : 'Details')}
      >
        <div className="flex min-w-0 flex-col gap-3 text-ui text-body tabular-nums">
          {body.map((id) => (
            <Node key={id} ctx={ctx} id={id} base={base} depth={depth + 1} />
          ))}
        </div>
      </Dialog>
    </span>
  );
}
