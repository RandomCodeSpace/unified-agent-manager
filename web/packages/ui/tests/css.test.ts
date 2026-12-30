import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { compile } from '@tailwindcss/node';
import { palettes } from './palettes.ts';

const base = fileURLToPath(new URL('../src', import.meta.url));
const styles = await compile(readFileSync(`${base}/index.css`, 'utf8'), { base, onDependency() {} });
const source = (file) =>
  readFileSync(file.startsWith('@nodaic/') ? fileURLToPath(import.meta.resolve(file)) : `${base}/${file}`, 'utf8');
const flat = (file) =>
  source(file)
    .replace(/\s+/g, ' ')
    .replace(/\( /g, '(')
    .replace(/ \)/g, ')')
    .replace(/,\)/g, ')')
    .replace(/> </g, '><')
    .replace(/> \{/g, '>{')
    .replace(/\} </g, '}<');

test('dark: follows the page scheme (data-theme), not the OS colour scheme, and merges as its own variant', async () => {
  const css = styles.build(['dark:bg-canvas', 'dark:[--color-canvas:var(--color-float)]']);
  assert.ok(css.includes(".dark\\:bg-canvas:where([data-theme='dark'], [data-theme='dark'] *) {"));
  assert.match(css, /--color-canvas: var\(--color-float\)/);
  assert.doesNotMatch(css, /prefers-color-scheme/);
  const { cn } = await import('../src/lib/cn.ts');
  assert.equal(cn('bg-error', 'dark:bg-canvas'), 'bg-error dark:bg-canvas');
});

test('no movement of UAM is its own: each endless one is a mark of Nodaic', () => {
  assert.doesNotMatch(source('index.css'), /\binfinite\b|@keyframes|\banimation:/);
});

test('under minimal motion the ring steps at most 8 times a second; full motion keeps it smooth', () => {
  // The ring is Nodaic's Spinner; `data-nd-motion` (lib/motion.ts) says how it moves: steps for Minimal, none for Off.
  const spinner = source('@nodaic/ui/css/spinner.css');
  const turn = Number(
    spinner.match(/:where\([^)]*\[data-nd-motion=steps\][^)]*\) \.nd-spinner\{animation-duration:([\d.]+)s\}/)?.[1],
  );
  const steps = Number(
    spinner.match(/\[data-nd-motion=steps\] \.nd-spinner\{animation-timing-function:steps\((\d+)/)?.[1],
  );
  assert.ok(steps > 0 && turn > 0, 'the ring steps');
  assert.ok(steps / turn <= 8, `the ring changes ${steps / turn} times a second`);
  assert.match(spinner, /\.nd-spinner\{[^}]*animation:var\(--nd-marks-name,nd-turn\) \.8s linear infinite/);
  assert.match(source('components/ui/spinner.tsx'), /<NodaicSpinner tone=/);
});

test('a pane that holds much has an opaque background and nothing in it that comes into view unpainted', () => {
  // Without a background of its own the browser draws the whole page again for each step of a scroll: 18 pictures a
  // second in place of 59 on a machine without a graphics card.
  assert.match(source('components/Sidebar.tsx'), /overflow-y-auto overscroll-contain bg-rail [^"]*">\s*\{body\}/);
  // The diff of an open file scrolls in Nodaic's Diff, on a ground of its own.
  assert.match(source('components/changes/fileView.tsx'), /scroll="box"/);
  assert.match(source('@nodaic/ui/css/diff.css'), /\.nd-diff-view\{[^}]*background:var\(--nd-surface\)/);
  assert.match(
    source('@nodaic/chat/css/conversation.css'),
    /\.nd-conversation-view\{[^}]*background:var\(--nd-surface\)/,
  );
  // Such a pane scrolls without the page's thread, which paints a skipped row or slice too late.
  assert.doesNotMatch(source('components/sidebar/row.tsx'), /content-visibility/);
});

test('a collapsed sidebar stops the rings of its rows', () => {
  assert.match(source('components/sidebar/rowContent.tsx'), /<span\s+ref=\{setEl\}\s+data-row-mark=""/);
  // PageFrame marks the closed sidebar aria-hidden; the rule pauses the rings under it.
  assert.match(source('components/app/PageFrame.tsx'), /aria-hidden=\{!open \|\| undefined\}/);
  assert.match(source('index.css'), /\[aria-hidden='true'\] \[data-row-mark\],/);
});

test('the marks paused under [aria-hidden] are named, so a toggle restyles them and not every node under it', () => {
  const css = source('index.css');
  // A modal reader sets aria-hidden across the page on open and close; a bare * after it restyled every node.
  assert.doesNotMatch(css, /\[aria-hidden='true'\][^{,]*\*\s*[,{]/);
  // Settings marks the Thread pane aria-hidden: the running step dots under it stop with the rings.
  assert.match(css, /\[aria-hidden='true'\] \[data-step-mark\] \{\s*--nd-marks: paused;/);
  assert.match(source('components/Subagents.tsx'), /<Spinner kind="dots" tone="info" data-step-mark="" /);
});

test('a system that asks for reduced motion slows the ring; Off keeps the live marks still', () => {
  const spinner = source('@nodaic/ui/css/spinner.css');
  assert.match(
    spinner,
    /@media \(prefers-reduced-motion:reduce\)\{\.nd-spinner:where\(:not\(\[data-nd-motion=full\][^{]*\{animation-duration:4s\}/,
  );
  assert.match(spinner, /\[data-nd-motion=none\] \.nd-spinner\{animation:none\}/);
  assert.match(spinner, /\[data-nd-motion=none\] \.nd-spinner-dot\{animation:none\}/);
  assert.match(source('@nodaic/ui/css/dot.css'), /\[data-nd-motion=none\] \.nd-dot\[data-busy\]\{animation:none\}/);
});

test('the busy pause names the marks, so toggling it on <html> restyles them and not the whole page', () => {
  // Under load lib/motion.ts sets `data-nd-motion="none"` (tests/motion.test.ts). No rule of UAM's hangs on that.
  assert.doesNotMatch(source('index.css'), /data-nd-motion/);
  assert.doesNotMatch(source('@nodaic/ui/css/spinner.css'), /\[data-nd-motion=none\] [^{,]*\*\s*[,{]/);
});

test('a table cell never breaks inside a word, so an identifier stays whole and a wide table scrolls in its box', () => {
  const prose = readFileSync(fileURLToPath(import.meta.resolve('@nodaic/ui/css/prose.css')), 'utf8');
  assert.match(prose, /:where\(\.nd-prose\) t[dh][^{]*\{[^}]*overflow-wrap:normal!important/);
  assert.match(prose, /\.nd-prose-table\{[^}]*overflow:auto hidden/);
  // No rule of UAM's own reaches into a table's cells.
  assert.doesNotMatch(styles.build([]), /(^|[\s,}])t[dh][^{}]*\{[^}]*overflow-wrap: (anywhere|break-word)/);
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

test('the parent Thread crumb shrinks in a narrow header instead of spilling over the title', () => {
  const crumb = flat('components/task/TaskHeader.tsx').match(
    /<Tip label=\{`Started by [^>]*>\s*<Button [^>]*className="([^"]*)"/,
  )[1];
  // Nodaic's button does not shrink by itself; a layout class wins over it.
  assert.ok(crumb.split(' ').includes('shrink') && crumb.split(' ').includes('min-w-0'), crumb);
});

// happy-dom loads no stylesheet, so the DOM tests (tests/dom) assert what a user or a screen reader gets: roles, names,
// text and state attributes. How a thing looks lives here, once: [file under src or of Nodaic, the pattern it keeps, what the
// pattern guarantees, false when the pattern must be absent]. A restyle that changes one of these updates this table.
const LOOKS = [
  [
    'components/Todos.tsx',
    /const LINK_TONE = \{ loop: 'info', wait: 'warning', link: 'neutral' \}/,
    "a loop's line beside the todo list has the accent, a blocked row's wait the warning tone",
  ],
  ['components/Plan.tsx', /\bborder-[bt]\b/, 'the plan reader has no hairlines', false],
  ['components/ui/panel.tsx', /\bborder-[bt]\b/, "the anchored reader's parts have no hairlines", false],
  ['components/ui/reader.tsx', /\bborder-[bt]\b/, 'the anchored reader has no hairlines', false],
  [
    'components/ui/collapse.tsx',
    /<Fold\s+open=\{open\}\s+keepContent/,
    "a disclosure is Nodaic's Fold, which keeps closed content and fades it",
  ],
  [
    'components/composer/useMessageField.ts',
    /ghostText: suggestion \|\| undefined/,
    "the suggestion is the ghost text of Nodaic's Composer, in the field, with a button that takes it",
  ],
  [
    '@nodaic/chat/css/composer.css',
    /\.nd-composer-hint\{[^}]*-webkit-line-clamp:2/,
    'the ghost text shows at most two lines',
  ],
  [
    'components/StatusLine.tsx',
    /<span className="min-w-0 shrink-\[3\] truncate">Compacting in background<\/span>/,
    "compaction in the background is words only, in the line's muted caption",
  ],
  [
    'components/ComposerTools.tsx',
    /<div className="flex h-\[[^"]*\] flex-col max-sm:h-\[[^"]*\]">\s*<Tabs\b/,
    "every Tools tab has one fixed height: the body never takes its content's height",
  ],
  [
    'components/composer/useComposerPickers.tsx',
    /disabled: !!reason,\s*reason,/,
    "a command that cannot run is a disabled choice of Nodaic's ChoicePopup, with its reason",
  ],
  [
    'components/composer/ComposerToolbar.tsx',
    /"relative flex h-7 [^"]*">\s*<Loading label="Loading the model catalog…"/,
    "the catalog's Loading line has the pickers' 28px height, so the row does not move when they land",
  ],
  [
    'components/composer/PermissionMenu.tsx',
    /className=\{cn\(\s*'whitespace-pre',\s*p\.tone \?\? NARROW,/,
    'in a narrow row the permission button keeps only its risky words (Allow all, Autopilot): Safe is the shield alone',
  ],
  [
    'components/composer/ComposerToolbar.tsx',
    /data-composer-foot=""\s+className=\{cn\(\s*'[^']*@max-\[9\.5rem\]\/room:\[&_\.truncate\]:sr-only',\s+session\.agent \? '@max-\[7rem\]\/room:hidden' : '@max-\[5\.75rem\]\/room:hidden'/,
    'in a narrow composer the branch gives way first: to its glyph, with its name for screen readers, then whole',
  ],
  [
    'components/common/status.tsx',
    /Finished: \{ icon: CircleCheck, tone: 'success', rung: 'done' \}/,
    'Finished is green on its glyph',
  ],
  ['components/common/status.tsx', /faint: 'neutral',/, 'inactive states stay muted'],
  [
    'components/common/status.tsx',
    /Working: \{ icon: WorkingMark, tone: 'accent', rung: 'live' \}[^]*|accent: 'info',[^]*Working: \{ icon: WorkingMark, tone: 'accent', rung: 'live' \}/,
    'Working is blue',
  ],
  [
    'components/common/status.tsx',
    /tone=\{fresh \? undefined : \(tint \?\? NODAIC_TONE\[tone\]\)\}/,
    'a live, done or bad state colours its word',
  ],
  [
    'components/PlacePicker.tsx',
    /data-place="" className="(?![^"]*\bflex-1\b)[^"]*\bmin-w-0\b/,
    'the place on the composer row shrinks and never grows to fill it',
  ],
  [
    '@nodaic/ui/css/row.css',
    /\.nd-row-title,\.nd-row-detail\{[^}]*white-space:nowrap/,
    "a row's title and second line stay on one line and are cut at their end",
  ],
  ['components/sidebar/row.tsx', /^\s*wrap(=|\s*$)/m, 'no Thread row asks its Row to wrap', false],
  [
    'components/sidebar/rowContent.tsx',
    /<StateLabel(?:(?!\/>)[\s\S])*\bplain\b/,
    'a state on a Thread row is coloured text without a fill',
  ],
  [
    'components/FilePreview.tsx',
    /<PanelClose (?:(?!\/>)[\s\S])*\bsize=/,
    "a file's Close is as big as that of every panel: no hit area over its neighbour",
    false,
  ],
  [
    'components/sidebar/row.tsx',
    /chosen=\{selected \|\| holdsSelected\}\s+chosenAs=/,
    'only the open Thread row, or the card that hides it, is marked as chosen',
  ],
  [
    'components/sidebar/row.tsx',
    /rowClass = cn\(\s*threadRowClass\(line\),(?:(?!;)[\s\S])*?(shadow-raised|shadow-float|ring-|bg-raised|\blift\b)/,
    'a Thread row is flat on the rail: no elevation shadow, ring or raised surface',
    false,
  ],
  [
    'components/sidebar/tree.tsx',
    /<RowGroup\s+key=\{thread\.id\}\s+card\b[^]*?data-branch=\{thread\.id\}/,
    'a Thread and those it started are one card',
  ],
  [
    'components/sidebar/tree.tsx',
    /card="quiet"\s+title="Pinned"/,
    'the pinned Threads lie in a tray of their own tone',
  ],
  [
    'components/Todos.tsx',
    /\{now && <span className="[^"]*\btext-activity">now<\/span>\}/,
    'the row the work is at is marked "now" in the activity blue',
  ],
  [
    '@nodaic/ui/css/diff.css',
    /\.nd-diff-path\[data-full\]\{[^}]*overflow-wrap:anywhere/,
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
    /<DiffCount added=\{additions\} removed=\{deletions\} \/>/,
    "line counts are Nodaic's DiffCount, in the text colours of a diff",
  ],
  [
    'components/DataTable.tsx',
    /<late\.AnswerTable caption=\{name\}/,
    "a table scrolls in its own box (Nodaic's), named by its heading or columns",
  ],
  [
    'components/DataTable.tsx',
    /<ProseTable boxed aria-label="Table">/,
    'a streaming table scrolls in its own box, at least as wide as the message',
  ],
  ['components/DataTable.tsx', /value === 'right' \? \('end' as const\)/, 'a right-aligned column is right-aligned'],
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
    /rung === 'now' && !bare && !plain\) \{[^]*?<Tag tone="attention"/,
    "the one filled tag is the attention chip, and the phone's glyph-only label has none",
  ],
  [
    '@nodaic/ui/css/button.css',
    /@media \(pointer:coarse\)\{\.nd-button:is\(\[data-size=small\],\[data-size=tiny\]\):after\{--nd-press:2\.75rem\}/,
    'a small or tiny button takes a 44px press from a touch, each way',
  ],
  [
    'components/UsageButton.tsx',
    /'aria-expanded': open && !!usage,[^]*<Button\s+\{\.\.\.opener\}\s+size=\{rail \? 'sm' : 'xs'\}/,
    'the Usage gauge is a button that says it is open, which Nodaic tints',
  ],
  [
    'components/Sidebar.tsx',
    /<div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto\b/,
    'the Thread list scrolls in its own box',
  ],
  [
    'components/sidebar/shelf.tsx',
    /<div className="max-h-\[min\(25dvh,15rem\)\] overflow-y-auto overscroll-contain pb-1\.5">/,
    'an open shelf (Settled) scrolls on its own within a quarter of the screen, at most 15rem, so the Thread list keeps most of it',
  ],
  [
    'components/settings/parts.tsx',
    /\bborder border-hairline bg-raised p-5\b/,
    'a Settings section draws no card of its own inside the dialog',
    false,
  ],
  [
    '@nodaic/ui/css/select.css',
    /min-inline-size:10rem[^}]*max-inline-size:min\(100%,20rem\)/,
    'a select is as wide as its longest option, from 160px to at most 320px',
  ],
  [
    'components/settings/browser.tsx',
    /<span aria-hidden="true" className="sm:hidden"> ?System ?<\/span><span className="max-sm:sr-only">\{label\}<\/span>/,
    'Motion reads System on a phone, where four segments share the width, and keeps the name Match system',
  ],
  [
    'components/SettingsNav.tsx',
    /<ScrollArea\s+ref=\{area\}\s+label="All pages"\s+fade\b/,
    'the Settings rail fades at its foot while pages are below',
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
    'components/Usage.tsx',
    /<div className="[^"]*\bflex-wrap\b[^"]*\bpointer-coarse:gap-y-7\.5\b/,
    'the lines of the Usage footer stand 30px apart to a touch: the 44px of two of its controls do not meet',
  ],
  [
    'components/Usage.tsx',
    /href="#settings"[^]{0,200}?className="relative [^"]*\bafter:-inset-y-1\.5 after:content-\[''\] pointer-coarse:after:inset-\[min\(0px,calc\(50%-22px\)\)\]"/,
    "the Usage footer's Add prices takes a 24px press, 44px to a touch",
  ],
  [
    'components/Usage.tsx',
    // The hit area is the Button's own, at every size.
    /<Button size="xs" variant="ghost" tone="neutral">\s*<Info /,
    "the Usage footer's Estimates takes a 24px press, 44px to a touch",
  ],
  [
    'components/settings/worktree-rows.tsx',
    /<RowGround as="li"[^]*?<RowPress [^>]*?onClick=\{\(\) => actions\.select\(entry\.task_id!\)\}/,
    "a worktree's row opens its thread at a press anywhere on the row",
  ],
  ['components/sidebar/row.tsx', /look: selected \|\| strong \? 'strong' : 'quiet'/, 'a shelf row is quiet'],
  [
    '@nodaic/ui/css/row.css',
    /\.nd-row\[data-look=quiet\] \.nd-row-title\{color:var\(--nd-dim\)/,
    'a quiet row is quiet by colour',
  ],
  ['components/sidebar/row.tsx', /\bopacity-/, 'a shelf row is never quiet by opacity, so its title keeps AA', false],
  [
    'components/Attachments.tsx',
    /size=\{size \? 'full' : 'content'\}[^]*?className="size-full object-contain"[^]*?<img src=\{src\} alt=\{alt\} \/>/,
    'the lightbox scales a sized drawing up to fit, keeping its shape, and shows a picture without a size at most at its own size',
  ],
  [
    'components/transcript/shared.tsx',
    /actionsPlace="over"/,
    "a user message's controls take no room: beside the bubble until hover or focus, a long press on touch",
  ],
  [
    'components/ui/blocks.tsx',
    /tone=\{quiet \? 'neutral' : TAG\[tone\]\}/,
    'a done or running fact is a neutral tag with its tone on the glyph',
  ],
  [
    'components/Receipts.tsx',
    /aria-label="Claims with no record in this turn" className="[^"]*\bbasis-full\b/,
    'the claims with no record take a line of their own',
  ],
  [
    'components/transcript/timeline.tsx',
    /item\.kind === 'assistant'\)\s+return \(\s+<Step[^]*?icon=\{<Signpost[^]*?<Turn item=\{item\}[^>]* note \/>/,
    'a progress note is a step with its signpost and note style',
  ],
  [
    'components/transcript/messages.tsx',
    /<Markdown size="reading" quiet=\{note\}/,
    'a note is quiet; a whole reply is ink',
  ],
  [
    '@nodaic/ui/css/prose.css',
    /\.nd-prose\[data-quiet\]\{[^}]*color:var\(--nd-dim\)/,
    'quiet prose is muted, never faint, so it keeps AA',
  ],
  [
    'components/transcript/turnFacts.tsx',
    /p\.tone === 'error' && 'text-error'/,
    "a turn's failures in its details are in the error tone",
  ],
  ['components/common/status.tsx', /Error: \{ icon: TriangleAlert, tone: 'error', rung: 'bad' \}/, 'Error is red'],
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
  ['components/Subagents.tsx', /\bbg-badge-/, "a subagent's mark is its number: a hue would read as a state", false],
  ['components/Subagents.tsx', /BADGE_TEXT/, "a subagent's name is ink, never a hue that reads as a state", false],
  [
    'components/Settings.tsx',
    /-canvas/,
    'nothing paints the canvas in the Settings dialog, which has its own surface',
    false,
  ],
  [
    'components/SettingsNav.tsx',
    /chosen=\{chosen\}\s+chosenAs="page"/,
    'the open Settings page is the chosen Row, which Nodaic marks',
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
    /<span id=\{`\$\{id\}-values`\} aria-hidden="true" className="line-clamp-2">/,
    "on a phone a Settings page's values take two lines before they are cut",
  ],
  [
    'components/changes/fileView.tsx',
    /<Diff\s+path=\{path\}/,
    "a file's change is Nodaic's Diff, with its comment buttons and marked words",
  ],
  [
    '@nodaic/ui/css/diff.css',
    /\.nd-diff-word\{[^}]*text-decoration:underline 1\.5px var\(--nd-diff-sign\)/,
    "a changed word in a diff line is underlined in the line's colour as well as tinted",
  ],
  [
    'components/settings/models.tsx',
    /<Note tone="warn">\s*\{p\.custom\.api_key_env/,
    'a missing key is amber on Models as on Custom providers: nothing is lost, so it is not red',
  ],
  [
    'components/task/ThreadFrame.tsx',
    /<aside aria-label="Work" hidden=\{open\} className=\{cn\('w-78 shrink-0'[^>]*>\s*<Separator orientation="vertical" \/>/,
    'the work column is 312px wide, parted from the conversation by one line',
  ],
  [
    'components/workColumn/todos.tsx',
    /current \? 'font-semibold' : t\.status === 'done' \? 'text-muted' : undefined/,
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
    /<span className="@container\/counts flex min-w-0 flex-1 items-center gap-1 overflow-hidden [^"]*whitespace-nowrap[^"]*">\s*<span className="truncate">\s*\{files\.length\}/,
    'the Changes head count stays on one line, its later facts leaving first in a narrow panel',
  ],
  [
    'components/changes/filesPane.tsx',
    /<Segmented\s+wide\s+aria-label="Show files"\s+className="[^"]*\bwhitespace-nowrap\b/,
    "the file filter's labels never wrap to a second line",
  ],
  [
    'components/changes/files.tsx',
    /\btext-warning" title=\{risk\.detail\}/,
    'a file to look at with care is amber: red is for what is lost',
  ],
  [
    'components/changes/openFile.tsx',
    /<Tip label=\{risk\.detail\}>\s*<Tag tone="warning">/,
    'the open file to look at with care is amber too',
  ],
  [
    'components/Projects.tsx',
    /\bbg-primary\b/,
    "the steps of Add project wear the main button's ink blue, not black",
    false,
  ],
  [
    'components/common/status.tsx',
    /<NodaicDot tone=\{NODAIC_TONE\[tone\]\}/,
    'the dot of a good state is the success green of the look',
  ],
  [
    'components/Attachments.tsx',
    /className=\{cn\(cls, 'opacity-/,
    'an attachment without a stored copy keeps the contrast of its words',
    false,
  ],
  [
    'components/workColumn/parts.tsx',
    /<h3 className="mb-0\.5">\s*<Row/,
    'a head of the work column that opens something is 44px high on touch, as the rows under it',
  ],
  [
    'components/ProjectPicker.tsx',
    /actions=\{\[\s*\{ label: `Routines of /,
    "a Project row's buttons in Search are the Row's actions, 44px each to a touch",
  ],
  [
    '@nodaic/ui/css/base.css',
    /@media \(pointer:coarse\)\{:root\{[^}]*--nd-control-s:2\.75rem/,
    'a small control is 44px on a touch screen',
  ],
  [
    'components/task/TaskHeader.tsx',
    /return <StateLabel status=\{settled \? 'Settled' : 'Archived'\} className="ml-1 max-sm:hidden" \/>/,
    "a phone says Settled or Archived once, in the composer's row, and the title has the room",
  ],
  [
    'components/changes/filesPane.tsx',
    /'max-h-\[40%\] min-w-0 shrink-0 overflow-y-auto [^']*'[\s\S]*openFile \? 'min-h-20' : 'min-h-40'/,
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
  assert.deepEqual(users, []);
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
