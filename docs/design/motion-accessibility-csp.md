---
id: design/motion-accessibility-csp
kind: design
summary: Motion timings/springs, accessibility rules, CSP constraints, Do/Don't checklist, and iteration guide.
status: current
topics: [design, motion, accessibility, csp, do-dont, iteration]
covers:
  - web/packages/ui/src/index.css
  - web/packages/ui/src/lib/motion.ts
  - web/packages/ui/src/components/ui/appear.tsx
  - web/packages/ui/src/components/ui/collapse.tsx
  - internal/web/server.go
  - internal/web/artifacts.go
---

# Motion, accessibility, CSP, and iteration guide

## Motion

One set of values, tuned for 3-to-5-frame snappiness even on 30 FPS remote sessions.
The easing tokens are `--ease-app` (entrances and state changes) and `--ease-exit` (faster, decisive exits) in `index.css`; durations stay inside 75–160ms (`fast`, `base`, `slow`):

| Token | Value | Use |
|---|---|---|
| `fast` | 90–100ms | Immediate press detents (`75ms`), hover/focus opacity shifts, menu and tooltip exits (`90ms`), disclosure closing fade (`100ms`) |
| `base` | 120–140ms | Chevrons, menus, tooltips, anchored readers, state glyph swaps, copy confirmations, status phase micro-reveals, `.lift`, disclosure rows |
| `slow` | 150–160ms | Dialogs, sheets, drawer, inline panels, terminal dock, sidebar fade, meter fill, `animate-rise` |
| easing | `cubic-bezier(0.16, 1, 0.3, 1)` | Entrances and state transitions (aggressive exponential ease-out) |
| exit | `cubic-bezier(0.4, 0, 1, 1)` | Exits run faster than entrances (90–120ms) so closed surfaces never linger |
| `spring` | `--ease-spring`: critically damped `cubic-bezier(0.16, 1, 0.3, 1)` | Switch thumb (`100ms`), segmented thumb and `Appear` (`140ms`), glyph swaps (`130ms`), checkbox/radio pop-in (`110ms`) — zero overshoot tail |
| `spin` | `800ms steps(8, end)` | Stepped 45° ring ticks for the sidebar row's state glyph, the live line's local work and request loading |
| `breathe` | `1.6s steps(4, end)` | Discrete 4-step pulse for the live line's model work (opacity `0.35→1`, scale `0.8→1`); with `spin` and `step` (`900ms steps(3, end)`), the only loops, mounted only while work runs |

Exits run faster than entrances on `--ease-exit`.
All motion uses compositor-only properties (`transform`, `scale`, `translate`, `opacity`, and discrete colour shifts), with `contain: layout paint` on bounded chrome and activity indicators so remote desktop dirty-rects stay small.
A state label's glyph pops only on a change, never when a list or a Thread first draws.

Authored moments:
- **Sidebar collapse** steps the shell's first `grid-template-columns` track 384px ↔ 48px at once (the width never animates); the sidebar keeps its width inside the clipped column, fades in (opacity, `slow`) when it opens and is `inert` once collapsed, and the rail fades in over it (`fade-in`).
- **Every disclosure that animates** (shelves, turn lines, tool rows, thinking, the folder picker, a decided card) opens and closes through one component, `Collapse`: its rows track switches 0fr ↔ 1fr at once, so the layout changes in one step and never per frame.
  Opening, the content fades and slides 4px in (opacity and transform, `slow`); closing, the track holds at 1fr while the content fades out on opacity (`fast`), then steps to 0fr once and reports `onClosed` (reopened during the fade, it fades back in place).
  Collapsed content is `inert`, a closing owner stays mounted until `onClosed`, and the Settled shelf moves its selected row to the pinned copy at that step, not before.
  The track never transitions anywhere (the sidebar shelves and the queue strip included): a height that glides is a per-frame reflow.
  A turn line, tool row and panel row mount their content on the first open (`appear`), so the closed transcript carries none of the hidden code blocks.
  Chevrons rotate (`base`).
  A few small folds are native `<details>` and open in one step, with no fade: Settings' Advanced settings, Create with AI and a built-in output style's text, the Tools reader's Context groups and its "more tools" fold, the Finish evidence, a GitLab review's draft and context, two transcript notes, and the queue strip.
  Each draws the app's chevron through `Summary` (common.tsx), which turns with its own `<details>`; the browser's marker is hidden, so every engine shows the same one. The queue strip's summary is a toolbar row and has none.
- **Rows** step surfaces in `fast`; the meta text and the "…" button cross-fade in place; inline rename swaps without layout shift (the row keeps its 46px); a settled row leaves at once and, while the shelf is closed, the **Settled** header flashes `accent-wash` for 1.4s (the locate flash's overlay).
  A **state change** fades the new state glyph in over the old one's 16px slot and steps the status word's and the chip's colour (`base`, `StateLabel` on the attention `Chip`'s classes), so a row turning from Working to Needs permission changes without a snap.
- **Buttons:** non-link buttons press-scale (0.97; icon buttons 0.92) with a spring release (`fast`).
- **Lift** (`.lift`): Settings cards and image thumbnails rise 1px on hover (transform, `base`) while the `float` shadow drawn on their pseudo-element fades in (opacity); the shadow itself never animates.
  **Switch** and **segmented** thumbs slide on their transform (the spring: 160ms / 240ms).
- **Menus, context menus, pickers, selects, popovers and tooltips** scale from 0.97 at their transform origin and fade (`fast`); **dialogs** scale from 0.97 and fade with the backdrop (`slow`); the **drawer** slides from the left (`slow`); overlay panels slide in from the right and back out, with the backdrop fading both ways; inline panels slide over their committed space and slide out before they leave, unless another inline panel replaces them: then the outgoing one leaves at once and only the incoming one slides; the terminal dock's content slides up into its band and back down the same way.
  **Anchored readers** scale from 0.98 and fade with their dim (`base`); the lifted copy of their anchor stands above the dim from the first frame to the last, with no fade of its own.
  A popup that mounts already open (a reader, a confirmation, a dialog, an overlay or bottom sheet) enters the way it leaves: Base UI marks `data-starting-style` only when a mounted Root opens, so each of those values is repeated as Tailwind's `starting:` (CSS `@starting-style`); an engine without `@starting-style` shows it at once and still runs its exit.
- **Thread switching:** selection and snapshots render immediately, without a view transition or a pane entrance animation.
  The previous Thread stays mounted but inert while the selected Thread loads and renders, then gives way in one swap; the skeleton shows only once the wait passes 600ms.
- **Thread list:** rows update without view-transition snapshots, cross-fades or movement animations.
  Automatic moves into Settled, including changes in shelf order, are batched after five seconds without another placement change or list interaction.
  A pointer or keyboard focus inside the list holds the batch; leaving starts a fresh five-second period.
  Thread text, status and action eligibility stay live.
  Initial snapshots, new Threads, resumed work, explicit settlement, archive and source removal take effect immediately.
  The first load of the list is a skeleton; the list fades in (`base`) once it fills.
- **Transcript:** new rows rise in, tool rows one by one as they arrive; streaming text appends without animation; a running turn's sign-off follows what the turn has so far and its counts change in place, then "Took" takes its place after the reply; "Thinking…" stays steady; besides the sidebar row's ring one mark moves, the live line's (breathing for model work, the ring for local work, still for a long wait, you and subagents), and the rest of the strip is words, the clock and still blocks; and the background-threads chip turns its glyph `accent` while any runs (its list says "Running" by a still dot); the locate action (a subagent's row) flashes `accent-wash` for 1.4s (an overlay behind the row's content fading out on its opacity); a rendered diagram fades in (`base`) over the code it replaces; the status line fades in (`fade-in`) and the "Jump to bottom" button appears and leaves through `Appear`.
- **Appear** (`ui/appear.tsx`) is the one enter/exit for a small control in a fixed slot: it fades and scales in from 0.9 on the spring (240ms) and out on `--ease-app` (`base`), stays mounted and inert through its exit, and takes the control's place in a row so nothing beside it moves.
- **Notes and strips** (`Note`, the connection, update and error strips at the top of the pane) fade in (`base`); nothing slides.
  The loading veil fades in and out (`base`).
- **Copilot sign-in & Usage:** in GitHub Copilot settings, the device code and its actions rise in, the status dot steps its colour, and the result is a `Note` fading in; the waiting mark is the quiet ring.
  In Usage, switching views cross-fades the model rows (`base`) while the totals change in place.
  The account-mismatch block is an empty pane, rising in like the others; popover heights are never animated.
- **Composer:** Stop appears beside the fixed primary when a turn starts and leaves when it ends (`Appear`); the queue strip opens and closes through `Collapse` (its content fades and slides in, `slow`, and fades out, `fast`), holding its last list through the exit, and never grows in when the composer mounts with one; "Resend last prompt" rises in; the send button presses like every primary; the `/` and `@` picker scales in from its corner as a menu does (`fast`), already at its full height while its first page loads, and leaves at once, since typing drives it; a choice in the Model picker closes its menu (or sheet) through the exit, and focus returns to the picker.
- **Reduced motion:** honoured only when Settings → Motion is **Match system**, the default on a coarse pointer (phones and tablets); **Always on**, the default elsewhere, animates even when the OS asks for reduced motion (Windows with animation effects off, Remote Desktop).
  An explicit choice wins over either default.
  The choice is kept per browser (`uam.motion`) and applied as `data-motion="system"` on `<html>` by the entry module before the first render and at once when changed.
  Then `@media (prefers-reduced-motion: reduce)` disables every transition and animation, view-transition pseudo-elements included, and the `motion-reduce:` variant (redefined with `@custom-variant` to require the attribute) applies; the working mark stands still, disclosures, panels and the sidebar snap, and every exit still reports on its timer so nothing lingers.

No motion library; everything is CSS transitions and keyframes through Tailwind (`animate-rise`, `animate-fade-in`, `animate-spin`, `animate-flash`) and two presence components, `Collapse` and `Appear`.
Only `transform`, `opacity` and colours animate: never a shadow, a filter, a position or a size (the upload bar fills on `scale-x`, the resize handles thicken on `scale-x` and `scale-y`); nothing reflows the transcript per frame, no moment adds layout shift, and no surface uses `backdrop-filter` (remote desktops).


## Accessibility

- **Focus:** a plain ring, never a glow. `:focus-visible` is the 2px `focus` outline, 1px out, with no halo; inside rows the ring is inset.
  Text inputs switch from `fill` to `raised` with the 2px `outline-focus` ring on focus; the composer keeps its normal surface and shadow with the caret indicating text-entry focus; select triggers keep the ring.
  Base UI traps focus in dialogs and the drawer and returns it to the opener.
- **Keyboard:** the sidebar as described; Ctrl/Cmd+B collapses it to its rail and expands it (the drawer on a narrow screen), and focus on the sidebar or the rail follows the toggle so nobody is left on an inert element; Alt+N opens the New thread palette, where arrows, Enter, Esc and Alt+1…9 work as in the filter dropdown; Esc closes the topmost popup, then a panel, then the Changes sheet (inline panels only from inside them or with nothing focused), and closes Settings and Routines; Enter/Shift+Enter/Ctrl+Enter in the composer, following the send default; arrow keys on the panel handle and the segmented control; in the folder picker, arrows, Enter, Backspace, type-ahead and Ctrl/Cmd+Enter as described.
- **Names:** every icon button has an `aria-label`; pickers put the value and any reason in theirs; the meter has `aria-valuetext`; the connection has `role="status"` text, shown only while the stream is lost.
- **Live regions:** the transcript is `role="log"` with `aria-live="off"` (a streamed reply would be read again on every delta) and a running tool's progress is plain text; the status line's polite status is the one announcer; errors are `role="alert"`.
  A tool row's accessible name is "name argument, state" plus its approval's full resolution; a chosen answer is marked "(chosen)".
- **Targets:** ≥44×44 on coarse pointers (rows, buttons, menu items, pickers, choice rows); the segmented control is the one exception, 36px tall there.
- **Colour is never the only signal:** every state has a glyph and a word; add/del rows carry `+`/`−`.
- **Zoom:** the layout holds at 200% (the sidebar becomes the drawer under 960px).

## CSP constraints

The server sends `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: https:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`.
Consequences:

- **No `<style>` elements at runtime.**
  This is why the primitives are Base UI: it creates none (its scroll lock and positioning go through CSSOM), and the app wraps itself in `<CSPProvider disableStyleElements>` so the two parts that could render one (Select and ScrollArea) never do.
  Radix was rejected because its modal layers inject `<style>` through react-remove-scroll.
- **No inline `style=""` markup.**
  Dynamic values that cannot be classes (the panel width, the meter fill, Base UI's popup position) are set through the CSSOM (`element.style.setProperty`, React's `style` prop), which `style-src` does not govern.
  The browser checks record zero `securitypolicyviolation` events.
- **No inline scripts, no `eval`.**
  Vite emits external chunks only.
- **Web images load at once only from trusted origins; any other origin waits for a click.**
  A Markdown image with an `https:` address (a reply, a note, a Markdown file in the viewer) loads at once when its address is this uam server (the page's own origin) or the Thread's GitLab host (compared exactly).
  Any other origin draws the link card in its place: the alt text, the host (linking to the full address) and a Load image button named for the host. Loading draws the image as before, with `referrerpolicy="no-referrer"`, lazily, linking to itself; one that fails to load falls back to the link card.
  A loaded image stays loaded for the page's lifetime (in memory only, never stored), so a remounted row keeps it. An address that does not parse is never loaded; `http:` images stay the card; images from the Thread's own files and `data:`/`blob:` images are unchanged.
  The gate is in the renderer, not in the page's content policy. A `<picture>`'s `<source>` elements in GitLab HTML are dropped so every image passes the gate.
- **Fonts and icons from `'self'`:** fontsource woff2 files hashed into `/assets/`; icons are lucide SVG in the markup.
- **A push-only service worker.**
  The app manifest (`/manifest.webmanifest`, served as `application/manifest+json`, `no-cache`) and the icons are enough for Chromium to offer install (`Page.getInstallabilityErrors` is empty on desktop and mobile). `/sw.js` (`no-cache`, `script-src 'self'`) is registered only once notifications are turned on, and handles `push` and `notificationclick` alone: no fetch handler and no cache, so the interface stays a live view of the service and nothing sits between the page and `/api/*`, the event stream or the immutable `/assets/`.
  Updates come from the service's version in `/api/meta` (see Layout, Shell).
  The manifest link carries `crossorigin="use-credentials"`: without it a browser fetches the manifest with no cookies, so a sign-in proxy in front of the service answers with a redirect to its login page, which `default-src 'self'` blocks.
- **Mermaid runs in a sandboxed frame, not in the page.**
  It cannot render without a `<style>` element and `style` attributes, so it lives in `/diagram-frame.html`, embedded as `<iframe sandbox="allow-scripts">` (opaque origin: no cookies, no storage) and served with its own policy: `default-src 'none'; script-src 'sha256-…'; style-src 'self' 'unsafe-inline'; img-src data:; font-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`.
  The page posts the source, gets the SVG string back and shows it only as a `data:` image, which `img-src` already allows.
  The page's own policy is unchanged, and the frame's script is a classic script, since a module script from an opaque origin needs CORS, inline in the document and allowed by its hash, since the frame's own requests carry no cookie and a sign-in proxy would redirect a separate script to its login page (see [[architecture/composer-and-media#Diagrams in a sandboxed frame]]).
- **Published pages** (`uam_publish`, `internal/web/artifacts.go`) are served with their own strict sandbox CSP (`artifactSecurity`).

## Do / Don't

### Do
- Step surfaces by one shade and one elevation level to show depth; a seam that must still be a rule fades out at its ends.
- Keep the assistant flat and give the user the bubble.
- Reserve `attention` for states that need a human: a dot, a row word, a chip.
  Never a button fill.
- Use a badge tone only inside a Project badge, a chart's series or a subagent's identity; a tone never stands for a state.
- Set code in the conversation (code blocks, inline code, tool rows, request commands, native command output) and diffs in JetBrains Mono at 11–13px; everything else, identifiers included, in Figtree.
- Truncate rows; wrap nothing there.
  Put every context-menu action on a "…" button too.
- Collapse turn lines and thinking by default, collapse the ledger once everything is done, keep the shelves collapsed.
- Keep a turn's paragraphs uninterrupted: thoughts and routine calls are counts on the turn line; only a question, a permission, the turn's edits and what a call produced for the person (its images or charts, never the call's own row) stand in the answer; a failure is the turn line's `error` count.
- Let the transcript and the composer fill the main pane; only the gutters and a user bubble's own cap bound them.

### Don't
- Don't draw a border at all: a surface has a ring in its shadow, a field is filled, a seam fades.
  A card's children use indents and sunken wells.
- Don't add a second coloured button: the primary is the one `accent-fill`; Stop and other neutral strong actions are `ink`.
- Don't use pills for controls.
  The composer Send/Stop circles and the transcript's activity and tool rows are the explicit exceptions; other controls keep the shared rectangular shapes.
  Don't fill a control at rest with `error`: Stop is ink.
- Don't use a serif, weights outside 400–600, an eyebrow above a heading, or scaled markdown headings in chat.
- Don't fill chips except the attention chip.
- Don't show heuristics or previews in rows; rows show server state.
- Don't put a colour on a ready row; ready is a time.
- Don't put the transcript or the composer back in a centred fixed-width column, or make the sidebar resizable; it is fixed or collapsed to its rail, nothing between.
- Don't animate a shadow, a filter or a size, add `backdrop-filter`, mask a scroll container, or add per-row shadows to a long list; lift and deepen shadows through a pseudo-element's opacity, never add a coloured glow, and fade scroll edges with small overlays.
- Don't show an empty state before its data has loaded once (a skeleton until then), and don't run a destructive action without its confirmation.
- Don't use `<style>` elements or `style=""` markup; classes first, CSSOM custom properties for measured values.
- Don't inline provider SVG or HTML; a diagram is a `data:` image rendered in the sandboxed frame.

## Iteration guide

1. Add a token before you add a value: colours, sizes, radii, shadows and the easings live in `web/packages/ui/src/index.css` under `@theme`, mirrored here; durations stay within the 75–160ms frame budget.
   A new surface picks a level from the elevation ladder; it does not get a border.
2. Add a component here before adding one there; use the Base UI wrapper in `components/ui/` rather than a raw primitive.
3. A new state extends the State marks table; do not invent a fifth semantic colour.
4. Check contrast for every new text/surface pair before merging.
5. Screenshot at 420×900 and 1440×900 for any change to layout tokens; keep `securitypolicyviolation` at zero.
6. Write this file's prose one sentence per line, list items included, with continuation lines indented under their bullet.
   It renders the same, and edits to different sentences merge without conflicts.
