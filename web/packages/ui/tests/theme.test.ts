import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import { palette, palettes, tokensOf } from './palettes.ts';
import { LOOK_KEY, THEME_KEY, parseLook, parseTheme, resolveTheme } from '../src/lib/theme.ts';

const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');
const light = palette('paper', 'light');
const dark = palette('paper', 'dark');
test('the theme matches the system unless the browser stored Light or Dark', () => {
  assert.equal(THEME_KEY, 'uam.theme');
  assert.equal(parseTheme(null), 'system');
  assert.equal(parseTheme('light'), 'light');
  assert.equal(parseTheme('dark'), 'dark');
  assert.equal(parseTheme('black'), 'system');
  assert.equal(parseTheme(''), 'system');
  assert.equal(resolveTheme('system', true), 'dark');
  assert.equal(resolveTheme('system', false), 'light');
  assert.equal(resolveTheme('light', true), 'light');
  assert.equal(resolveTheme('dark', false), 'dark');
});

test('the look is Paper unless the browser stored Transit', () => {
  assert.equal(LOOK_KEY, 'uam.look');
  assert.equal(parseLook(null), 'paper');
  assert.equal(parseLook('paper'), 'paper');
  assert.equal(parseLook('transit'), 'transit');
  assert.equal(parseLook('garbage'), 'paper');
});

test('the pre-paint script picks the scheme and the look lib/theme.ts does', () => {
  const file = new URL('../src/theme.ts', import.meta.url);
  const script = new vm.Script(stripTypeScriptTypes(readFileSync(file, 'utf8')), { filename: file.href });
  const shown = (stored, systemDark) => {
    const root = { dataset: {} };
    script.runInNewContext({
      localStorage: stored && { getItem: (key) => stored[key] ?? null },
      window: { matchMedia: () => ({ matches: systemDark }) },
      document: { documentElement: root },
    });
    return root.dataset;
  };
  for (const stored of [undefined, null, 'light', 'dark', 'garbage']) {
    for (const systemDark of [false, true]) {
      const page = shown(stored === undefined ? undefined : { [THEME_KEY]: stored }, systemDark);
      const scheme = resolveTheme(parseTheme(stored ?? null), systemDark);
      assert.equal(page.theme, scheme, `stored ${stored}, system dark ${systemDark}`);
      assert.equal(page.ndScheme, scheme, 'Nodaic has the scheme of the app');
      assert.equal(page.ndLook, 'paper');
    }
  }
  for (const stored of ['paper', 'transit', 'garbage'])
    assert.equal(shown({ [LOOK_KEY]: stored }, false).ndLook, parseLook(stored), `stored ${stored}`);
});

test('every colour token has a dark value', () => {
  assert.deepEqual(Object.keys(dark).sort(), Object.keys(light).sort());
});

test('a published page gets the colours of the app', () => {
  const page = readFileSync(new URL('../../../../internal/web/artifact_theme.css', import.meta.url), 'utf8');
  const names = {
    bg: 'canvas',
    surface: 'raised',
    ink: 'ink',
    muted: 'dim',
    border: 'line',
    accent: 'link',
    success: 'success-text',
    warning: 'warning-text',
    error: 'danger-text',
  };
  const given = [...page.matchAll(/--uam-([a-z]+): light-dark\((#\w+), (#\w+)\);/g)].map((m) => m.slice(1));
  // Paper on the root, then Transit under its attribute.
  assert.deepEqual(
    given,
    ['paper', 'transit'].flatMap((look) =>
      Object.entries(names).map(([name, token]) => [
        name,
        ...[false, true].map((night) => tokensOf(look, night)[`nd-${token}`]),
      ]),
    ),
  );
  assert.match(page, /:root\[data-uam-look="transit"\] \{\s*--uam-bg/);
});

const sources = () => {
  const src = new URL('../src/', import.meta.url);
  return readdirSync(src, { recursive: true })
    .filter((f) => f.endsWith('.tsx') && !f.startsWith('mock'))
    .map((file) => [file, readFileSync(new URL(file, src), 'utf8')]);
};

test('"phone" is one width: the JavaScript media query is the stylesheet\'s sm breakpoint', () => {
  const sm = css.match(/--breakpoint-sm:\s*(\d+px);/)[1];
  const phone = readFileSync(new URL('../src/lib/phone.ts', import.meta.url), 'utf8');
  assert.equal(phone.match(/export const PHONE = '([^']+)';/)[1], `(width < ${sm})`);
});

test('shadows and tints are ink from the tokens: the old cool ink is gone', () => {
  const cool = /20,\s*28,\s*45/;
  assert.doesNotMatch(css, cool);
  assert.deepEqual(
    sources()
      .filter(([, text]) => cool.test(text))
      .map(([file]) => file),
    [],
  );
});

test('every native disclosure draws the app chevron', () => {
  // A summary is the shared Summary (common.tsx) or holds a chevron of its own.
  const bare = [];
  for (const [file, text] of sources()) {
    for (const m of text.matchAll(/<summary\b[\s\S]{0,400}/g)) if (!m[0].includes('Chevron')) bare.push(file);
  }
  assert.deepEqual(bare, []);
});

test("a page heading of its own is `title` in a view's bar and `heading` in the head of Home and Settings, and every view header is the shared bar", () => {
  const sizes = [],
    headers = [];
  for (const [file, text] of sources()) {
    // Their head has two lines: the place, and below it the page. On a narrow page the one of Home is only spoken.
    const size = /^components\/(Settings|settings\/parts|home\/HomeHead)\.tsx$/.test(file)
      ? /\b(text-heading|sr-only)\b/
      : /\btext-title\b/;
    for (const [, className] of text.matchAll(/<h1\b[^>]*?className="([^"]*)"/g))
      if (!size.test(className)) sizes.push(`${file}: ${className}`);
    if (/<header className="[^"]*h-header/.test(text)) headers.push(file);
  }
  assert.deepEqual(sizes, []);
  // `ViewBar` is the shared bar (Nodaic's `EdgeBar` with a header in it).
  assert.deepEqual(headers, ['components/ui/viewBar.tsx']);
});

/** The hue of `#rrggbb` in degrees. */
const hue = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const [max, d] = [Math.max(r, g, b), Math.max(r, g, b) - Math.min(r, g, b)];
  if (!d) return 0;
  const sector = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return sector * 60;
};
// WCAG relative luminance and contrast. A colour is a token value (#rrggbb or rgba()) or an [r, g, b] triple.
const rgba = (c) =>
  c.startsWith('#') ? [...[1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)), 1] : c.match(/[\d.]+/g).map(Number);
const luminance = (c) => {
  const [r, g, b] = (typeof c === 'string' ? rgba(c) : c)
    .slice(0, 3)
    .map((v) => v / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
// A translucent fill is seen blended over the opaque ground it sits on.
const over = (fill, ground) => {
  const [r, g, b, a] = rgba(fill);
  return [r, g, b].map((v, i) => v * a + rgba(ground)[i] * (1 - a));
};

/** The words of UAM, and the tones that a project's name has on a thread row. */
const WORDS = ['ink', 'muted', 'accent', 'activity', 'attention', 'success', 'warning', 'error'];
const badges = Object.keys(light).filter((k) => k.startsWith('badge-'));
/** The surfaces of Nodaic that hold them. The colours of its own parts are tested there. */
const SURFACES = ['rail', 'canvas', 'panel', 'raised', 'float', 'well', 'bubble', 'highlight', 'row-selected'];

for (const { name, look, scheme, tokens } of palettes) {
  test(`${name}: the words of UAM keep AA on each surface of Nodaic, and what is not a word keeps 3:1`, () => {
    const nodaic = tokensOf(look, scheme === 'dark');
    const low = [];
    for (const surface of SURFACES) {
      const ground = over(nodaic[`nd-${surface}`], nodaic['nd-canvas']);
      const pairs = [
        ...[...WORDS, ...(surface === 'well' ? [] : badges)].map((word) => [word, 4.5]),
        ['faint', 3],
        ['focus', 3],
      ];
      for (const [word, min] of pairs) {
        const ratio = contrast(tokens[word], ground);
        if (ratio < min) low.push(`${word} on ${surface}: ${ratio.toFixed(2)} < ${min}`);
      }
    }
    assert.deepEqual(low, []);
  });
}

test('Paper is warm paper in light and warm charcoal in dark, and running work has a colour of its own in each look', () => {
  assert.deepEqual([light.canvas, light.float, light.rail], ['#f3f1ec', '#fcfbf8', '#eae7e0']);
  assert.deepEqual([dark.canvas, dark.float, dark.rail], ['#1c1a17', '#2b2822', '#151411']);
  // Teal is only for running work, blue for links and actions, orange for what waits on the owner (owner, 2026-12-31).
  for (const { name, tokens } of palettes) {
    const apart = Math.abs(hue(tokens.activity) - hue(tokens.accent));
    assert.ok(apart >= 18, `${name}: work and links are only ${apart.toFixed(0)} degrees apart`);
  }
});

test('an installed app opens on the light canvas before the page applies the theme', () => {
  const manifest = JSON.parse(readFileSync(new URL('../public/manifest.webmanifest', import.meta.url), 'utf8'));
  const page = readFileSync(new URL('../../../index.html', import.meta.url), 'utf8');
  assert.deepEqual(
    [manifest.theme_color, manifest.background_color, page.match(/<meta name="theme-color" content="([^"]+)"/)?.[1]],
    [light.canvas, light.canvas, light.canvas],
  );
});

test('each colour, size, font and edge of index.css is one of Nodaic', () => {
  const theme = css.match(/@theme inline \{([\s\S]*?)\n\}/)[1];
  const own = [...theme.matchAll(/--((?:color|text|font|shadow|radius)-[a-z0-9-]+):\s*([^;]+);/g)]
    .filter(([, name, value]) => !value.includes('var(--nd-') && !/--line-height$/.test(name) && value !== 'initial')
    .map(([, name]) => name);
  // The normal weight is 400 in each look.
  assert.deepEqual(own, ['font-weight-normal']);
});

// A dim screen (15% backlight, 1% flare, half the colourfulness) in OKLab: states that sit side by side must stay apart.
const dimmed = (c) => {
  const [r, g, b] = rgba(c)
    .slice(0, 3)
    .map((v) => v / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) * 0.15 + 0.01);
  const [l, m, s] = [
    0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b,
    0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b,
    0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b,
  ].map(Math.cbrt);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    (1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s) * 0.5,
    (0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s) * 0.5,
  ];
};

for (const { name, look, scheme, tokens } of palettes) {
  test(`${name} state colours stay apart on a dimmed screen`, () => {
    // The mark of work stands before each word of work. It has its own, stronger colour: a dark teal word is near to grey.
    const mark = tokensOf(look, scheme === 'dark')['nd-work-point'];
    // Todo bar segments, Thread row states and chips, the rail's count badges, a file link beside a done mark.
    const pairs = [
      ['activity', 'success'],
      ['activity', 'warning'],
      ['success', 'warning'],
      ['activity', 'attention'],
      ['error', 'attention'],
      ['attention', 'success'],
      ['accent', 'success'],
      ['mark', 'muted'],
      ['mark', 'success'],
      ['mark', 'warning'],
      ['mark', 'attention'],
      ['mark', 'error'],
    ];
    const colours = { ...tokens, mark };
    const close = pairs
      .map(([a, b]) => [a, b, Math.hypot(...dimmed(colours[a]).map((v, i) => v - dimmed(colours[b])[i]))])
      .filter(([, , d]) => d < 0.028)
      .map(([a, b, d]) => `${a} / ${b}: ${d.toFixed(3)}`);
    assert.deepEqual(close, []);
  });
}

// OKLab lightness of an opaque colour.
const lightness = (c) => dimmedL(c, 1);
function dimmedL(c, k) {
  const [r, g, b] = rgba(c)
    .slice(0, 3)
    .map((v) => v / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) * k);
  const [l, m, s] = [
    0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b,
    0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b,
    0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b,
  ].map(Math.cbrt);
  return 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
}

test('dark states sit on their own lightness rungs, at least 0.038 apart', () => {
  // Activity and error once shared a rung (0.780 and 0.784): a running row read as a failed one on a dim screen.
  // The five rungs lie between the darkest red that is 4.5:1 on each charcoal surface (0.76) and the lightest green that is
  // not white (0.935). On the black page of before, the red could be darker, and the steps were 0.05.
  const rungs = ['success', 'warning', 'attention', 'activity', 'error'].map((k) => [k, lightness(dark[k])]);
  const close = [];
  for (let i = 0; i < rungs.length; i++)
    for (let j = i + 1; j < rungs.length; j++)
      if (Math.abs(rungs[i][1] - rungs[j][1]) < 0.038)
        close.push(`${rungs[i][0]} / ${rungs[j][0]}: ${Math.abs(rungs[i][1] - rungs[j][1]).toFixed(3)}`);
  assert.deepEqual(close, []);
  // Warning and attention, the two warm ones, stay apart at a quarter of the brightness too.
  assert.ok(Math.abs(dimmedL(dark.warning, 0.25) - dimmedL(dark.attention, 0.25)) >= 0.035);
});

test('faint never colours words: text that reads as faint is muted', () => {
  // A tag with `text-faint` in its className must be self-closing (an icon), aria-hidden, an icon Button, or hold only punctuation.
  const src = new URL('../src/', import.meta.url);
  const tag = /<(\w+)((?:[^<>]|=>)*?className=["{][^"}]*?(?<=[\s"'])text-faint(?=[\s"'])(?:[^<>]|=>)*?)(\/?)>([^<]*)/g;
  const words = [];
  for (const file of readdirSync(src, { recursive: true }).filter((f) => f.endsWith('.tsx'))) {
    for (const [, name, attrs, self, text] of readFileSync(new URL(file, src), 'utf8').matchAll(tag)) {
      if (!self && name !== 'Button' && !attrs.includes('aria-hidden') && /[\p{L}\p{N}{]/u.test(text))
        words.push(`${file}: <${name}>${text.trim()}`);
    }
  }
  assert.deepEqual(words, []);
  // Nor in the stylesheet.
  const rules = [...css.matchAll(/([^{}]+)\{[^}]*\bcolor: var\(--color-faint\)/g)].map((m) => m[1].trim());
  assert.deepEqual(rules, []);
});

test('a control that hides the outline and styles its focus draws the ring itself', () => {
  // A tint or a shadow is below 3:1 and reads as hover; the focus mark is the 2px outline (on `::after` for a stretched card) or a ring.
  const src = new URL('../src/', import.meta.url);
  const literal = /(["'`])((?:(?!\1).)*?(?<![\w:-])outline-(?:hidden|none)(?![\w-])(?:(?!\1).)*)\1/g;
  const bad = [];
  for (const file of readdirSync(src, { recursive: true }).filter((f) => f.endsWith('.tsx'))) {
    for (const [, , classes] of readFileSync(new URL(file, src), 'utf8').matchAll(literal)) {
      const focus = classes
        .split(/\s+/)
        .filter((c) => c.startsWith('focus-visible:') && !/^focus-visible:outline-(?:none|hidden)$/.test(c));
      if (focus.length && !focus.some((c) => /^focus-visible:(?:after:)?(?:-?outline-|ring)/.test(c)))
        bad.push(`${file}: ${focus.join(' ')}`);
    }
  }
  assert.deepEqual(bad, []);
});
