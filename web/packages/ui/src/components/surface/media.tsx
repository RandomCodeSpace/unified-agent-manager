// The media of a surface card, from the Thread's working folder alone.
import { useState } from 'react';
import { cn } from '../../lib/cn';
import { text } from '../../lib/surface';
import { Note } from '../common';
import type { Part } from './shared';

/** Two lines that say the same thing: every word of one is in the other ("Voice note", "Release voice note"). */
function repeats(a: string, b: string) {
  const words = (s: string) =>
    s
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean);
  const [x, y] = [words(a), words(b)];
  return x.length > 0 && y.length > 0 && (x.every((w) => y.includes(w)) || y.every((w) => x.includes(w)));
}

const FIT: Record<string, string> = {
  contain: 'object-contain',
  cover: 'object-cover',
  fill: 'object-fill',
  none: 'object-none',
  scaleDown: 'object-scale-down',
};
// A feature image keeps its own shape up to the column's width and a height, so it is never letterboxed; only `smallFeature`, `icon` and `avatar` are small on purpose, and `header` is a full-width band.
const IMAGE_SIZE: Record<string, string> = {
  icon: 'size-6 shrink-0',
  avatar: 'size-10 shrink-0 rounded-full',
  smallFeature: 'max-h-32 w-auto max-w-full self-start',
  mediumFeature: 'max-h-72 w-auto max-w-full self-start',
  largeFeature: 'max-h-[28rem] w-auto max-w-full self-start',
  header: 'h-40 w-full',
};

export function SurfaceImage({ ctx, c, base, weight }: Part) {
  const url = text(c.url, ctx.model, base);
  const [failed, setFailed] = useState('');
  if (!url) return null;
  if (failed === url) return <Note>Image not available: {url}</Note>;
  const variant = IMAGE_SIZE[String(c.variant)] ? String(c.variant) : 'largeFeature';
  // `contain` unless the agent chose: a screenshot capped in height must not be cropped or stretched.
  const fit =
    FIT[String(c.fit)] ??
    (variant === 'header' || variant === 'avatar' || variant === 'icon' ? 'object-cover' : 'object-contain');
  return (
    <img
      style={weight}
      src={ctx.media(url)}
      alt={text(c.description, ctx.model, base)}
      loading="lazy"
      onError={() => setFailed(url)}
      className={cn('block h-auto min-w-0 rounded-md bg-sunken', IMAGE_SIZE[variant], fit)}
    />
  );
}

/** A clip with its own controls. */
export function SurfaceVideo({ ctx, c, base, weight }: Part) {
  const { model } = ctx;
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

/** A sound with its description, unless the caption above says it. */
export function SurfaceAudio({ ctx, c, base, weight, name }: Part) {
  const { model } = ctx;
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
