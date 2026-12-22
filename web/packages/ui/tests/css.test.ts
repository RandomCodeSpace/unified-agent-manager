import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { compile } from '@tailwindcss/node';

const base = fileURLToPath(new URL('../src', import.meta.url));
const styles = await compile(readFileSync(`${base}/index.css`, 'utf8'), { base, onDependency() {} });
const source = (file) => readFileSync(`${base}/${file}`, 'utf8');
const flat = (file) =>
  source(file)
    .replace(/\s+/g, ' ')
    .replace(/\( /g, '(')
    .replace(/ \)/g, ')')
    .replace(/,\)/g, ')')
    .replace(/> </g, '><')
    .replace(/> \{/g, '>{')
    .replace(/\} </g, '}<');

test('the vertical fading rule works under a variant (the thought and step rails draw it on ::before)', () => {
  const css = styles.build(['before:fade-rule-y', 'fade-rule-y']);
  assert.match(css, /\.before\\:fade-rule-y::before\s*\{[^}]*linear-gradient\(to bottom/);
  assert.match(css, /\.fade-rule-y\s*\{[^}]*linear-gradient\(to bottom/);
});

test('dark: follows the page scheme (data-theme), not the OS colour scheme, and merges as its own variant', async () => {
  const css = styles.build(['dark:bg-attention-wash', 'dark:[--color-canvas:var(--color-float)]']);
  assert.ok(css.includes(".dark\\:bg-attention-wash:where([data-theme='dark'], [data-theme='dark'] *) {"));
  assert.match(css, /--color-canvas: var\(--color-float\)/);
  assert.doesNotMatch(css, /prefers-color-scheme/);
  const { cn } = await import('../src/lib/cn.ts');
  assert.equal(cn('bg-attention', 'dark:bg-attention-wash'), 'bg-attention dark:bg-attention-wash');
});

test('the composer toolbar folds (lib/toolbarFold) match the row attribute, and the More fold wins over sm:hidden', () => {
  const css = styles.build(['sm:hidden', 'sm:in-data-[fold~=more]:inline-flex', 'in-data-[fold~=model]:hidden']);
  assert.match(css, /:where\(\[data-fold~="model"\]\) \.in-data-\\\[fold\\~\\=model\\\]\\:hidden\s*\{\s*display: none/);
  // Same specificity, so the later rule decides.
  const hidden = css.indexOf('.sm\\:hidden {');
  const shown = css.indexOf(':where([data-fold~="more"]) .sm\\:in-data-');
  assert.ok(hidden >= 0 && shown > hidden, 'the More fold comes after sm:hidden');
});

test('only the activity ring and dots loop, with continuous timing even at low refresh rates', () => {
  const source = readFileSync(`${base}/index.css`, 'utf8');
  const endless = source.split('\n').filter((line) => /\binfinite\b/.test(line));
  assert.deepEqual(
    endless.map((line) => line.trim()),
    [
      '--animate-spin: spin 800ms linear infinite;',
      '--animate-breathe: breathe 1.6s ease-in-out infinite;',
      '--animate-step: step 900ms ease-in-out infinite;',
    ],
  );
});

test('under minimal motion the two marks step at most 8 times a second; full motion keeps them smooth', () => {
  const css = source('index.css');
  const durations: Record<string, number> = {};
  for (const [, name, time, unit] of css.matchAll(/--animate-(spin|breathe): \S+ ([\d.]+)(ms|s) /g))
    durations[name] = Number(time) * (unit === 's' ? 1000 : 1);
  // Each keyframe segment steps separately: spin has one segment, breathe two (0%, 50%, 100%).
  const segments: Record<string, number> = { spin: 1, breathe: 2 };
  for (const [mark, name] of [
    ['data-spinner', 'spin'],
    ['data-breathing-dot', 'breathe'],
  ]) {
    const rule = css.match(
      new RegExp(`:root\\[data-motion='minimal'\\] \\[data-live-progress\\] \\[${mark}\\] \\{([^}]*)\\}`),
    );
    assert.ok(rule, mark);
    const steps = rule[1].match(/animation-timing-function: steps\((\d+)\) !important;/);
    assert.ok(steps, `${mark} steps`);
    const perSecond = (Number(steps[1]) * segments[name] * 1000) / durations[name];
    assert.ok(perSecond <= 8, `${mark} changes ${perSecond} times a second`);
  }
  assert.match(css, /--animate-spin: spin 800ms linear infinite;/);
  assert.match(css, /--animate-breathe: breathe 1\.6s ease-in-out infinite;/);
});

test('a Thread row off the sidebar skips layout at its fixed 44px, and a collapsed sidebar stops its rings', () => {
  const sidebar = source('components/Sidebar.tsx');
  assert.match(sidebar, /'h-11 flex-col items-stretch/);
  assert.match(
    sidebar,
    /data-task-row=\{s\.id\}\s*className=\{\s*compact \? undefined : '[^']*\[contain-intrinsic-size:auto_44px\] \[content-visibility:auto\]'/,
  );
  assert.match(sidebar, /<span\s+ref=\{setEl\}\s+data-row-mark=""/);
  // App.tsx marks the collapsed sidebar aria-hidden; the rule pauses the rings under it.
  assert.match(source('App.tsx'), /aria-hidden=\{!sidebarOpen\}/);
  assert.match(
    source('index.css'),
    /\[aria-hidden='true'\] \[data-row-mark\] \[data-spinner\],[^{]*\{\s*animation-play-state: paused !important;/,
  );
});

test('the marks paused under [aria-hidden] are named, so a toggle restyles them and not every node under it', () => {
  const css = source('index.css');
  // A modal reader sets aria-hidden across the page on open and close; a bare * after it restyled every node.
  assert.doesNotMatch(css, /\[aria-hidden='true'\][^{,]*\*\s*[,{]/);
  // Settings marks the Thread pane aria-hidden: the running step dots under it stop with the rings.
  assert.match(
    css,
    /\[aria-hidden='true'\] \[data-row-mark\] \[data-spinner\],\s*\[aria-hidden='true'\] \[data-step-mark\] \[data-step-dot\] \{\s*animation-play-state: paused !important;/,
  );
  assert.equal(
    source('components/ui/spinner.tsx').match(/<span\s+data-step-dot=""\s+className="size-\[3px\] animate-step/g)
      ?.length,
    3,
  );
});

test('under minimal motion a system that asks for reduced motion keeps the live marks still', () => {
  assert.match(
    source('index.css'),
    /@media \(prefers-reduced-motion: no-preference\) \{\s*:root\[data-motion='minimal'\] \[data-live-progress\] \[data-spinner\] \{[^}]*\}\s*:root\[data-motion='minimal'\] \[data-live-progress\] \[data-breathing-dot\] \{[^}]*\}\s*\}/,
  );
});

test('the busy pause names the two marks, so toggling it on <html> restyles them and not the whole page', () => {
  const css = source('index.css');
  assert.doesNotMatch(css, /\[data-motion-busy\][^{,]*\*\s*[,{]/);
  for (const mark of ['data-spinner', 'data-breathing-dot']) {
    assert.match(
      css,
      new RegExp(
        `\\[data-motion-busy\\] \\[data-live-progress\\] \\[${mark}\\][^{]*\\{\\s*animation-play-state: paused`,
      ),
    );
  }
});

test('a table cell never breaks inside a word, so an identifier stays whole and a wide table scrolls in its box', () => {
  const css = styles.build([]);
  const cells = css.match(/\.data-table :is\(th, td\)[^{]*\{([^}]*)\}/);
  assert.ok(cells, 'the data table cell rule');
  assert.match(cells[1], /overflow-wrap: normal;/);
  assert.doesNotMatch(
    css.slice(css.indexOf('.data-table')),
    /\.data-table[^{]*\{[^}]*overflow-wrap: (anywhere|break-word)/,
  );
});

test('a panel head leaves the top pixel row to the surface under it, so a reader keeps its top highlight', () => {
  const head = styles.build([]).match(/\.panel-head\s*\{([^}]*)\}/);
  assert.ok(head, 'the panel head rule');
  assert.match(
    head[1],
    /background:\s*linear-gradient\(var\(--color-raised\), var\(--color-raised\)\) 0 1px no-repeat/,
  );
});

test("a disclosure's chevron turns with its own details, not with one it is nested in", () => {
  const css = styles.build(['[[open]>summary>&]:rotate-z-90']);
  assert.match(css, /\[open\]\s*>\s*summary\s*>\s*\.\\\[\\\[open\\\]\\>summary\\>\\&\\\]\\:rotate-z-90\s*\{/);
});

test("a wide screen's copy and its phone copy switch at one width, so exactly one of a pair shows", () => {
  const css = styles.build(['max-sm:hidden', 'sm:hidden']);
  const query = (cls) => css.match(new RegExp(`@media \\(([^)]*)\\)\\s*\\{\\s*\\.${cls}\\s*\\{\\s*display: none`))?.[1];
  const [, below] = query('max-sm\\\\:hidden')?.match(/^width < (\S+)$/) ?? [];
  assert.ok(below, 'max-sm:hidden hides below a width');
  assert.equal(query('sm\\\\:hidden'), `width >= ${below}`);
});

test('a phone stacks a facts grid, label over value, so values get the width', () => {
  assert.match(
    styles.build([]),
    /@media \(max-width: 480px\) \{\s*\.md dl\.md-facts \{\s*grid-template-columns: minmax\(0, 1fr\);/,
  );
});

test('the status strip compacts by its own width: each full copy and its compact copy switch at one container width', () => {
  assert.match(
    flat('components/StatusLine.tsx'),
    /<div ref=\{row\} className="@container\/strip flex /,
    'the strip row is the container its counts query',
  );
  for (const width of ['760px', '560px', '400px']) {
    const css = styles.build([`@max-[${width}]/strip:hidden`, `@min-[${width}]/strip:hidden`]);
    assert.match(css, new RegExp(`@container strip \\(width < ${width}\\)`), `under ${width} of strip`);
    assert.match(css, new RegExp(`@container strip \\(width >= ${width}\\)`), `from ${width} of strip`);
  }
});

test("the chosen Usage period's fill replaces the ghost tint instead of losing to it", async () => {
  const { cn } = await import('../src/lib/cn.ts');
  const ghost = source('components/ui/button.tsx').match(/ghost:\s*'([^']*)'/)[1];
  const period = flat('components/Usage.tsx').match(/PERIODS\.map\([^]*?<Button [^>]*?className="([^"]*)"/)[1];
  assert.deepEqual(
    cn(ghost, period)
      .split(' ')
      .filter((c) => c.startsWith('aria-pressed:bg-')),
    ['aria-pressed:bg-raised'],
  );
});

test("every @theme shadow is one tailwind-merge group, so a caller's shadow replaces a variant's", async () => {
  const { cn } = await import('../src/lib/cn.ts');
  const names = [...source('index.css').matchAll(/^\s*--shadow-([a-z-]+):/gm)].map((m) => m[1]);
  assert.ok(names.includes('highlight-tonal') && names.includes('thumb'), names.join(' '));
  for (const a of names)
    for (const b of names) if (a !== b) assert.equal(cn(`shadow-${a}`, `shadow-${b}`), `shadow-${b}`);
  const secondary = source('components/ui/button.tsx').match(/secondary:\s*'([^']*)'/)[1];
  assert.deepEqual(
    cn(secondary, 'shadow-float')
      .split(' ')
      .filter((c) => c.startsWith('shadow-')),
    ['shadow-float'],
  );
});

test('the parent Thread crumb shrinks in a narrow header instead of spilling over the title', async () => {
  const { cn } = await import('../src/lib/cn.ts');
  const base = source('components/ui/button.tsx').match(/buttonVariants = cva\(\s*`([^`]*)`/)[1];
  const crumb = flat('components/task/TaskHeader.tsx').match(
    /<Tip label=\{`Started by [^>]*>\s*<Button [^>]*className="([^"]*)"/,
  )[1];
  const merged = cn(base, crumb).split(' ');
  assert.ok(merged.includes('shrink') && !merged.includes('shrink-0'), merged.join(' '));
});

// happy-dom loads no stylesheet, so the DOM tests (tests/dom) assert what a user or a screen reader gets: roles, names,
// text and state attributes. How a thing looks lives here, once: [file under src, the pattern its source keeps, what the
// pattern guarantees, false when the pattern must be absent]. A restyle that changes one of these updates this table.
const LOOKS = [
  [
    'components/Sidebar.tsx',
    /'flex size-\[15px\] shrink-0 items-center justify-center rounded-full bg-canvas text-ink ring-\[1\.5px\] not-first:-ml-1 dark:bg-surface',[^<]*<ModelIcon model=\{b\.model\} className="size-\[11px\]" \/>/,
    "a Thread row's provider marks are 11px in 15px discs that overlap, on the surface tone in dark, and the OpenAI mark takes the text colour",
  ],
  [
    'components/Todos.tsx',
    /const RAIL: Record<TodoLink\['kind'\], string> = \{ loop: 'text-link'/,
    "a loop's rail beside the todo list is teal",
  ],
  ['components/Plan.tsx', /\bborder-[bt]\b/, 'the plan reader has no hairlines', false],
  ['components/ui/panel.tsx', /\bborder-[bt]\b/, "the anchored reader's parts have no hairlines", false],
  ['components/ui/reader.tsx', /\bborder-[bt]\b/, 'the anchored reader has no hairlines', false],
  [
    'components/transcript/question.tsx',
    /pending \? '[^']*\bbg-raised\b[^']*' : 'bg-tint-well'/,
    'a waiting question stays raised; only a settled one takes the darker tint-well',
  ],
  [
    'components/transcript/question.tsx',
    /answer: 'Not answered', tone: 'text-muted'/,
    'a question a stopped turn left open reads "Not answered" in muted',
  ],
  [
    'components/ui/collapse.tsx',
    /shown \|\| fading \? 'grid-rows-\[1fr\]' : 'grid-rows-\[0fr\]', fading && 'motion-reduce:grid-rows-\[0fr\]'/,
    'a closing disclosure keeps its room, except under reduced motion',
  ],
  [
    'components/ui/collapse.tsx',
    /fading && 'opacity-0 transition-opacity duration-100 /,
    'a closing disclosure fades its content over fast',
  ],
  [
    'components/ui/dialog.tsx',
    /keepMounted && !present && cn\([^)]*'\[content-visibility:hidden\]'\)/,
    'a kept, closed sheet skips its content instead of hiding it',
  ],
  [
    'components/Assist.tsx',
    /"pointer-events-none absolute inset-x-0 top-0 /,
    'the suggestion sits over the composer, out of its flow, so the composer keeps its height',
  ],
  [
    'components/Assist.tsx',
    /<span aria-hidden="true" className="line-clamp-2 /,
    'the ghost text shows at most two lines',
  ],
  [
    'components/Assist.tsx',
    /aria-label="Use suggestion" className="pointer-events-auto (?![^"]*\bhidden\b)/,
    'the Use button takes the pointer and shows on every pointer',
  ],
  [
    'components/StatusLine.tsx',
    /<span className="min-w-0 shrink-\[3\] truncate">Compacting in background<\/span>/,
    "compaction in the background is words only, in the line's muted caption",
  ],
  [
    'components/ComposerTools.tsx',
    /<Tabs\.Panel value=\{tab\} className=\{cn\('flex flex-none [^']*', sheet \? 'h-\[60dvh\]' : 'h-\[min\(440px,60vh\)\]'\)\}/,
    "every Tools tab has one fixed height: the body never takes its content's height",
  ],
  [
    'components/InlinePicker.tsx',
    /item\.disabled && 'opacity-45'/,
    'a command that cannot run is dimmed like a disabled menu item',
  ],
  [
    'components/composer/ComposerToolbar.tsx',
    /"relative flex h-7 [^"]*">\s*<div aria-hidden="true" [^>]*\/>\s*<Loading label="Loading the model catalog…" className="absolute /,
    "the catalog's Loading line sits over a bar in the pickers' 28px height, so the row does not move when they land",
  ],
  [
    'components/composer/ComposerToolbar.tsx',
    /<span className="in-data-\[fold~=execution\]:hidden"> · \{execution\}/,
    "the execution fold drops the mode's execution word",
  ],
  [
    'components/composer/ComposerToolbar.tsx',
    /in-data-\[fold~=permissions\]:hidden">\s*\{permission\}/,
    "the permissions fold drops the mode's label",
  ],
  [
    'components/composer/ComposerToolbar.tsx',
    /id="composer-mode" [^>]*className=\{cn\('[^']*\bin-data-\[fold~=more\]:hidden\b/,
    'the More fold moves the mode into More',
  ],
  [
    'components/composer/ComposerToolbar.tsx',
    /<span className="in-data-\[fold~=tuning\]:hidden">\{tuningLabel\}/,
    'the tuning fold drops the effort and context label',
  ],
  [
    'components/composer/ComposerToolbar.tsx',
    /id="composer-effort-context" [^>]*className="[^"]*\bin-data-\[fold~=more\]:hidden\b/,
    'the More fold moves effort and context into More',
  ],
  [
    'components/composer/ComposerToolbar.tsx',
    /id="composer-more" [^>]*className="[^"]*\bsm:in-data-\[fold~=more\]:inline-flex\b/,
    'the More fold shows More on a wide screen',
  ],
  [
    'components/composer/Picker.tsx',
    /data-squeeze="" className="[^"]*\bin-data-\[fold~=model\]:hidden\b/,
    "the model fold drops the model's name last",
  ],
  [
    'components/composer/ComposerToolbar.tsx',
    /data-fold="" className=\{cn\('[^']*\bdata-\[fold~=wrap\]:flex-wrap\b/,
    'the wrap fold wraps the toolbar',
  ],
  [
    'index.css',
    /\.data-table \.table-track \{[^}]*bottom: 3px;[^}]*height: 3px;[^}]*--color-viz-track[\s\S]*?padding-inline-start: calc\(var\(--lane\) \+ 28px\);[\s\S]*?\[data-compare\] \.table-track \{[^}]*width: var\(--lane\);/,
    'dense tracks sit below figures and short comparisons reserve a separate lane beside them',
  ],
  [
    'components/common/status.tsx',
    /Finished: \{ icon: CircleCheck, tone: 'text-success', rung: 'done' \}/,
    'Finished is green on its glyph',
  ],
  ['components/common/status.tsx', /rung === 'off' && 'text-muted'/, 'inactive states stay muted'],
  [
    'components/common/status.tsx',
    /Working: \{ icon: WorkingMark, tone: 'text-activity', rung: 'live' \}/,
    'Working is blue',
  ],
  [
    'components/common/status.tsx',
    /\(rung === 'live' \|\| rung === 'bad' \|\| rung === 'done'\) && tone,/,
    'a live, done or bad state colours its word',
  ],
  [
    'components/StatusLine.tsx',
    /\{elapsed && \(\s*<span className=\{cn\('shrink-0 tabular-nums', !you && 'text-muted'\)\}>/,
    "the live line's elapsed stays at every width",
  ],
  [
    'components/StatusLine.tsx',
    /you \? 'text-attention' : 'text-body'/,
    'the live line waiting on the owner is in the attention tone',
  ],
  [
    'components/StatusLine.tsx',
    /you \? 'font-semibold' : waited \? 'text-muted' : 'text-activity'/,
    'a model call past the wait threshold reads in muted words',
  ],
  [
    'components/PlacePicker.tsx',
    /data-place="" className="(?![^"]*\bflex-1\b)[^"]*\bmin-w-0\b/,
    'the place on the composer row shrinks and never grows to fill it',
  ],
  [
    'components/Sidebar.tsx',
    /<TaskTitle session=\{session\} className=\{cn\('min-w-0 flex-1 truncate /,
    "a Thread row's title stays on its one line",
  ],
  [
    'components/Sidebar.tsx',
    /<TaskTitle\s+session=\{session\}\s+className=\{cn\((?![^)]*line-clamp)[^)]*\)\}/,
    "a Thread row's title never wraps to a second line",
  ],
  [
    'components/common/status.tsx',
    /filled && \[\s*'-my-0\.5 h-5 gap-1 rounded-full px-1\.5 font-medium text-on-primary',\s*status === 'Error'\s*\? 'bg-error dark:bg-error-wash dark:text-error'\s*: 'bg-attention dark:bg-attention-wash dark:text-attention',/,
    'a solid state tag fills with its tone and reads in on-primary in light, and sits on its wash in dark, so it holds at low brightness without being the brightest thing on a black screen',
  ],
  [
    'components/Sidebar.tsx',
    /const selectedRow =\s*'bg-tint-selected text-ink [^']*'[\s\S]*?selected \? selectedRow : 'group-hover\/row:bg-fill-hover'/,
    'only the open Thread row is tinted; the others tint under the pointer',
  ],
  [
    'components/Sidebar.tsx',
    /rowClass = cn\(\s*baseRowClass,\s*'h-11 (?:(?!;)[\s\S])*?(shadow-raised|shadow-float|ring-|bg-raised|\blift\b)/,
    'a Thread row is flat on the rail: no elevation shadow, ring or raised surface',
    false,
  ],
  [
    'components/StatusLine.tsx',
    /<span className="text-body"><span className="@max-\[760px\]\/strip:hidden">\{`\$\{tally\.done\} of \$\{tally\.total\} done`\}<\/span><span className="@min-\[760px\]\/strip:hidden">\{`\$\{tally\.done\}\/\$\{tally\.total\}`\}<\/span><\/span>\s*\{working > 0 && <span className="@max-\[760px\]\/strip:hidden">[\s\S]*?<span className="@max-\[400px\]\/strip:hidden">\{' · '\}<span className="text-warning">\{`\$\{blocked\} blocked`\}<\/span><\/span><span className="[^"]*\btext-warning @min-\[400px\]\/strip:hidden"><Ban /,
    'the todo button by the strip\'s width: "3 of 6 done · 1 in progress · 1 blocked", under 760px "3/6 · 1 blocked", under 400px "3/6 ⊘1"',
  ],
  [
    'components/ComposerUsage.tsx',
    /className=\{cn\('text-caption tabular-nums in-data-\[fold~=model\]:hidden max-sm:hidden'/,
    'the Tools button: a phone or a folded row keeps the context bar without its number',
  ],
  [
    'components/BackgroundTasks.tsx',
    /\{running\}<span className="max-sm:hidden in-data-\[fold~=model\]:hidden">/,
    'the shells chip: "1 shell" on a wide screen, the number on a phone',
  ],
  [
    'components/StatusLine.tsx',
    /<span className="@max-\[760px\]\/strip:hidden">\{`Todo history \(\$\{turns\.length\}\)`\}<\/span>\s*<span className="@min-\[760px\]\/strip:hidden @max-\[400px\]\/strip:hidden">\{turns\.length\}<\/span>/,
    'the history button by the strip\'s width: "Todo history (1)", under 760px "1", under 400px the glyph alone',
  ],
  [
    'components/StatusLine.tsx',
    /items=\{subagentBlocks\(subagents\)\} className=\{cn\(running > 0 && '@max-\[560px\]\/strip:hidden'\)\} \/>\s*\{running > 0 && \(<><Blocks aria-hidden="true" items=\{subagentBlocks\(subagents\)\.filter\(\(b\) => b\.key === 'failed'\)\} className="@min-\[560px\]\/strip:hidden"\s*\/>\s*<span aria-hidden="true" className="[^"]*@min-\[560px\]\/strip:hidden"/,
    'the subagents button: every block on a wide strip and once none run; while some run a strip under 560px keeps the failed one and "3/5"',
  ],
  [
    'components/StatusLine.tsx',
    /list\?\.kind === 'carried' && 'opacity-55'/,
    "the last turn's list, not touched yet, is dimmed on the strip",
  ],
  [
    'components/StatusLine.tsx',
    /\{r\.removed && <span className="text-muted"> · removed from the list since<\/span>\}/,
    'a row since removed says so in muted words',
  ],
  [
    'components/Todos.tsx',
    /\{now && <span className="[^"]*\btext-activity">now<\/span>\}/,
    'the row the work is at is marked "now" in the activity blue',
  ],
  [
    'components/Changes.tsx',
    /<p className="[^"]*\bbreak-all\b[^"]*\btext-file-link\b[^"]*"[^>]*>\{dir\}<span className="[^"]*\bfont-semibold\b[^"]*">\{name\}<\/span>/,
    'the open file shows its whole path as a reference, wrapping rather than clipping',
  ],
  [
    'components/Changes.tsx',
    /<span className="line-clamp-2 (?![^"]*\btruncate\b)[^"]*">\s*<span className="whitespace-nowrap">\s*\{files\.length\}[\s\S]*?<span className="whitespace-nowrap">\s*<span aria-hidden="true">· <\/span>\s*<span>\s*\{viewedCount\} of \{files\.length\} viewed\s*<\/span>\s*<\/span>/,
    'the Changes head count wraps to two lines rather than clips, each fact whole with its leading dot',
  ],
  [
    'components/Subagents.tsx',
    /<ul className="flex min-w-0 flex-col">\s*\{phases\.map/,
    'subagents at work use one column that fits the conversation pane',
  ],
  [
    'components/Subagents.tsx',
    /s\.status === 'failed' \? 'text-error' : needsYou\(text\) \? 'text-warning' : 'text-muted'/,
    "a failed subagent's caption is its error, in the error tone",
  ],
  [
    'components/task/TaskHeader.tsx',
    /<div className="group\/title flex min-w-28 flex-1 /,
    "the Thread title keeps at least 7rem beside the header's buttons",
  ],
  [
    'components/common/status.tsx',
    /<span className="text-success">\s*\+<Num value=\{additions\} \/>\s*<\/span>(?:\{' '\}|\s)*<span className="text-error">\s*−<Num value=\{deletions\} \/>\s*<\/span>/,
    'line counts: added in the success tone, removed in the error tone',
  ],
  [
    'components/DataTable.tsx',
    /<section aria-label=\{\s*label \?\?\s*`Table: [^`]*`\s*\}[\s\S]*?className="(?![^"]*overflow-x-hidden)[^"]*\boverflow-auto\b[^"]*"\s*>\s*<table className="data-table w-full">/,
    'a table scrolls in its own box, down and sideways, at least as wide as the message',
  ],
  [
    'components/DataTable.tsx',
    /<section aria-label="Table" [^>]*className="(?![^"]*overflow-x-hidden)[^"]*\boverflow-auto\b[^"]*"\s*><table className="[^"]*\bw-full\b/,
    'a streaming table scrolls in its own box, down and sideways, at least as wide as the message',
  ],
  [
    'components/DataTable.tsx',
    /const alignment = \(align: CSSProperties\['textAlign'\]\) => align === 'right' \? 'text-right'/,
    'a right-aligned column is right-aligned',
  ],
  [
    'components/common/status.tsx',
    /export const BAR_BOX = '(?![^']*(shadow-|bg-raised|before:bg-))[^']*\bh-9\b/,
    "the Thread header's bar is a flat 36px box",
  ],
  [
    'components/Sidebar.tsx',
    /<header className=\{cn\(BAR_ROW[^>]*>\s*<div className="(?![^"]*(shadow-|bg-raised))[^"]*\bh-9\b/,
    "the sidebar's top row is flat on the rail, in the same 36px box",
  ],
  [
    'components/common/status.tsx',
    /rung === 'now' && !bare && \[chipVariants\(\{ tone: 'attention' \}\)/,
    "the one filled tag is the attention chip itself, and the phone's glyph-only label has none",
  ],
  [
    'components/ui/dialog.tsx',
    /export const readerPopupClass =\s*'(?![^']*border)/,
    'an anchored reader has no border: its shadow lifts it',
  ],
  [
    'components/TurnChanges.tsx',
    /label="This turn's changes" className="(?![^"]*border)/,
    "the turn's changes reader has no border",
  ],
  [
    'components/ui/button.tsx',
    /ghost:\s*'(?![^']*(?:^|\s)(?:bg-raised|shadow-))[^']*\bnot-aria-disabled:hover:bg-fill-hover\b/,
    'a ghost button has no surface or shadow at rest and takes the tonal fill on hover',
  ],
  [
    'components/ui/button.tsx',
    /sm: 'h-7 [^']*\bpointer-coarse:after:-inset-y-2\b/,
    'a small button is 28px tall and 44px to a touch',
  ],
  [
    'components/UsageButton.tsx',
    /<Button \{\.\.\.opener\} size="sm" data-account-usage="" [^>]*className=\{cn\(\s*'aria-expanded:bg-tint-selected/,
    'the Usage gauge takes a selection tint while open',
  ],
  [
    'components/UsageButton.tsx',
    /ai \? 'text-activity' : 'text-muted'[\s\S]*?local \? 'text-success' : 'text-muted'/,
    'the AI and local counts use their activity and success colors while busy and stay muted when idle',
  ],
  [
    'components/Sidebar.tsx',
    /<div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto\b/,
    'the Thread list scrolls in its own box',
  ],
  [
    'components/Sidebar.tsx',
    /<div className="max-h-\[min\(25dvh,15rem\)\] overflow-y-auto overscroll-contain">/,
    'an open shelf (Settled) scrolls on its own within a quarter of the screen, at most 15rem, so the Thread list keeps most of it',
  ],
  [
    'components/Settings.tsx',
    /\bborder border-hairline bg-raised p-5\b/,
    'a Settings section draws no card of its own inside the dialog',
    false,
  ],
  [
    'components/Settings.tsx',
    /<section hidden=\{hidden\} aria-labelledby=\{`\$\{id\}-title`\} className="flex flex-col gap-4 px-1 \[&_button\[role=combobox\]\]:w-fit \[&_button\[role=combobox\]\]:min-w-40 \[&_button\[role=combobox\]\]:max-w-80"/,
    "a Settings section's selects are as wide as their value, from 160px to at most 320px",
  ],
  [
    'components/Settings.tsx',
    /<span aria-hidden="true" className="sm:hidden"> ?System ?<\/span><span className="max-sm:sr-only">\{label\}<\/span>/,
    'Motion reads System on a phone, where four segments share the width, and keeps the name Match system',
  ],
  [
    'components/SettingsNav.tsx',
    /className="pointer-events-none sticky -bottom-6 -mt-2 -mb-6 flex h-6 shrink-0 items-end justify-end bg-linear-to-t from-canvas text-caption text-muted"/,
    'the Settings rail fades at its foot while pages are below, and the fade rests in the bottom padding at the end',
  ],
  [
    'components/composer/Picker.tsx',
    /const SHRINK =\s*'[^']*\bin-data-\[fold~=model\]:shrink-0!'/,
    'the icon-only Model picker never shrinks, so the row takes the wrap fold instead',
  ],
  [
    'components/ui/menu.tsx',
    /'max-h-\(--available-height\) max-w-\[min\(var\(--available-width\),calc\(100vw-16px\)\)\] /,
    'a menu is no wider than the screen inside its collision padding',
  ],
  [
    'components/ui/menu.tsx',
    /<span className="min-w-0 flex-1 break-words">\{uamText\(it\.label\)\}/,
    "an action's long label wraps inside the menu",
  ],
  [
    'components/Home.tsx',
    /<div className="flex min-w-0 flex-1 flex-col max-\[960px\]:basis-full /,
    "Home's title and scope take a row of their own under 960px",
  ],
  [
    'components/Usage.tsx',
    /href="#settings" className="relative [^"]*\bafter:-inset-y-1\.5 after:content-\[''\] pointer-coarse:after:-inset-y-3"/,
    "the Usage footer's Add prices takes a 24px press, 44px to a touch",
  ],
  [
    'components/Usage.tsx',
    /<button type="button" className="relative flex shrink-0 [^"]*\bafter:-inset-y-1\.5 [^"]*pointer-coarse:after:-inset-y-3" ?><Info /,
    "the Usage footer's Estimates takes a 24px press, 44px to a touch",
  ],
  [
    'components/WorktreesSettings.tsx',
    /className="relative flex min-w-0 [^"]*\bafter:-inset-y-1 [^"]*pointer-coarse:after:-inset-y-3"[^]*?<span className="min-w-0 truncate">\{w\.thread \|\| 'New thread'\}/,
    "a worktree's Thread link takes a 24px press, 44px to a touch, its name truncating inside so the hit area is not clipped",
  ],
  [
    'components/Sidebar.tsx',
    /if \(compact\) \{\s*rowClass = cn\((?:(?!\}\s*else)[\s\S])*!selected && cn\('text-muted'/,
    'a shelf row is quiet by colour',
  ],
  [
    'components/Sidebar.tsx',
    /if \(compact\) \{\s*rowClass = cn\((?:(?!\}\s*else)[\s\S])*\bopacity-/,
    'a shelf row is never quiet by opacity, so its title keeps AA',
    false,
  ],
  [
    'components/Attachments.tsx',
    /object-contain', fit \? 'w-\[min\(94vw,1400px,var\(--fit\)\)\]' : 'w-auto'\)/,
    'the lightbox scales a sized drawing up to fit, keeping its shape, and shows a picture without a size at most at its own size',
  ],
  [
    'components/transcript/shared.tsx',
    /<div className=\{cn\('[^']*\btext-stamp tabular-nums text-muted opacity-0 [^']*\bgroup-hover\/copy:opacity-100\b[^']*', side === 'left' \? 'mt-1 -mr-1 -mb-2 flex-row-reverse gap-2 pointer-coarse:gap-5'/,
    'a user message reserves space for its muted time and copy controls even before hover',
  ],
  [
    'components/ui/blocks.tsx',
    /data-tone=\{tone\} className=\{cn\('[^']*\bbg-tint-hover\b/,
    "a block's fill is neutral; its tone is on its glyph",
  ],
  [
    'components/transcript/turnHead.tsx',
    /const HEAD = '(?![^']*(\babsolute\b|opacity-0|whitespace-nowrap|\bh-6\b))[^']*\bflex-wrap\b/,
    "a turn's head is in the flow, always in view, and wraps",
  ],
  [
    'components/transcript/turnHead.tsx',
    /<span data-outcome="" className="contents">/,
    "a turn's outcome is part of its sign-off's own line",
  ],
  [
    'components/transcript/turnHead.tsx',
    /^const SIGN =\s*'(?![^']*(\babsolute\b|opacity-0))[^']*\bflex-wrap\b[^']*\bselect-none\b/m,
    "a turn's sign-off is in the flow, always in view, wraps, and stays out of a copied selection",
  ],
  [
    'index.css',
    /\.md > p:has\(\+ \.md-sign:not\(:empty\)\) \{\s*display: inline;/,
    "a turn's sign-off follows the last paragraph's last words",
  ],
  [
    'components/Receipts.tsx',
    /aria-label="Claims with no record in this turn" className="[^"]*\bbasis-full\b/,
    'the claims with no record take a line of their own',
  ],
  [
    'components/transcript/tools.tsx',
    /<span className="max-sm:hidden">\{result\.passed\} passed · <\/span>\{result\.failed\} failed/,
    "a phone keeps a step's failures alone",
  ],
  [
    'components/transcript/timeline.tsx',
    /item.kind === 'assistant'\)\s+return \(\s+<StepFrame[^]*?icon=\{<Signpost[^]*?edge=\{edge\}[^]*?<Turn item=\{item\}[^>]* note \/>/,
    'progress notes sit on the Activity rail with their signpost and note style',
  ],
  [
    'components/transcript/stepFrame.tsx',
    /'w-px bg-hairline-strong'[^]*?!edge.first && line[^]*?!edge.last && line/,
    'the Activity rail links the first step to the last with a hairline',
  ],
  [
    'components/transcript/messages.tsx',
    /data-note=\{note \? '' : undefined\}\s+className=\{\s*note \? 'min-w-0 text-ui text-muted [^']*' : 'min-w-0 text-chat text-body'\s*\}/,
    'a note is 14px and muted, never faint; a whole reply keeps the chat size',
  ],
  [
    'components/transcript/turnHead.tsx',
    /failures\.map\(\(p\) => \(?<span className="[^"]*\btext-error"/,
    "a running turn's failures on its head are in the error tone",
  ],
  ['components/common/status.tsx', /Error: \{ icon: TriangleAlert, tone: 'text-error', rung: 'bad' \}/, 'Error is red'],
  [
    'components/ui/dialog.tsx',
    /const popupClass =[^;]*'relative flex [^']*\bw-full min-w-0 max-w-sheet\b/,
    'a dialog never grows past the screen for a row that cannot shrink (a long folder path): its rows truncate',
  ],
  [
    'components/task/TaskConversation.tsx',
    /aria-label="Conversation"[^>]*className="[^"]*\bfocus-visible:not-data-keyed:outline-none data-keyed:outline-1 data-keyed:-outline-offset-1\b/,
    "the conversation's focus mark shows only for keyboard focus, as a 1px line inside its box, so the header and the pane edge do not clip it",
  ],
  [
    'components/StatusLine.tsx',
    /'min-w-0 truncate @max-\[400px\]\/strip:line-clamp-2 @max-\[400px\]\/strip:whitespace-normal /,
    'on a phone strip the live phase wraps to two lines instead of being cut to "Wa…"',
  ],
  [
    'components/StatusLine.tsx',
    /const STRIP =\s*'[^']*@max-\[400px\]\/strip:gap-1\.5 @max-\[400px\]\/strip:px-1\.5'/,
    'a phone strip tightens its buttons so the live line keeps its room',
  ],
  [
    'components/WorktreesSettings.tsx',
    /const card = '(?![^']*(?:bg-raised|shadow-|border))[^']*'/,
    'Projects & worktrees draws no card of its own inside the dialog, as the other Settings pages',
  ],
  [
    'components/Sidebar.tsx',
    /data-badge="working"\s+className=\{cn\(\s*iconBadgeClass,\s*'border border-activity bg-rail text-activity'/,
    'the rail counts differ in shape: Working is a ring',
  ],
  [
    'components/Sidebar.tsx',
    /className=\{cn\(iconBadgeClass, 'bg-attention', rail && '-top-2\.5'\)\}/,
    'the rail counts differ in shape: Needs you is a filled circle',
  ],
  [
    'components/Sidebar.tsx',
    /'flex h-4\.5 min-w-4\.5 shrink-0 items-center justify-center rounded-\[4px\] bg-positive /,
    'the rail counts differ in shape: Can settle is a square',
  ],
  [
    'components/Subagents.tsx',
    /BADGE_TEXT/,
    "a subagent's name is ink, never an identity hue that reads as a state; the identity dot keeps the hue",
    false,
  ],
  [
    'App.tsx',
    /label="Settings"[\s\S]*?className="[^"]*\bbg-canvas\b[^"]*\bdark:\[--color-canvas:var\(--color-float\)\]/,
    'the Settings dialog reads raised in dark, like the Tools popover, and stays on the canvas tone in light',
  ],
  [
    'components/SettingsNav.tsx',
    /on && 'bg-tint-selected font-semibold text-ink hover:bg-tint-selected'/,
    'the open Settings page is marked in the warm selection tone',
  ],
  [
    'components/FilePreview.tsx',
    /title=\{`Preview \$\{target\.name\}`\}[^>]*?className=\{cn\('min-h-64 flex-1 bg-\[#fff\]/,
    'an HTML preview sits on white in either theme, so a page with no colours of its own stays readable',
  ],
  [
    'components/PlacePicker.tsx',
    /<span className="max-sm:sr-only">\{remote \? 'Remote' : 'Local'\}<\/span>/,
    'on a phone Local and Remote keep their glyph alone, leaving the new worktree its base branch name',
  ],
  [
    'components/PlacePicker.tsx',
    /<GitBranchPlus aria-hidden="true" className=\{cn\('text-muted', worktree && 'max-sm:hidden'\)\} \/>/,
    "on a phone a new worktree's branch button drops its glyph for the base branch name",
  ],
  [
    'components/SettingsNav.tsx',
    /id=\{`\$\{id\}-\$\{page\.id\}-values`\} aria-hidden="true" className="line-clamp-2 text-caption text-muted"/,
    "on a phone a Settings page's values take two lines before they are cut",
  ],
  [
    'components/Sidebar.tsx',
    /rail \? 'absolute -top-2\.5 right-1 h-4 min-w-4 after:inset-x-0' : 'relative -mt-1 -ml-1 self-start after:left-0 after:-right-1\.5'/,
    "the can-settle count's tap area reaches 24px wide on the side away from New thread",
  ],
  [
    'components/Changes.tsx',
    /className="group\/line relative inline-flex min-h-\[1lh\] w-full/,
    'a diff gutter comment button is a whole line tall, a removed line without a number too',
  ],
  [
    'components/Changes.tsx',
    /<mark\s+key=\{i\}\s+className=\{cn\(\s+'rounded-xs text-inherit underline decoration-2 underline-offset-3',/,
    "a changed word in a diff line is underlined in the line's colour as well as tinted",
  ],
];

test('a selected row, chip or rail item is the warm tint-selected tone; the cool selection blue is only for selected text', () => {
  const src = new URL('../src/', import.meta.url);
  const users = readdirSync(src, { recursive: true })
    .filter((f) => String(f).endsWith('.tsx') && /\bbg-selection\b/.test(readFileSync(new URL(String(f), src), 'utf8')))
    .map(String);
  // The chart's range slider track is a track, not a selected surface.
  assert.deepEqual(users, ['components/EChart.tsx']);
});

test('the looks the DOM tests cannot see stay where they are set', () => {
  const broken = LOOKS.filter(
    ([file, pattern, , present = true]) => (pattern.test(source(file)) || pattern.test(flat(file))) !== present,
  ).map(([file, , why]) => `${file}: ${why}`);
  assert.deepEqual(broken, []);
});

test('no tone of purple: working and loading are blue, in light and dark; identity tones and charts hold no violet', () => {
  const hue = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    const max = Math.max(r, g, b);
    const d = max - Math.min(r, g, b);
    if (!d) return 0;
    const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return (h * 60 + 360) % 360;
  };
  const tokens = [...source('index.css').matchAll(/--color-activity(?:-wash)?: (#[0-9a-f]{6});/g)].map((m) => m[1]);
  assert.equal(tokens.length, 4, 'activity and its wash, in light and dark');
  // No tone of purple anywhere in the UI's own colours: tokens, chart fallbacks, file marks.
  const files = ['index.css', 'lib/chart.ts', 'lib/fileMarks.tsx'];
  const purple = files.flatMap((file) =>
    [...source(file).matchAll(/#([0-9a-fA-F]{6})\b/g)]
      .map((m) => `#${m[1].toLowerCase()}`)
      .filter((hex) => {
        const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
        return Math.max(r, g, b) - Math.min(r, g, b) > 20 && hue(hex) >= 250 && hue(hex) <= 335;
      })
      .map((hex) => `${file} ${hex} (hue ${Math.round(hue(hex))})`),
  );
  assert.deepEqual(purple, []);
  assert.doesNotMatch(source('index.css'), /--color-badge-violet/);
  assert.doesNotMatch(source('lib/subagents.ts'), /IDENTITY_TONES = \[[^\]]*'violet'/);
});
