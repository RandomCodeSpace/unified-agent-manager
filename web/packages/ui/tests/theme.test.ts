import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import { palette, palettes, names } from './palettes.ts';
import { LOOK_KEY, THEME_KEY, parseLook, parseTheme, resolveTheme } from '../src/lib/theme.ts';

const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');
const light = palette('paper', 'light');
const dark = palette('paper', 'dark');
/** Data-view tokens: charts read them from the page, so Tailwind sees no use and only a static block keeps them. */
const dataView = [...css.match(/@theme static \{([\s\S]*?)\n\}/)[1].matchAll(/--color-([a-z0-9-]+):/g)].map(
  (m) => m[1],
);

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
    muted: 'muted',
    border: 'hairline',
    accent: 'accent',
    // The app's success is the dark text on its own wash; its green is positive.
    success: 'positive',
    warning: 'warning',
    error: 'error',
  };
  const given = [...page.matchAll(/--uam-([a-z]+): light-dark\((#\w+), (#\w+)\);/g)].map((m) => m.slice(1));
  // Paper on the root, then Transit under its attribute.
  assert.deepEqual(
    given,
    ['paper', 'transit'].flatMap((look) =>
      Object.entries(names).map(([name, token]) => [name, palette(look, 'light')[token], palette(look, 'dark')[token]]),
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
  const dialog = readFileSync(new URL('../src/components/ui/dialog.tsx', import.meta.url), 'utf8');
  assert.equal(dialog.match(/export const PHONE = '([^']+)';/)[1], `(width < ${sm})`);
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

test("a page heading is `title` in a view's bar or `display-md` on an empty state, and every view header is the shared bar", () => {
  const sizes = [],
    headers = [];
  for (const [file, text] of sources()) {
    for (const [, className] of text.matchAll(/<h1\b[^>]*?className="([^"]*)"/g))
      if (!/\btext-(title|display-md)\b/.test(className)) sizes.push(`${file}: ${className}`);
    if (/<header className="[^"]*h-header/.test(text)) headers.push(file);
  }
  assert.deepEqual(sizes, []);
  assert.deepEqual(headers, []);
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

for (const { name: scheme, tokens } of palettes) {
  test(`${scheme} text keeps AA on every surface, and non-text faint keeps 3:1`, () => {
    const grounds = [
      'rail',
      'canvas',
      'surface',
      'raised',
      'float',
      'sunken',
      'bubble',
      'selection',
      'code-bg',
      'tint-hover',
      'tint-selected',
      'tint-well',
    ];
    const pairs = [];
    for (const text of [
      'ink',
      'body',
      'muted',
      'accent',
      'activity',
      'link',
      'file-link',
      'attention',
      'success',
      'warning',
      'error',
    ])
      for (const ground of grounds) pairs.push([text, ground, 4.5]);
    for (const signal of ['attention', 'success', 'warning', 'error', 'info', 'accent', 'activity'])
      pairs.push([signal, `${signal}-wash`, 4.5]);
    // Faint draws glyphs; focus draws the focus ring.
    for (const ground of grounds) pairs.push(['faint', ground, 3], ['focus', ground, 3]);
    // A switch's off track and the primary button's fill are shapes: 3:1 against what they sit on.
    for (const ground of ['rail', 'canvas', 'raised', 'float']) pairs.push(['track', ground, 3]);
    for (const ground of ['rail', 'canvas', 'raised']) pairs.push(['accent-fill', ground, 3]);
    pairs.push(
      ['on-primary', 'primary', 4.5],
      ['on-positive', 'positive', 4.5],
      ['on-destructive', 'destructive', 4.5],
      ['on-accent-fill', 'accent-fill', 4.5],
      ['on-attention-fill', 'attention-fill', 4.5],
      ['on-accent-fill', 'accent-fill-hover', 4.5],
      ['on-accent-fill', 'accent-fill-press', 4.5],
      ['diff-add-text', 'diff-add-bg', 4.5],
      ['diff-del-text', 'diff-del-bg', 4.5],
    );
    for (const badge of Object.keys(tokens).filter((k) => k.startsWith('badge-'))) {
      pairs.push(['on-primary', badge, 4.5]);
      // The tone as text: Project names on Thread rows, subagent names in the conversation.
      for (const ground of ['rail', 'canvas', 'raised', 'tint-hover', 'tint-selected', 'tint-well'])
        pairs.push([badge, ground, 4.5]);
    }
    const low = pairs
      .filter(([fg, bg, min]) => contrast(tokens[fg], tokens[bg]) < min)
      .map(([fg, bg, min]) => `${fg} on ${bg}: ${contrast(tokens[fg], tokens[bg]).toFixed(2)} < ${min}`);
    assert.deepEqual(low, []);
  });

  test(`${scheme} text keeps AA on the translucent fills, blended over each surface they sit on`, () => {
    const grounds = ['rail', 'canvas', 'surface', 'raised', 'float', 'sunken'];
    const pairs = [];
    for (const ground of grounds) {
      // A control or a row at hover, at rest and selected; an input's placeholder and a strip's label are muted.
      for (const fill of ['fill-hover', 'fill', 'fill-strong'])
        for (const text of ['ink', 'body', 'muted']) pairs.push([text, fill, ground, 4.5]);
      for (const fill of ['fill-hover', 'fill', 'fill-strong'])
        pairs.push(['faint', fill, ground, 3], ['focus', fill, ground, 3]);
      // The destructive button and a destructive menu item, at rest and hover.
      pairs.push(['error', 'error-tint', ground, 4.5], ['error', 'error-tint-hover', ground, 4.5]);
      // Pressed lasts only while the pointer is down: the label stays legible at 3:1.
      for (const text of ['ink', 'body', 'muted']) pairs.push([text, 'fill-press', ground, 3]);
      pairs.push(['error', 'error-tint-press', ground, 3]);
    }
    // A hovered and a selected row carry coloured words: a Project name in its tone, a state, a link. Rows are not laid on a sunken well.
    const coloured = [
      'accent',
      'activity',
      'link',
      'file-link',
      'attention',
      'success',
      'positive',
      'warning',
      'error',
      ...Object.keys(tokens).filter((k) => k.startsWith('badge-')),
    ];
    for (const ground of grounds.filter((g) => g !== 'sunken'))
      for (const fill of ['fill-hover', 'fill']) for (const text of coloured) pairs.push([text, fill, ground, 4.5]);
    const low = [];
    for (const [fg, fill, ground, min] of pairs) {
      const ratio = contrast(tokens[fg], over(tokens[fill], tokens[ground]));
      if (ratio < min) low.push(`${fg} on ${fill} over ${ground}: ${ratio.toFixed(2)} < ${min}`);
    }
    assert.deepEqual(low, []);
  });
}

test("a diff's changed words and the token split's dimmed lines keep AA in every look, in light and dark", () => {
  const read = (file) => readFileSync(new URL(`../src/components/${file}`, import.meta.url), 'utf8');
  const changes = read('changes/hunk.tsx');
  // The mark's tone at its alpha (dark: its own alpha when it has one), blended over the line it marks.
  const alpha = (tone, scheme) =>
    Number(
      (
        (scheme === 'dark' && changes.match(new RegExp(`dark:bg-${tone}/(\\d+)`))) ||
        changes.match(new RegExp(`[' ]bg-${tone}/(\\d+)`))
      )[1],
    ) / 100;
  const blend = (fg, bg, a) =>
    rgba(fg)
      .slice(0, 3)
      .map((v, i) => v * a + rgba(bg)[i] * (1 - a));
  const tip = read('UsageModels.tsx').match(/function TokenSplitTip[\s\S]*?\n}\n/)[0];
  const opacities = [...tip.matchAll(/\bopacity-(\d+)\b/g)].map((m) => Number(m[1]) / 100);
  assert.ok(opacities.length);
  const low = [];
  for (const { name, scheme, tokens } of palettes) {
    for (const [side, tone] of [
      ['add', 'success'],
      ['del', 'error'],
    ]) {
      const line = tokens[`diff-${side}-bg`];
      const mark = blend(tokens[tone], line, alpha(tone, scheme));
      const ratio = contrast(tokens[`diff-${side}-text`], mark);
      if (ratio < 4.5) low.push(`${name} ${side} mark: ${ratio.toFixed(2)}`);
      // Changed words show on their line, and the mark stays a tint: the text is what counts.
      const shows = contrast(mark, line);
      if (shows < 1.25 || shows > 1.5) low.push(`${name} ${side} mark shows with ${shows.toFixed(2)}`);
    }
    // The tip is ink with on-primary text in light and float with ink text in dark; its copy for screen readers sits
    // in body text on the raised Usage popover.
    const onTip = scheme === 'light' ? [tokens['on-primary'], tokens.ink] : [tokens.ink, tokens.float];
    for (const [fg, bg] of [onTip, [tokens.body, tokens.raised]])
      for (const a of opacities) {
        const ratio = contrast(blend(fg, bg, a), bg);
        if (ratio < 4.5) low.push(`${name} ${fg} at ${a} on ${bg}: ${ratio.toFixed(2)}`);
      }
  }
  assert.deepEqual(low, []);
});

test('Paper is warm paper in light and warm charcoal in dark, and each look has one blue', () => {
  assert.deepEqual([light.canvas, light.raised, light.float, light.rail], ['#f3f1ec', '#fcfbf8', '#fcfbf8', '#eae7e0']);
  assert.deepEqual(
    [dark.canvas, dark.raised, dark.surface, dark.float, dark.rail],
    ['#1c1a17', '#282620', '#191814', '#2b2822', '#151411'],
  );
  // One blue for work, links and actions (owner, 2026-12-22, palette 2); orange is only for what waits on the owner.
  for (const { name, tokens } of palettes) {
    assert.deepEqual([tokens.link, tokens['file-link']], Array(2).fill(tokens.accent));
    const apart = Math.abs(hue(tokens.activity) - hue(tokens.accent));
    assert.ok(apart < 5, `${name}: work and links have one hue, not ${apart.toFixed(0)} degrees apart`);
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

test('the type scale is one step up: UI text is 14px and chat 15px', () => {
  const size = (name) => Number(css.match(new RegExp(`--text-${name}: (\\d+)px;`))[1]);
  assert.deepEqual(
    ['stamp', 'meta', 'eyebrow', 'keycap', 'caption', 'code-sm', 'ui', 'code', 'title', 'chat', 'chat-lg'].map(size),
    [11, 12, 12, 12, 13, 13, 14, 14, 15, 15, 17],
  );
  assert.deepEqual(['display-sm', 'display-md'].map(size), [18, 22]);
  assert.match(css, /\n {2}body \{[^}]*font-size: 14px;/);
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

for (const { name: scheme, tokens } of palettes) {
  test(`${scheme} state colours stay apart on a dimmed screen`, () => {
    // Todo bar segments, Thread row states and chips, the rail's count badges, a file link beside a done mark.
    const pairs = [
      ['activity', 'success'],
      ['activity', 'warning'],
      ['success', 'warning'],
      ['activity', 'attention'],
      ['error', 'attention'],
      ['activity', 'positive'],
      ['attention', 'positive'],
      ['link', 'success'],
      ['activity', 'muted'],
    ];
    const close = pairs
      .map(([a, b]) => [a, b, Math.hypot(...dimmed(tokens[a]).map((v, i) => v - dimmed(tokens[b])[i]))])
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

test('dark states sit on their own lightness rungs, at least 0.05 apart', () => {
  // Activity and error once shared a rung (0.780 and 0.784): a running row read as a failed one on a dim screen.
  const rungs = ['success', 'warning', 'attention', 'activity', 'error'].map((k) => [k, lightness(dark[k])]);
  const close = [];
  for (let i = 0; i < rungs.length; i++)
    for (let j = i + 1; j < rungs.length; j++)
      if (Math.abs(rungs[i][1] - rungs[j][1]) < 0.05)
        close.push(`${rungs[i][0]} / ${rungs[j][0]}: ${Math.abs(rungs[i][1] - rungs[j][1]).toFixed(3)}`);
  assert.deepEqual(close, []);
  // Warning and attention, the two warm ones, stay apart at a quarter of the brightness too.
  assert.ok(Math.abs(dimmedL(dark.warning, 0.25) - dimmedL(dark.attention, 0.25)) >= 0.05);
});

test("the owner's bubble shows on the canvas, and code in it sits on a fill that shows against it", () => {
  for (const { name, scheme, tokens } of palettes) {
    assert.ok(contrast(tokens.bubble, tokens.canvas) >= 1.1, `${name}: the bubble`);
    const code = contrast(over(tokens['fill-strong'], tokens.bubble), tokens.bubble);
    assert.ok(code >= (scheme === 'light' ? 1.2 : 1.1), `${name}: code at ${code.toFixed(2)}`);
  }
});

test('the tinted button has no caller: its accent-tint pairs join the contrast test with its first one', () => {
  assert.deepEqual(
    sources()
      .filter(([, text]) => /variant(="|: ')tinted|(accent|warning)-tint/.test(text))
      .map(([file]) => file),
    ['components/ui/button.tsx'],
  );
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
  // In the stylesheet faint colours only glyphs: the facts arrow.
  const rules = [...css.matchAll(/([^{}]+)\{[^}]*\bcolor: var\(--color-faint\)/g)].map((m) => m[1].trim());
  assert.deepEqual(rules, ['.md-arrow']);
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

for (const { name: scheme, tokens } of palettes) {
  test(`${scheme} data views: one emphasis, a legible selected wash and neutral marks that show`, () => {
    // Charts read these with getPropertyValue alone, so Tailwind sees no use: only the static block keeps light values.
    const viz = Object.keys(tokens).filter((k) => k.startsWith('viz-'));
    assert.deepEqual(viz.sort(), dataView.filter((k) => k.startsWith('viz-')).sort());
    // Every data-view colour is a value of the look as it is: charts read it with getPropertyValue, which resolves var()
    // and not color-mix().
    for (const name of dataView) {
      assert.match(names[name], /^var\(--nd-[a-z0-9-]+\)$/, name);
      assert.match(tokens[name], /^(#[0-9a-f]{6}|rgba\([\d.,\s]+\))$/, name);
    }
    const low = [];
    const check = (fg, bg, min, label) => {
      const ratio = contrast(fg, bg);
      if (ratio < min) low.push(`${label}: ${ratio.toFixed(2)} < ${min}`);
    };
    for (const ground of ['canvas', 'surface', 'raised']) {
      // A selected row or node: its words on the wash, blended over the surface the view sits on.
      // A selected row can also hold a state's word or mark.
      for (const text of ['ink', 'body', 'muted', 'viz-accent', 'success', 'error', 'warning', 'attention', 'activity'])
        check(
          tokens[text],
          over(tokens['viz-selected'], tokens[ground]),
          4.5,
          `${text} on viz-selected over ${ground}`,
        );
      // Marks are shapes: 3:1 against the surface and against the track behind a bar.
      for (const mark of ['viz-accent', 'viz-neutral']) {
        check(tokens[mark], tokens[ground], 3, `${mark} on ${ground}`);
        check(tokens[mark], tokens['viz-track'], 3, `${mark} on viz-track`);
      }
    }
    assert.deepEqual(low, []);
    // The track and the wash stay quiet, never a boundary or a mark, yet still show against the canvas.
    for (const quiet of [tokens['viz-track'], over(tokens['viz-selected'], tokens.canvas)]) {
      assert.ok(contrast(quiet, tokens.canvas) < 1.6);
      assert.ok(contrast(quiet, tokens.canvas) > 1.08);
    }
  });

  test(`${scheme} selection stays apart from state colours on a dimmed screen`, () => {
    // A selected row can hold a passed, failed or waiting mark: the emphasis must not read as one of them. It shares its
    // blue with a running mark, as links and actions do; the bar at the row's edge and the wash tell a selection.
    const pairs = ['success', 'error', 'attention', 'warning', 'viz-neutral'].map((k) => ['viz-accent', k]);
    const close = pairs
      .map(([a, b]) => [a, b, Math.hypot(...dimmed(tokens[a]).map((v, i) => v - dimmed(tokens[b])[i]))])
      .filter(([, , d]) => d < 0.028)
      .map(([a, b, d]) => `${a} / ${b}: ${d.toFixed(3)}`);
    assert.deepEqual(close, []);
  });
}

test('data-view line styles are shared variables on the root, in both schemes', () => {
  const root = css.match(/\n {2}:root \{([\s\S]*?)\n {2}\}/)[1];
  assert.match(root, /--viz-stroke: 1\.5px;/);
  assert.match(root, /--viz-stroke-dash: 4 4;/);
  assert.match(root, /--viz-selected-edge: 3px;/);
});
