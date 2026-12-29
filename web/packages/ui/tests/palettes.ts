// The colours UAM has on screen: the names of index.css, resolved with the values of each look of Nodaic.
import { readFileSync } from 'node:fs';

export type Palette = Record<string, string>;

const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');
const looks = new URL('../node_modules/@nodaic/ui/dist/', import.meta.url);

/** `#rgb`, `#rgba`, `#rrggbb` or `#rrggbbaa` as `#rrggbb`, or as `rgba()` when it is translucent. */
function colour(value: string): string {
  const short = /^#[0-9a-f]{3,4}$/i.test(value) ? `#${[...value.slice(1)].map((c) => c + c).join('')}` : value;
  if (short.length !== 9) return short;
  const [r, g, b, a] = [1, 3, 5, 7].map((i) => Number.parseInt(short.slice(i, i + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${a / 255})`;
}

/** The tokens of one look file for one scheme. The first block of a name counts: a later one is for a part of a page. */
function tokensOf(look: string, dark: boolean): Palette {
  const tokens: Palette = {};
  const rule = /--(nd-[a-z0-9-]+):([^;{}]+?)(?:!important)?(?=[;}])/g;
  for (const [, name, raw] of readFileSync(new URL(`${look}.css`, looks), 'utf8').matchAll(rule)) {
    const pair = /^var\(--lightningcss-light,\s*([^)]+)\)\s*var\(--lightningcss-dark,\s*([^)]+)\)$/.exec(raw.trim());
    tokens[name] ??= colour((pair ? pair[dark ? 2 : 1] : raw).trim());
  }
  return tokens;
}

const channels = (c: string) =>
  c.startsWith('#') ? [1, 3, 5].map((i) => Number.parseInt(c.slice(i, i + 2), 16)) : c.match(/[\d.]+/g)!.map(Number);

/** A value of index.css with the tokens of a look: `var()`, and `color-mix()` in sRGB. */
function resolve(value: string, tokens: Palette): string {
  const token = /^var\(--(nd-[a-z0-9-]+)\)$/.exec(value);
  if (token) {
    if (!tokens[token[1]]) throw new Error(`${token[1]} is not a token of Nodaic`);
    return resolve(tokens[token[1]], tokens);
  }
  const mix = /^color-mix\(in srgb, (var\([^)]+\)) (\d+)%, (transparent|var\([^)]+\))\)$/.exec(value);
  if (!mix) return value;
  const share = Number(mix[2]) / 100;
  const first = channels(resolve(mix[1], tokens));
  if (mix[3] === 'transparent') return `rgba(${first.slice(0, 3).join(', ')}, ${share * (first[3] ?? 1)})`;
  const second = channels(resolve(mix[3], tokens));
  const mixed = [0, 1, 2].map((i) => Math.round(first[i] * share + second[i] * (1 - share)));
  return `#${mixed.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

/** Every `--color-*` name of index.css with its own value. */
export const names: Palette = Object.fromEntries(
  [...css.matchAll(/--color-([a-z0-9-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]),
);

export function palette(look: 'paper' | 'transit', scheme: 'light' | 'dark'): Palette {
  const tokens = tokensOf(look, scheme === 'dark');
  return Object.fromEntries(Object.entries(names).map(([name, value]) => [name, resolve(value, tokens)]));
}

export const palettes = (['paper', 'transit'] as const).flatMap((look) =>
  (['light', 'dark'] as const).map((scheme) => ({
    look,
    scheme,
    name: `${look} ${scheme}`,
    tokens: palette(look, scheme),
  })),
);
