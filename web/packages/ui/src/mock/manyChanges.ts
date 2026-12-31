// `?mock&manychanges`: the accessibility pass of the demo thread t8 over 42 files, 6 of them in commits, to look at Changes
// with a long list. A patch is written as plain diff lines; a file without one gets lines made from its numbers.
import type { MockChange } from './data';

const PATCHES: Record<string, string> = {
  'assets/theme.css': `@@ -3,4 +3,4 @@
 :root {
-  --muted: #999;
-  --link: #4a90d9;
+  --muted: #6b6560;
+  --link: #1f5fa8;
   --paper: #fffdf8;
@@ -38,2 +38,7 @@
 a:hover { text-decoration: underline; }
+
+:focus-visible {
+  outline: 2px solid var(--link);
+  outline-offset: 2px;
+}
 .post-head { margin-block: 2rem 1rem; }`,
  'assets/theme.dark.css': `@@ -2,4 +2,4 @@
 @media (prefers-color-scheme: dark) {
   :root {
-    --muted: #777;
+    --muted: #a8a29a;`,
  'content/posts/2026-05-coastal-paths.md': `@@ -15,4 +15,4 @@
 
-![](/img/2026-05/cliff-steps.jpg)
+![Wet stone steps along the cliff at low tide, with a rope handrail on the side of the sea and two walkers near the top](/img/2026-05/cliff-steps.jpg)
 
@@ -31,3 +31,3 @@
 ## The second half
 
-![IMG_2231](/img/2026-05/IMG_2231.jpg)
+![Hand-painted sign at the fork: left to the lighthouse, 2 km, right to the car park, 600 m](/img/2026-05/IMG_2231.jpg)`,
  'content/posts/2026-06-tide-tables.md': `@@ -8,5 +8,6 @@
 Times are for the harbour, in local time.
 
-| | High | Low |
-|--|--|--|
+| Day | High water | Low water |
+|-----|------------|-----------|
+| Mon | 06:12      | 12:31      |
 `,
  'scripts/contrast.mjs': `@@ -0,0 +1,12 @@
+// Reads the colour tokens of a theme and fails when a text token is below WCAG AA.
+import { readFile } from 'node:fs/promises';
+
+const AA_TEXT = 4.5;
+const PAIRS = [['--ink', '--paper'], ['--muted', '--paper'], ['--link', '--paper']];
+
+for (const file of process.argv.slice(2)) {
+  const tokens = parse(await readFile(file, 'utf8'));
+  for (const [text, ground] of PAIRS) {
+    const ratio = contrast(tokens[text], tokens[ground]);
+    if (ratio < AA_TEXT) fail(\`\${file}: \${text} on \${ground} is \${ratio.toFixed(2)}, needs \${AA_TEXT}\`);
+  }`,
  'templates/post.html': `@@ -10,8 +10,9 @@
 <article class="post">
   <header class="post-head">
-    <img src="{{ .Cover }}">
+    <img src="{{ .Cover }}" alt="{{ .CoverAlt }}" width="1200" height="630" loading="eager" decoding="async">
     <h1>{{ .Title }}</h1>
-    <div class="date">{{ .Date }}</div>
+    <time class="date" datetime="{{ .Date.Format "2006-01-02" }}">{{ .Date }}</time>
   </header>`,
};

type Entry = [path: string, additions: number, deletions: number, status?: string];
const N = 'untracked';
const list: Entry[] = [
  ['assets/theme.css', 7, 2],
  ['assets/theme.dark.css', 1, 1],
  ['content/posts/2026-05-coastal-paths.md', 2, 2],
  ['content/posts/2026-06-tide-tables.md', 3, 2],
  ['docs/accessibility.md', 64, 0, N],
  ['docs/writing-alt-text.md', 38, 0, N],
  ['scripts/contrast.mjs', 58, 0, N],
  ['scripts/contrast.test.mjs', 76, 0, N],
  ['templates/404.html', 2, 2],
  ['templates/about.html', 3, 3],
  ['templates/archive.html', 6, 4],
  ['templates/feed.xml', 1, 1],
  ['templates/list.html', 11, 8],
  ['templates/partials/author.html', 4, 2],
  ['templates/partials/breadcrumbs.html', 19, 0, N],
  ['templates/partials/comments.html', 5, 2],
  ['templates/partials/cover.html', 4, 3],
  ['templates/partials/footer.html', 3, 3],
  ['templates/partials/gallery.html', 22, 14],
  ['templates/partials/head.html', 6, 1],
  ['templates/partials/nav.html', 17, 9],
  ['templates/partials/newsletter.html', 8, 5],
  ['templates/partials/pagination.html', 12, 7],
  ['templates/partials/search.html', 14, 6],
  ['templates/partials/share-buttons.html', 16, 16],
  ['templates/partials/skip-link.html', 3, 0, N],
  ['templates/partials/table-of-contents.html', 7, 5],
  ['templates/post.html', 2, 2],
  ['templates/projects.html', 5, 5],
  ['templates/search.html', 9, 4],
  ['templates/tag.html', 3, 2],
  ['tests/a11y/axe.config.json', 21, 0, N],
  ['tests/a11y/focus-order.spec.ts', 88, 0, N],
  ['tests/a11y/images.spec.ts', 54, 0, N],
  ['tests/a11y/landmarks.spec.ts', 47, 0, N],
  ['tests/a11y/zoom-and-reflow.spec.ts', 61, 0, N],
];
const committed: Entry[] = [
  ['.github/workflows/pages.yml', 9, 1],
  ['static/icons/external.svg', 4, 0, 'added'],
  ['static/icons/feed.svg', 6, 2],
  ['static/icons/menu.svg', 5, 3],
  ['templates/partials/icon.html', 12, 0, 'added'],
  ['templates/shortcodes/figure.html', 15, 9],
];

/** Lines that look like the file that they are in. */
const TEXT: Record<string, readonly string[]> = {
  html: [
    '  <li><a href="{{ .Permalink }}">{{ .Title }}</a></li>',
    '  {{ with .Params.summary }}<p>{{ . }}</p>{{ end }}',
    '</section>',
  ],
  ts: ["  await expect(page.getByRole('main')).toBeVisible();", "  await page.keyboard.press('Tab');", '});'],
  mjs: ['  const ratio = contrast(text, ground);', '  assert.ok(ratio >= 4.5);', '}'],
  md: ['Say what the picture shows, and not that it is a picture.', '', '- One sentence is enough.'],
};
const textOf = (path: string, at: number) => {
  const lines = TEXT[path.slice(path.lastIndexOf('.') + 1)] ?? [
    '  "name": "value",',
    '  <path d="M4 7h16M4 12h16M4 17h16" />',
  ];
  return lines[at % lines.length];
};

/** The hunks with the numbers of their lines in their heads. */
const counted = (patch: string) =>
  patch
    .split(/\n(?=@@ )/)
    .map((hunk) => {
      const [at, ...lines] = hunk.split('\n');
      const of = (sign: string) => lines.filter((line) => line[0] !== sign).length;
      return [at.replace(/(-\d+),\d+ (\+\d+),\d+/, `$1,${of('+')} $2,${of('-')}`), ...lines].join('\n');
    })
    .join('\n');

function patchOf([path, additions, deletions, status]: Entry): string {
  const head = `--- ${status === N ? '/dev/null' : `a/${path}`}\n+++ b/${path}\n`;
  if (PATCHES[path]) return head + counted(PATCHES[path]);
  const was = Array.from({ length: deletions }, (_, i) => `-${textOf(path, i).replace('.', ' ')}`);
  const now = Array.from({ length: additions }, (_, i) => `+${textOf(path, i)}`);
  if (status === N || status === 'added') return `${head}@@ -0,0 +1,${additions} @@\n${now.join('\n')}`;
  // Two parts, so that a file has more than one Revert.
  const [a, b] = [Math.ceil(deletions / 2), Math.ceil(additions / 2)];
  const part = (at: number, old: string[], fresh: string[], shift: number) =>
    `@@ -${at},${old.length + 2} +${at + shift},${fresh.length + 2} @@\n ${textOf(path, 0)}\n${[...old, ...fresh].join('\n')}\n ${textOf(path, 1)}`;
  const second = part(40, was.slice(a), now.slice(b), b - a);
  return `${head}${part(8, was.slice(0, a), now.slice(0, b), 0)}${was.length > a || now.length > b ? `\n${second}` : ''}`;
}

const make =
  (done: boolean) =>
  (entry: Entry): MockChange => {
    const [path, additions, deletions, status = 'modified'] = entry;
    return {
      path,
      additions,
      deletions,
      status,
      patch: patchOf(entry),
      by: ['t8'],
      ...(done && { committed: 'committed' }),
    };
  };

export const manyChanges = (): MockChange[] => [...list.map(make(false)), ...committed.map(make(true))];
