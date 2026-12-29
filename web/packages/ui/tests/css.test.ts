import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { compile } from '@tailwindcss/node';
import { palettes } from './palettes.ts';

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

test('a pane that holds much has an opaque background and nothing in it that comes into view unpainted', () => {
  // Without a background of its own the browser draws the whole page again for each step of a scroll: 18 pictures a
  // second in place of 59 on a machine without a graphics card.
  assert.match(source('components/Sidebar.tsx'), /overflow-y-auto overscroll-contain bg-rail [^"]*">\s*\{body\}/);
  assert.match(source('components/changes/openFile.tsx'), /data-diff-scroller=""\s+className="[^"]*\bbg-canvas[ "]/);
  assert.match(source('components/task/TaskConversation.tsx'), /\bbg-canvas overflow-x-hidden overflow-y-auto\b/);
  // Such a pane scrolls without the page's thread, which paints a skipped row or slice too late.
  assert.doesNotMatch(source('components/sidebar/row.tsx'), /content-visibility/);
  assert.match(source('index.css'), /\.diff \.slice:not\(\.painted\) \{\s*content-visibility: auto;/);
});

test('a Thread row has one height in each place, and a collapsed sidebar stops its rings', () => {
  const sidebar = source('components/sidebar/rowContent.tsx');
  assert.match(sidebar, /place === 'list' && !group && 'h-\[52px\] /);
  assert.match(sidebar, /group && 'h-\[62px\] /);
  assert.match(sidebar, /place === 'pinned' && 'h-\[34px\] pointer-coarse:h-11'/);
  assert.match(sidebar, /place === 'child' && 'h-8 pointer-coarse:h-11'/);
  assert.match(sidebar, /<span\s+ref=\{setEl\}\s+data-row-mark=""/);
  // SidebarColumn.tsx marks the collapsed sidebar aria-hidden; the rule pauses the rings under it.
  assert.match(source('components/app/SidebarColumn.tsx'), /aria-hidden=\{!sidebarOpen\}/);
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
    'components/sidebar/rowContent.tsx',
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
    /pending && 'flex w-fit flex-col gap-1\.5 rounded-md bg-raised px-3\.5 py-3 shadow-raised'/,
    'a waiting question stays raised; a settled one is a quiet line without a box',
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
    'components/composer/PermissionMenu.tsx',
    /className=\{cn\(\s*'whitespace-pre',\s*p\.tone \?\? '@max-md\/toolbar:hidden',/,
    'in a narrow row the permission button keeps only its risky words (Allow all, Autopilot): Safe is the shield alone',
  ],
  [
    'components/composer/ComposerToolbar.tsx',
    /data-composer-foot=""\s+className=\{cn\(\s*'[^']*@max-\[7rem\]\/room:hidden @max-\[11rem\]\/room:\[&_\.truncate\]:sr-only'/,
    'in a narrow composer the branch gives way first: to its glyph, with its name for screen readers, then whole',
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
    /\(plain \|\| rung !== 'now'\) && rung !== 'off' && tone,/,
    'a live, done or bad state colours its word',
  ],
  [
    'components/PlacePicker.tsx',
    /data-place="" className="(?![^"]*\bflex-1\b)[^"]*\bmin-w-0\b/,
    'the place on the composer row shrinks and never grows to fill it',
  ],
  [
    'components/sidebar/rowContent.tsx',
    /<TaskTitle\s+session=\{session\}\s+className=\{cn\(\s*'max-w-max min-w-0 flex-\[1_1_120px\] truncate'/,
    "a one-line Thread row's title stays on its line",
  ],
  [
    'components/sidebar/rowContent.tsx',
    /<TaskTitle\s+session=\{session\}\s+className=\{cn\((?![^)]*line-clamp)[^)]*\)\}/,
    "a Thread row's title never wraps to a second line",
  ],
  [
    'components/sidebar/rowContent.tsx',
    /<StateLabel(?:(?!\/>)[\s\S])*\bplain\b/,
    'a state on a Thread row is coloured text without a fill',
  ],
  [
    'components/task/TabStrip.tsx',
    /chosen\s*\? '[^']*\bforced-chosen'\s*: '[^']*\bforced-edge'/,
    'in forced colours the tab in front of a side panel has the thick edge and the others the thin one',
  ],
  [
    'components/task/TabStrip.tsx',
    /role="tab"(?:(?!onClick)[\s\S])*\bpointer-coarse:min-w-11\b/,
    'a side panel tab with a short name is 44px wide to a touch',
  ],
  [
    'components/FilePreview.tsx',
    /<PanelClose (?:(?!\/>)[\s\S])*\bsize=/,
    "a file's Close is as big as that of every panel: no hit area over its neighbour",
    false,
  ],
  [
    'components/sidebar/row.tsx',
    /const selectedRow =\s*'bg-tint-selected text-ink [^']*'[\s\S]*?selected \? selectedRow : 'group-hover\/row:bg-fill-hover'/,
    'only the open Thread row is tinted; the others tint under the pointer',
  ],
  [
    'components/sidebar/row.tsx',
    /rowClass = cn\(\s*threadRowClass\(line\),(?:(?!;)[\s\S])*?(shadow-raised|shadow-float|ring-|bg-raised|\blift\b)/,
    'a Thread row is flat on the rail: no elevation shadow, ring or raised surface',
    false,
  ],
  [
    'components/sidebar/tree.tsx',
    /data-branch=\{thread\.id\} className="my-1\.5 rounded-md bg-raised p-1 shadow-raised"/,
    'a Thread and those it started are one raised card',
  ],
  [
    'components/sidebar/tree.tsx',
    /pinned\.length > 0 && \(\s*<div className="mb-2\.5 rounded-md bg-fill p-1 pt-0">/,
    'the pinned Threads lie in a tray of their own tone',
  ],
  [
    'components/Todos.tsx',
    /\{now && <span className="[^"]*\btext-activity">now<\/span>\}/,
    'the row the work is at is marked "now" in the activity blue',
  ],
  [
    'components/changes/openFile.tsx',
    /<p className="[^"]*\bbreak-all\b[^"]*"[^>]*>\{dir\}<span className="[^"]*\bfont-semibold\b[^"]*">\{name\}<\/span>/,
    'the open file shows its whole path, wrapping rather than clipping',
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
    /<span className="text-diff-add-text">\s*\+<Num value=\{additions\} \/>\s*<\/span>[\s\S]*?<span className="text-diff-del-text">\s*−<Num value=\{deletions\} \/>\s*<\/span>/,
    'line counts: added and removed in the text colours of a diff',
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
    /rung === 'now' && !bare && !plain && \[chipVariants\(\{ tone: 'attention' \}\)/,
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
    /coarseHit = 'pointer-coarse:after:inset-\[min\(0px,calc\(50%-22px\)\)\]';[^]*?sm: `h-7 [^`]*\$\{coarseHit\}`/,
    'a small button is 28px tall and 44px to a touch',
  ],
  [
    'components/UsageButton.tsx',
    /<Button \{\.\.\.opener\} size="sm" data-account-usage="" [^>]*className=\{cn\(\s*'aria-expanded:bg-tint-selected/,
    'the Usage gauge takes a selection tint while open',
  ],
  [
    'components/Sidebar.tsx',
    /<div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto\b/,
    'the Thread list scrolls in its own box',
  ],
  [
    'components/sidebar/shelf.tsx',
    /<div className="max-h-\[min\(25dvh,15rem\)\] overflow-y-auto overscroll-contain">/,
    'an open shelf (Settled) scrolls on its own within a quarter of the screen, at most 15rem, so the Thread list keeps most of it',
  ],
  [
    'components/settings/parts.tsx',
    /\bborder border-hairline bg-raised p-5\b/,
    'a Settings section draws no card of its own inside the dialog',
    false,
  ],
  [
    'components/settings/parts.tsx',
    /<section hidden=\{hidden\} aria-labelledby=\{`\$\{id\}-title`\} className="flex flex-col gap-4 px-1 \[&_button\[role=combobox\]\]:w-fit \[&_button\[role=combobox\]\]:min-w-40 \[&_button\[role=combobox\]\]:max-w-80"/,
    "a Settings section's selects are as wide as their value, from 160px to at most 320px",
  ],
  [
    'components/settings/browser.tsx',
    /<span aria-hidden="true" className="sm:hidden"> ?System ?<\/span><span className="max-sm:sr-only">\{label\}<\/span>/,
    'Motion reads System on a phone, where four segments share the width, and keeps the name Match system',
  ],
  [
    'components/SettingsNav.tsx',
    /list \? '-bottom-6 -mb-6 h-6' : '-bottom-4 -mb-4 h-4'/,
    'the Settings rail fades at its foot while pages are below, and the fade rests in the bottom padding at the end',
  ],
  [
    'components/ui/floating.ts',
    /'max-h-\(--available-height\) max-w-\[min\(var\(--available-width\),calc\(100vw-16px\)\)\] /,
    'a menu is no wider than the screen inside its collision padding',
  ],
  [
    'components/ui/menu.tsx',
    /<span className="min-w-0 flex-1 break-words">\{it\.label\}/,
    "an action's long label wraps inside the menu",
  ],
  [
    'components/Home.tsx',
    /<div className="flex min-w-0 flex-1 flex-col max-\[960px\]:basis-full /,
    "Home's title and scope take a row of their own under 960px",
  ],
  [
    'components/settings/worktree-rows.tsx',
    /href=\{entry\.url\}[^>]*\bpointer-coarse:min-h-11\b/,
    'the link to the request that keeps a branch is 44px high to a touch',
  ],
  [
    'components/RemoteNotice.tsx',
    /<output className="[^"]*\bpointer-coarse:py-2\b[^>]*>[^]*<span className="[^"]*\bpointer-coarse:gap-2\b/,
    "the 44px of the notice's two buttons stay in the line and do not meet",
  ],
  [
    'components/Usage.tsx',
    /<PanelFoot className="[^"]*\bpointer-coarse:gap-y-7\.5 [^"]*\bmax-\[959px\]:flex-wrap\b/,
    'the lines of the Usage footer stand 30px apart to a touch: the 44px of two of its controls do not meet',
  ],
  [
    'components/Usage.tsx',
    /href="#settings" className=\{cn\(\s*"relative [^"]*\bafter:-inset-y-1\.5 after:content-\[''\]",\s*coarseHit/,
    "the Usage footer's Add prices takes a 24px press, 44px to a touch",
  ],
  [
    'components/Usage.tsx',
    /<button type="button" className=\{cn\(\s*"relative flex shrink-0 [^"]*\bafter:-inset-y-1\.5 [^"]*",\s*coarseHit,?\s*\)\} ?><Info /,
    "the Usage footer's Estimates takes a 24px press, 44px to a touch",
  ],
  [
    'components/settings/worktree-rows.tsx',
    /"relative flex min-w-0 [^"]*\bafter:-inset-y-1 [^"]*",\s*coarseHit,[^]*?<span className="min-w-0 truncate">\{entry\.thread \|\| 'New thread'\}/,
    "a worktree's Thread link takes a 24px press, 44px each way to a touch, its name truncating inside so the hit area is not clipped",
  ],
  [
    'components/sidebar/row.tsx',
    /if \(compact\) \{\s*rowClass = cn\((?:(?!\}\s*else)[\s\S])*!selected && cn\('text-muted'/,
    'a shelf row is quiet by colour',
  ],
  [
    'components/sidebar/row.tsx',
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
    /side === 'left'\s*\? cn\('absolute right-full bottom-0 mr-1 flex-row-reverse', !asides && 'pointer-coarse:hidden'\)/,
    "a user message's controls take no room: beside the bubble until hover or focus, a long-press menu on touch",
  ],
  [
    'components/ui/blocks.tsx',
    /data-tone=\{tone\} className=\{cn\('[^']*\bbg-tint-hover\b/,
    "a block's fill is neutral; its tone is on its glyph",
  ],
  [
    'components/transcript/turnHead.tsx',
    /^const END =\s*'(?![^']*(\babsolute\b|opacity-0|flex-wrap))[^']*\bh-6\b[^']*\bwhitespace-nowrap\b/m,
    "a turn's end line is in the flow, always in view, and one row that never wraps",
  ],
  [
    'components/transcript/turnHead.tsx',
    /<span key="files" className="relative z-\[1\] flex shrink-0">/,
    "the files part of a turn's end line sits above the button that opens the details",
  ],
  [
    'components/transcript/turnHead.tsx',
    /const ACTIONS =\s*'flex shrink-0 opacity-0 transition-opacity duration-100 has-\[\[aria-expanded=true\]\]:opacity-100 pointer-coarse:opacity-100';\s*const BLOCK_ACTIONS = cn\(ACTIONS, 'group-hover\/turn:opacity-100 focus-within:opacity-100'\)/,
    "a turn's copy and menu end its line on hover, on focus and on touch",
  ],
  [
    'index.css',
    /\.md-callout \{(?![^}]*background)[^}]*border-left: 2px solid var\(--callout-tone\);/,
    'a callout is a coloured left rule with its text, not a filled box',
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
    'components/transcript/turnFacts.tsx',
    /p\.tone === 'error' && 'text-error'/,
    "a turn's failures in its details are in the error tone",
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
    'components/settings/worktrees.tsx',
    /const card = '(?![^']*(?:bg-raised|shadow-|border))[^']*'/,
    'Projects & worktrees draws no card of its own inside the dialog, as the other Settings pages',
  ],
  [
    'components/sidebar/working.tsx',
    /const RingCount[^]*?<WorkingMark className="absolute inset-0 size-full" \/>/,
    'the rail counts differ in shape: Working is a ring',
  ],
  [
    'components/sidebar/controls.tsx',
    /className=\{cn\(iconBadgeClass, 'bg-attention-fill text-on-attention-fill', rail && '-top-2\.5'\)\}/,
    'the rail counts differ in shape: Needs you is a filled circle',
  ],
  [
    'components/sidebar/controls.tsx',
    /className=\{cn\(iconBadgeClass, '-top-2\.5 rounded-\[4px\] bg-positive text-on-positive'\)\}/,
    'the rail counts differ in shape: Can settle is a square',
  ],
  ['components/Subagents.tsx', /\bbg-badge-/, "a subagent's mark is its number: a hue would read as a state", false],
  ['components/Subagents.tsx', /BADGE_TEXT/, "a subagent's name is ink, never a hue that reads as a state", false],
  [
    'components/app/SettingsAndRoutines.tsx',
    /label="Settings"[\s\S]*?className="[^"]*\bbg-canvas\b[^"]*\bdark:\[--color-canvas:var\(--color-float\)\]/,
    'the Settings dialog reads raised in dark, like the Tools popover, and stays on the canvas tone in light',
  ],
  [
    'components/SettingsNav.tsx',
    /on && 'bg-tint-selected font-semibold text-ink hover:bg-tint-selected forced-chosen'/,
    'the open Settings page is marked in the warm selection tone, and by an edge in forced colours',
  ],
  [
    'components/FilePreview.tsx',
    /title=\{`Preview \$\{target\.name\}`\}[^>]*?className=\{cn\('min-h-64 flex-1', published \? 'bg-canvas' : 'bg-\[#fff\]'/,
    'an HTML preview sits on white in either theme, so a page with no colours of its own stays readable; a published page gets those of the theme',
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
    'components/changes/hunk.tsx',
    /className="group\/line relative inline-flex min-h-\[1lh\] w-full/,
    'a diff gutter comment button is a whole line tall, a removed line without a number too',
  ],
  [
    'components/changes/hunk.tsx',
    /<mark\s+key=\{i\}\s+className=\{cn\(\s+'rounded-xs text-inherit underline decoration-2 underline-offset-3',/,
    "a changed word in a diff line is underlined in the line's colour as well as tinted",
  ],
  [
    'components/settings/models.tsx',
    /<Note tone="warn">\s*\{p\.custom\.api_key_env/,
    'a missing key is amber on Models as on Custom providers: nothing is lost, so it is not red',
  ],
  [
    'components/WorkColumn.tsx',
    /aria-label="Work"\s+hidden=\{hidden\}\s+data-work-column=""\s+className=\{cn\(\s*'relative flex shrink-0 flex-col',\s*tabs \? 'w-\[var\(--panel-w,var\(--details-slot\)\)\]' : 'w-78 border-l border-hairline',/,
    'the work column is 312px wide, parted from the conversation by one hairline and no box; as a tab it is as wide as the panels',
  ],
  [
    'components/workColumn/todos.tsx',
    /current \? 'font-semibold text-ink' : t\.status === 'done' \? 'text-muted' : 'text-body'/,
    'the todo the work is at is in ink at weight 600; done rows are muted',
  ],
  ...['WorkColumn.tsx', ...readdirSync(`${base}/components/workColumn`).map((file) => `workColumn/${file}`)].map(
    (file) => [
      `components/${file}`,
      /\b(?:shadow-|bg-raised|rounded-lg)/,
      'the work column is flat: no card, raised surface or shadow',
      false,
    ],
  ),
  [
    'components/changes/head.tsx',
    /<span className="min-w-0 flex-1 truncate text-caption tabular-nums text-muted">\s*\{files\.length\}/,
    'the Changes head count stays on one line, its later facts leaving first in a narrow panel',
  ],
  [
    'components/changes/filesPane.tsx',
    /className="mx-3 mb-2 self-start whitespace-nowrap /,
    "the file filter's labels never wrap to a second line",
  ],
  ...['files', 'openFile'].map((part) => [
    `components/changes/${part}.tsx`,
    /\btext-warning" title=\{risk\.detail\}/,
    'a file to look at with care is amber: red is for what is lost',
  ]),
  [
    'components/Projects.tsx',
    /\bbg-primary\b/,
    "the steps of Add project wear the main button's ink blue, not black",
    false,
  ],
  [
    'components/common/status.tsx',
    /success: 'bg-positive',/,
    'the dot of a good state is a green that a person sees as green',
  ],
  [
    'components/Attachments.tsx',
    /className=\{cn\(cls, 'opacity-/,
    'an attachment without a stored copy keeps the contrast of its words',
    false,
  ],
  [
    'components/ui/menu.tsx',
    /it\.detail && 'items-start \[&>svg\]:mt-0\.5'/,
    'the icon of a menu item with two lines stands beside the first',
  ],
  [
    'components/workColumn/parts.tsx',
    /px-2 text-caption font-semibold pointer-coarse:h-11'/,
    'a head of the work column that opens something is 44px high on touch, as the rows under it',
  ],
  [
    'components/ProjectPicker.tsx',
    /const ROW_ICON = 'text-muted pointer-coarse:w-11';/,
    "a Project row's icon buttons in Search are 44px wide on touch: their hit areas do not overlap",
  ],
  [
    'components/FolderPicker.tsx',
    /'max-w-full px-1 font-normal pointer-coarse:min-w-11'/,
    'a short folder of the path is 44px wide on touch',
  ],
  [
    'components/task/TaskHeader.tsx',
    /return <StateLabel status=\{settled \? 'Settled' : 'Archived'\} className="ml-1 max-sm:hidden" \/>/,
    "a phone says Settled or Archived once, in the composer's row, and the title has the room",
  ],
  [
    'components/changes/filesPane.tsx',
    /'max-h-\[40%\] shrink-0 overflow-y-auto [^']*'[\s\S]*openFile \? 'min-h-20' : 'min-h-40'/,
    'in a low window (a page at 200%) the list of Changes stays in its place, not over the open file',
  ],
  [
    'components/StartPicker.tsx',
    /after && 'min-w-0 shrink'/,
    '"Start now" is never cut; only the name of a Thread to wait for gives way',
  ],
];

test('no control hides its focus ring for good and then asks for it on the keyboard: outline-hidden wins, and the ring never shows', () => {
  const css = styles.build(['outline-hidden', 'focus-visible:outline-2']);
  assert.match(css, /\.outline-hidden \{\s*--tw-outline-style: none;/);
  assert.match(css, /outline-style: var\(--tw-outline-style\);/);
  const src = new URL('../src/', import.meta.url);
  const hidden = readdirSync(src, { recursive: true })
    .map(String)
    .filter((f) => /\.tsx?$/.test(f))
    .filter((f) =>
      [...readFileSync(new URL(f, src), 'utf8').matchAll(/["'`][^"'`\n]*\boutline-hidden\b[^"'`\n]*["'`]/g)].some(
        ([text]) => /focus-visible\]?:outline-\d/.test(text),
      ),
    );
  assert.deepEqual(hidden, []);
});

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

test('no tone of purple in any look: working and loading are blue; charts hold no violet', () => {
  const hue = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    const max = Math.max(r, g, b);
    const d = max - Math.min(r, g, b);
    if (!d) return 0;
    const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return (h * 60 + 360) % 360;
  };
  for (const { name, tokens } of palettes) {
    const working = hue(tokens.activity);
    assert.ok(working >= 200 && working < 250, `${name}: activity is blue, not hue ${Math.round(working)}`);
  }
  const isPurple = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    return Math.max(r, g, b) - Math.min(r, g, b) > 20 && hue(hex) >= 250 && hue(hex) <= 335;
  };
  // No tone of purple anywhere: what the looks give each token, and the UI's own colours (chart fallbacks, file marks).
  const files = ['index.css', 'lib/chart.ts', 'lib/fileMarks.tsx'];
  const colours = [
    ...palettes.flatMap(({ name, tokens }) =>
      Object.entries(tokens)
        .filter(([, colour]) => colour.startsWith('#'))
        .map(([token, colour]) => [`${name} ${token}`, colour]),
    ),
    ...files.flatMap((file) =>
      [...source(file).matchAll(/#([0-9a-fA-F]{6})\b/g)].map((m) => [file, `#${m[1].toLowerCase()}`]),
    ),
  ];
  assert.deepEqual(
    colours.filter(([, hex]) => isPurple(hex)).map(([where, hex]) => `${where} ${hex} (hue ${Math.round(hue(hex))})`),
    [],
  );
  assert.doesNotMatch(source('index.css'), /--color-badge-violet/);
});
