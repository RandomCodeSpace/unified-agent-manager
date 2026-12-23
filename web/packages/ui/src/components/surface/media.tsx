// The media of a surface card, from the Thread's working folder alone.
import { useState } from 'react';
import { cn } from '../../lib/cn';
import { text } from '../../lib/surface';
import { Note } from '../common';
import type { Part } from './shared';

/** Two lines that say the same thing: every word of one is in the other ("Voice note", "Release voice note"). */
export function repeats(a: string, b: string) {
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
