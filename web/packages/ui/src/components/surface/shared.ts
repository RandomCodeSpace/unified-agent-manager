// What the parts of a surface card share: the card's context, where a component sits, and the names its inputs take.
import type { CSSProperties } from 'react';
import type { SurfaceComponent } from '../../api';
import type { ConnectedData } from '../../lib/connected';

export type Model = Record<string, unknown>;

/** What a component and everything it draws read from the data model: nothing, only paths under their template item, or anything. */
export type Reads = 'none' | 'relative' | 'absolute';

/** The part of the card's context that does not change as the owner types. */
export interface Shared {
  byId: Map<string, SurfaceComponent>;
  /** The Text styled as the card's title though the agent left it `body`. */
  title: string | null;
  write: (path: string, value: unknown) => void;
  act: (component: SurfaceComponent, base: string) => void;
  /** The raw file route's URL for a path in the Thread's working folder: media never load from anywhere else. */
  media: (path: string) => string;
  /** The Button instance (`id`, newline, template base) whose action is in flight, and the one last sent. */
  sending: string | null;
  sent: string | null;
  /** Pointers a blocked press marked empty, and the blocked Button instances with what they say. */
  invalid: ReadonlySet<string>;
  blocked: ReadonlyMap<string, string>;
  /** Pointers the agent changed over an unsent edit. */
  updated: ReadonlySet<string>;
  reads: (id: string) => Reads;
}
export interface Ctx extends Shared {
  model: Model;
  shared: Shared;
  /** The opted-in connected lists by List id, and the source they are remembered under. */
  connected: ReadonlyMap<string, ConnectedData>;
  sessionId: string;
  callId: string;
}

export const instance = (id: string, base: string) => `${id}\n${base}`;

/**
 * Where a component sits, when that changes its look: `tight` is a caption under a line of text;
 * `label` a short caption naming the media or row under it; `beside` is beside a Text in a Row
 * (the Text grows, an input's own label is read, not shown); `cell` is a cell of template rows or
 * of a packed row, where the layout sets the width (its weight is dropped) and an input's label,
 * the same on every row, is read with the row's words, not shown.
 */
export type Place = 'tight' | 'label' | 'beside' | 'cell' | undefined;
export const labelHidden = (place: Place) => place === 'beside' || place === 'cell';
/** An input's name when its label is not enough: no label, the row's words; a hidden repeated label, the label and the row's words. */
export const ariaName = (label: string, place: Place, name: string | undefined) =>
  label ? (place === 'cell' && name && name !== label ? `${label}: ${name}` : undefined) : name || undefined;

export type Part = Readonly<{
  ctx: Ctx;
  c: SurfaceComponent;
  base: string;
  weight?: CSSProperties;
  place?: Place;
  name?: string;
}>;

export const INPUTS = new Set(['TextField', 'Slider', 'ChoicePicker', 'DateTimeInput']);

/** The components whose sent value the server keeps in the card after a taken press. */
export const KEPT = new Set([...INPUTS, 'CheckBox']);
