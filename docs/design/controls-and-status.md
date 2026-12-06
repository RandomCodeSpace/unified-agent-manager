---
id: design/controls-and-status
kind: design
summary: Shared UI primitives, menus, dialogs, scrolling, floating panels, confirmations, folder picker, state marks, status line, todo reader, and Usage allowance.
status: current
topics: [design, menus, dialogs, scrolling, confirmations, folder-picker, buttons, status-line, todo-reader, state-marks, usage]
covers:
  - web/packages/ui/src/components/ui/
  - web/packages/ui/src/components/FolderPicker.tsx
  - web/packages/ui/src/components/StatusLine.tsx
  - web/packages/ui/src/components/Todos.tsx
  - web/packages/ui/src/components/LiveOutput.tsx
  - web/packages/ui/src/components/Usage.tsx
  - web/packages/ui/src/components/UsageButton.tsx
  - web/packages/ui/src/components/UsageModels.tsx
  - web/packages/ui/src/components/common.tsx
  - web/packages/ui/src/lib/todos.ts
  - web/packages/ui/src/lib/todoGraph.ts
  - web/packages/ui/src/lib/stop.ts
  - web/packages/ui/src/lib/failure.ts
---

# Controls, overlays, and status components

## Components overview

Every component is Tailwind utilities on the tokens in [[design/tokens]], in `web/packages/ui/src/components/`; the Base UI wrappers live in `web/packages/ui/src/components/ui/` (`button`, `menu` with `ContextMenu`, `dialog` with `AlertDialog` and `Sheet`, `tooltip`, `select`, `switch`, `segmented` on the radio group).
States are Base UI data attributes (`data-open`, `data-highlighted`, `data-disabled`, `data-starting-style`, `data-ending-style`) or ARIA (`aria-current`, `aria-pressed`, `aria-expanded`).
Hover is one surface step; press adds `ink`.

## Menus, context menus, tooltips, selects, dialogs
All Base UI.
Menus: `raised`, `md`, 4px padding, the `float` shadow (its ring is the edge), 30px items (44 on coarse pointers), highlighted item one surface step, destructive item in `error` with `error-wash` highlight, disabled items dimmed with their reason in `caption` beneath (items in a row disabled for the same reason, such as Settle and Archive on a busy Thread, show it once under the last, and it describes each of them through `aria-describedby`), groups separated by a fading rule.
A menu never leaves the screen: taller than the room beside its trigger (a phone), it is capped to that room and scrolls.
A menu of choices (Model, Effort, Permissions) opens with its checked item highlighted, not its first, so Enter right after opening keeps the setting.
They scale from 0.97 and fade over 100ms from the transform origin, as do popovers, the selects' lists and tooltips.
Context menus open at the pointer (long-press on touch) and hold exactly the items of the matching "…" button.
An item's action runs once the menu has finished closing, and an action that takes focus itself (inline rename) tells the menu to leave focus alone (`takesFocus`), so the menu's focus return never undoes it.
Tooltips are `ink` on `on-primary`, 400ms delay, no delay while another is open; they are never the only name of a control, and while open a tip describes its trigger (`aria-describedby`) unless the trigger has its own description or the tip only repeats its name.
Selects (project dialogs, Settings) are filled `sunken` triggers like inputs and open below with a check on the chosen row.
Dialogs: `raised`, `lg`, 20px padding, 440px max (560px, `--spacing-sheet-wide`, while Add project browses folders), the `modal` shadow on the backdrop, scaling in from 0.97 with the backdrop's fade; a close button in the title row; on phone they become a bottom sheet with full-width buttons.
A dialog is never taller than the viewport (its part above an on-screen keyboard) less its 16px gutters: the title row and the footer (Cancel, the primary) stay and the body scrolls between them.
Confirmations (`AlertDialog`) focus **Cancel** first; Archive and Delete always confirm.

## Scrolling

Nothing on screen scrolls sideways, at any width:
- Every scroll area scrolls down only (`overflow-y-auto overflow-x-hidden`).
- Content that could widen a scroll area wraps instead: code blocks, tool input and output, file previews, the diff's code and request commands.
  All of these break anywhere.
- Table cells wrap between words only, so an identifier (`Inventory.restock`) stays whole; a table wider than its message scrolls sideways in its own keyboard-accessible box, never the page.
- The terminal fits its columns to the width.

Vertical scrollbars are thin, with no track and no buttons.
The thumb is faint (`hairline`) and darkens to `hairline-strong` while the pointer is over the scroll area or the thumb, or focus is inside the area.
Only its colour changes, so nothing moves. iOS draws its own overlay bars.

## Floating panels

Popovers and dialogs that carry more than one value are floating panels (components/ui/panel.tsx), read with the most useful thing first:
- **Head:** on the panel's surface with no rule; its fill starts 1px down, so a head flush with a reader's top edge leaves that surface's top highlight showing (Dark).
  Once the body scrolls beneath it, a short fade fades in below its edge, as the pane header does.
  It holds the way up or the title, the key value or state beside the title, and one line of facts.
- **Sections:** an `eyebrow` label in `muted` (uppercase), a `caption` `muted` line beside it, and an action at the end.
- **Long inputs:** collapsed to about three lines.
  The last lines fade into the surface under an overlay, never a mask.
  **Show the whole <noun>** opens them.
- **Foot:** a fading rule above it, key hints as keycaps at the start, and quiet side actions at the end.

Dialogs use the same head fade and foot rule.
Panels animate only opacity and scale.

## Confirmations
Every destructive action goes through an `AlertDialog` (`ui/dialog`; the state of one confirmation is `useConfirm`, which keeps its target through the exit so the copy never changes on screen).
It opens beside the control that asked for it, a modal popover (the level 2 surface, scaling in from 0.97 over `fast`) anchored to the last activated element, below it and flush with its end, so the pointer has nowhere to travel; a menu item's menu has closed by then, so its trigger stands for it, and a context menu's row stays the anchor.
Focus is trapped, a click outside cancels, and nothing dims.
On a phone, or once that control has left the screen, it is the centred dialog on the backdrop.
The copy is the same in both: the title in `ui` 500 `ink`, the consequence in `caption` `muted`, a fading rule, then the `sm` buttons at the end.
Destructive means data is lost or a running process is killed: **Delete thread**, **Remove project**, **Remove provider** and **Remove model** (Settings, custom models), **Cancel** a queued prompt and **Clear** the queue (their text is not kept; the dialog quotes the prompt), **Stop** a background task (it kills the shell; the dialog names the command), **Stop** a subagent (its work ends; the main agent gets no result) and **Unpin** a pinned chart (its saved command and rows are removed; the chart stays in its thread).
**Close conversation** and **Archive** confirm too; an archived Thread can return to Finished through **Unarchive**.
The copy is one shape: the title names the verb and the object ("Remove provider ollama?", "Stop subagent “Survey templates”?"), the description is one line on the consequence, the confirm button carries the verb in `danger` (a `sunken` fill), and **Cancel** (or **Keep**, where "Cancel" would be the action itself) takes focus first, so Enter never destroys by accident; Escape cancels.
One confirmation guards a risk rather than a loss: switching into **Allow all with Autopilot** (picking Allow all while autopilot runs, Autopilot while in Allow all, a typed `/allow-all`, `/yolo`, `/permissions on` or `/autopilot` that lands there, or approving a plan with an autopilot action in Allow all) asks "Switch to Allow all with Autopilot?" with **Switch**; the other steps switch at once.
Nothing else confirms: **Stop turn** and Esc stay instant (they only interrupt, and the Thread can continue), a hidden model is a switch, and **Log out** is a click in **Settings → Server → UAM and access → Access** (its This browser row), shown only when the server requires sign-in.
The sidebar has no Log out action.

## Folder picker
**Default project location** lives under **Settings → Threads → Projects & worktrees → Folders**.
It is saved on the server, shared across browsers.
An existing absolute directory starts Add project browsing there; an empty setting uses the service user's home.
A typed or recent project path takes precedence.
Browse opens the shared folder picker, starting at the field value; in a folder with more than 1,000 folders it shows **Filter folders**, which, like typing a name the list does not show, asks the server.
New folder creates a directory there; Use this folder saves the setting immediately and closes the picker.
Enter saves a manually typed path, including an empty value to restore home.
A failed save retains the chosen or typed path for retry.
Closing the picker leaves the setting unchanged.
The setting does not move existing projects.

Add project uses a two-step guided flow in the shared 560px dialog.
**Choose folder** opens the folder browser immediately at the default location.
A **Folder path** field and **Open** action accept explicit paths, **Filter folders** narrows the current listing, and **Recent folders…** opens a recent path.

The first step's footer shows the target path, **Cancel** and **Continue**.
Continue opens **Review project**, which shows the full folder path and optional Project name.
**Back** restores the browser's listing, selection and filter and keeps the name.
Only the final **Add project** creates a project; an already-added directory selects its existing project.
The shared dialog keeps its header and footer visible while the body scrolls on phones.

- **Breadcrumb.**
  The folder being shown as `caption` segments, root first, each a 24px button (44 on coarse pointers; `muted`, the last `ink` with `aria-current="location"`), `/` separators in `faint`, wrapping when deep.
  At its right, a **Show hidden** toggle (`EyeOff`/`Eye`, ghost, `aria-pressed`) lists the folder again with dot-folders (`hidden=1`).
- **The well.**
  A `canvas` well (`sm`), fixed at `--spacing-picker` (min(320px, 40dvh)); on phone `--spacing-picker-phone` (40dvh).
  Its `role="listbox"` contains `role="option"` rows: a Folder glyph, the name, git and symbolic-link marks.
  Hidden names are muted.
  Rows are 32px (44 on coarse pointers); the selected row is raised.
  Each row is one button; the chevron at its end opens the folder.
  Status lines sit outside the listbox.
- **Selection is the target.**
  A click selects; a double-click or chevron opens.
  The target is the selected folder, or the current folder when nothing is selected.
  Navigating or filtering clears the selection.
  Continue stays disabled during loading, creation, listing errors, or while a typed path has not been opened.
  Explicit and recent paths report errors instead of silently selecting a different folder.
- **Folder actions.**
  **Up** is disabled at root.
  **New folder** opens an inline name field with Create/Cancel controls.
  Enter creates the folder; success selects it, clears the filter and shows it even when hidden.
  Creation errors stay beside the field.
  Settings retains **Use this folder**, which saves the default immediately and closes the inline picker.
  There is no separate Save button.
- **Keyboard.**
  Focus rests on the listbox: arrows move selection, Home/End jump, Enter opens, Backspace goes up, typing jumps to a name.
  Ctrl/Cmd+Enter advances a ready project target to review, or uses the folder in Settings.
  Escape cancels the New folder row first; otherwise it closes the project dialog or Settings' inline picker.
  Review focuses Project name; Back returns focus to the preserved listbox.
- **Quiet states.**
  Initial loading shows the Loading line; subsequent requests dim the previous rows.
  Empty listings say "No folders here" and filters with no results say "No matching folders".
  Unreadable or missing folders retain navigation and explain the error.
  In Settings, an invalid starting field falls back to the instance's default location, or home when unset.

## Buttons and inputs
Primary is `accent-fill` with white text and the `highlight` inset; `ink` is the neutral strong fill, used by the composer's Stop; secondary is a tonal `fill` surface with `shadow-highlight-tonal` (`fill-strong` on hover, `fill-press` pressed); `tinted` uses `accent-tint` with `accent` text; ghost has no fill; danger uses `error-tint` with `error` text (`error-tint-hover`/`error-tint-press`); link is an action in words ("Show all 12 lines", "Open current changes"): `caption` `accent`, no fill, underlined on hover, 24px tall at every size with an invisible hit area (32px, 44px on a coarse pointer); icon buttons are 28px (32 in headers) `muted` glyphs.
Disabled is 45% opacity.
Inputs and select triggers are 36px tonal `fill` surfaces with no drawn border; focused text inputs switch to `raised` with a 2px `outline-focus` ring, and select triggers keep the 2px keyboard ring. `aria-invalid` draws a 1px `error` ring.
Labels sit above in `caption` `muted`.
Validation rings remain visible.

**Segmented control** (`ui/segmented`, Base UI radio group): a 24px inset `sunken` track (the `well` ring; 36px on a coarse pointer) with 1px padding and `sm` radius, one size everywhere (a settings row, a panel header, the Changes scope); segments are equal columns with 10px side padding and no minimum width, their labels centred, `caption` 500 `muted`, the chosen one `ink`; under them one floating `raised` thumb (the `raised` shadow, `xs` corners) slides to the chosen segment on its transform (the spring, 240ms; snapping under Motion: Match system).
The segment count and the chosen index reach the thumb as `--seg-n`/`--seg-i` through the CSSOM.
Arrow keys move the choice; the group is named by the row label and described by its help.

**Switch** (`ui/switch`, Base UI): 34×20 pill (`rounded-full`), track `track` when off and `accent-fill` when on, under a floating 16px round `raised` thumb (`shadow-thumb`) that slides on its transform (the spring, 160ms).
Off, `track` clears 3:1 against every surface and the white thumb clears 3:1 against the track, so the control's boundary and state read without colour alone.

## State marks
| State | Mark | Row word | Chip |
|---|---|---|---|
| working / starting | sidebar row: quiet 14px ring, `accent`, 1s linear rotation; Thread header: a still 6px `accent` dot (the live line on the strip has the pane's one moving mark); still under reduced motion (Motion: Match system) | Working / Starting | "Working" `accent` |
| wrapping up (working at its budget, `budget.wrapping_up`) | the working mark, unchanged (no second spinner) | Working | "Working" `accent`; its hover says it is wrapping up: tools are denied and the agent is writing a handoff |
| needs permission / answer | shield or question bubble, `attention`, still | Needs permission / Needs answer | the filled tag: `attention` on `attention-wash` |
| compacting | the working mark; the strip's live line says "Compacting the conversation" | Working | "Working" |
| completed | circled check, `success` (green); unread sidebar rows use an eye, `badge-teal` | Finished (unread or not) | "Finished" in `muted` beside the green glyph; its hover names what the turn found failed (tests fail, a claim contradicted) |
| cancelled | square (`CircleStop` in `warning` in the Thread header when it was not your Stop), gray | Stopped | "Stopped", or "Stopped: credit limit" and the like when it was not your Stop (Status line), `muted` |
| failed | warning triangle, `error` | Error | "Error" `error`; its hover names the cause when the provider gave one (Rate limit reached, Sign-in needed, No access, Out of quota, Context full, Blocked by policy, Provider error) |
| interrupted | pause, `warning` | Interrupted | "Interrupted" `warning` |
| idle | clock, gray | Idle | "Idle" `muted` |
| closed | clock, gray | Idle | "Idle" `muted`; its hover says the conversation is closed, or that a new branch starts with your first message |

The Chip column is the state label of a row and of the Thread header (State labels under Thread row); the header uses the sidebar's glyphs at every width, and a phone shows the glyph alone, in its tone and with no fill.
Only the attention tag has a fill.
A failed Thread's conversation ends in one `error` Note (`role="alert"`): the cause in medium weight and the one thing to do ("Rate limit reached. Wait, then send your message again."), then the provider's own text in `muted` on its own line, unless its notice in the conversation already holds it; with no known cause the line is "Turn failed: <the provider's text>", as before.
Chrome icons are lucide, 12–16px, at one 1.5 stroke (`LucideProvider` in `UamApp.tsx`; a mark that sets its own heavier stroke keeps it).
The Copilot provider mark uses its official Primer SVG.
The working mark is one component (`WorkingMark` in `common.tsx`), and model work has its own, a 7px `ink` dot that breathes (`BreathingDot`, opacity and scale).
Besides the sidebar row's state glyph, exactly one ring turns in the pane: the status strip's **live line** (below), the one place that says what happens now.
The Thread header says "Working" beside a still dot; a running tool step and a running subagent's row carry the **step dots** instead (`StepDots`: three 3px `accent` dots in a 14px box that light in turn, opacity only, 1.2s; still under reduced motion), a mark that moves without reading as a second ring; whatever else runs is still and says so in words and colour: the background tasks' "Running" chips carry a still `accent` dot, the status strip counts running subagents in a still `accent` block ("● 2"), and the background tasks' toolbar chip turns its glyph `accent`; a call waiting to start is a still dashed circle, a thought still streaming in the timeline is a still `accent` dot by "Thinking…", the turn's `btw` chip shows an `accent` hourglass while an aside waits, a Thread setting saving beside Send says "Saving…", and a stop says "Stopping…" there from the press until the turn ends (the provider may take seconds to wind down).
Buttons and request loading reuse `Spinner`; the adjacent label names the operation.
Input and finished states never move.
The foot of the transcript, where new output lands, holds the **live step**, the call in progress unfolded, and nothing else: no label, no verb, no mark.
A call running is its tool row (name, argument; the same row as in the timeline, so it expands and has its menu), alone: its newest output lines, and a streaming thought's text, are the status strip's peek (below), never the foot.
Each step rises in (`rise`, transform and opacity); when it ends it leaves the foot and the turn line counts it, and the next step takes its place.
Once a turn has shown a live step, the foot keeps that room (one step row: 24px, 44px on a coarse pointer) until the turn ends, so a step folding into the turn line never pulls the transcript up and stick-to-bottom never jumps.
A call waiting for permission or an answer, a question and a subagent's `task` call are not unfolded, and the foot names nothing: the live line says "Needs you", and their cards and rows stay where they were.
Between steps the foot stays, blank; it grows in when the turn starts and folds away when it ends through the height collapse, leaving only the turn line.
A subagent's transcript in its panel keeps its own foot with the same live step, blank between steps.
There are no filler verbs.

## Status line
One quiet strip just above the composer (32px; 44px on a coarse pointer), in the dock's 40px overlap and outside the scroller, so it stays in view at any scroll position and on any history page, and coming or going never moves the composer or the transcript (no scroll writes).
It spans the composer's width, aligned with its left edge, on a `canvas` fill that keeps the fading transcript from showing through, `tint-hover` on hover, with no edge or shadow.
Counts on it are **blocks** (components/ui/blocks.tsx): a 20px row of joined cells with `sm` corners, each a glyph and a number in `caption` 500 `tabular-nums`, a stage with nothing in it left out; its words are the cell's title and screen-reader text.
A block is a fact, so its fill is neutral (`tint-hover`) and its tone is on the glyph, with the number in `ink` (only a state that waits on the owner is filled); a warning, error or attention cell also sets its word in the tone, and a cell with no glyph carries its tone on the word.
Chips (`Chip`, the file chip aside) have `sm` corners like the blocks and the buttons.
It is three sections on one row: the **todo** and **todo history** buttons at the left end, the **progress line** centred in the room after them, and the **subagents** button at the right end, with the **jump arrow** between the progress line and the subagents while the reader is away from the bottom.
The todo button is there while the Thread works and while it is idle, except idle when the latest turn's card already states the same counts (each fact once per view), whenever the Thread has a todo list with rows: the one the agents keep (Copilot's session `todos` table, which uam asks them to keep), or, for a closed Thread whose list uam cannot read, the last list uam kept when a turn ended (`todos.json`, read once with the history): `ListChecks` and the counts as one sentence, "3 of 6 done · 1 in progress · 1 blocked" (`caption` `muted`, "3 of 6 done" in `body`, the blocked part in `warning`; a stage with no rows is left out, rows to do are the rest of the total, and counts kept before uam split in progress from to do add "· 3 open"; a phone reads "3 of 6 · 1 blocked"); it opens the **todo reader** (below).
Beside it the **todo history** button: `History` and "3 turns" (`caption` `muted`; a phone reads "3"), the turns that changed the list (the timings with todo counts), there whenever there are any, working or idle; its name is "Todo history: 3 turns changed the list.
Show the history" and it opens the **history reader** (below).
The progress line is one slot.
While something is live the slot is the **live line**, `[mark] phase · detail · elapsed` in `ui` (phase `ink`, detail `body`, the elapsed `tabular-nums` `muted`, to the second: "41s", "1m 04s"), from `turn_activity.phase` and the main agent's newest items (`liveLine` in `StatusLine.tsx`): "Thinking" (breathing dot) while a thought streams in the model call; "Writing the reply · 52 tok/s" (breathing dot) while the reply streams, its rate from the turn's tokens; "Waiting for the model" while the call has sent nothing back, breathing until 60s, then a still `Clock` with its words `muted` (a wait, not work); "Running go test ./… · 41s" (the ring; the command's newest output lines are the peek's, never on the line; a call on a running background shell, a `read_bash`, counts from the shell's start, so the line and the shell's row in the live rows agree, both in whole seconds); "Reading 3 files", "Editing …", "Searching …" (the ring); "Waiting on you · 1m 12s" in `attention`, the phase 600, behind a still `ShieldQuestionMark`, while the Thread waits on a request shown where it is answered (the card or the composer says what is asked, so the line keeps only the wait's clock, which nothing else shows); "Needs answer · review plan · …" for a plan review, and "Needs permission · approve bash · …" when the request itself is not loaded; "Waiting on 3 subagents" behind a still `Workflow` while only subagents call the model or run tools (the main agent has no call of its own running); "Compacting the conversation · 18s" (breathing dot, `ink`, no violet).
Between a tool's end and the next model call nothing is live for a moment: the last live line holds for 1.5s, so the strip does not blink.
The mark pauses while the line is off screen and is still under reduced motion; a phone hides the elapsed.
While the live line shows, the current todo row is in the reader.
With nothing live the slot is "Now:" (`muted`) and the title of the row the work is at; without a list, or with no row in progress, what the agent says it is doing (Copilot's `assistant.intent`), else "Working"; never a made-up verb.
While a turn has not touched the list yet and the last one left rows open, the blocks dim (55% opacity) and "From the last turn" (`muted`) takes the slot; idle, the blocks never dim and the slot is empty (its room stays, so the row's layout holds).
How long the turn has worked is on the turn's sign-off, never repeated here: a working turn with nothing of its own to say (no list, intent, compaction, retry or background compaction), or one whose timing has not come yet, says "Working" without a clock, so the strip is never blank while the Thread works.
Only subagents that outlived their turn keep their own clock, timed from the first running subagent to start ("Waiting on 3 subagents · 9m 02s", or "Working 9m" without a live line); only the clock re-renders each second.
A model call Copilot retries adds "· Retrying, attempt 2 · HTTP 429 · rate limited" with a `RotateCw` glyph (a phone drops the status and reason); it leaves once the call goes through.
While Copilot's automatic compaction runs beside the turn (the turn goes on, so the Thread is Working, not Compacting), the line keeps its slot and ends with "· Compacting in background" in its `muted` words: no glyph, ring or violet.
The progress line gives way first (truncating).
A phone keeps the todo count and shortens the subagents to `Workflow`, the failed cell when one failed and "3/5" (running of all, `caption` `muted` `tabular-nums`), so the live line keeps its room.
The strip's right end holds the Thread's **subagents** whenever it has any, working or not: `Workflow` and their blocks, ✗ failed (`X`, `error`), ● running (a still filled dot, `accent`), ✓ done (`Check`, `success`; idle ones count as done), ○ stopped (`Circle`, `none`); with no line to say, the strip holds these alone.
After a stop the line stays until the next turn and says so: "Stopped" behind a `muted` dash for your own Stop, or a `CircleStop` in `warning` and what did it: "Stopped: time limit" (a routine's), "Stopped: credit limit" (autopilot's; wide screens read "Autopilot stopped: credit limit reached · 300 of 300 credits used · 6 turns", the numbers `muted`), "Stopped: remote command" or "Stopped: MCP server".
A paused autopilot objective with a reason reads "Autopilot paused: …".
With nothing to say, no list or history and no subagents the strip is gone: a Thread that never kept a list draws neither todo button, while one with a list or history draws the row idle too, the two buttons alone at its left.
The same words name the stop in the header chip and the Thread row's tip, which says "You stopped it" only for a Stop uam recorded as yours (Copilot reports any stop as the user's, so a stop without a reason reads "Stopped").
Each section is lit (`tint-hover`) and lifted on its own, so the subagents never light the line: the **todo** button (only as wide as its glyph, blocks and count) opens the todo reader; the **subagents** (only as wide as their glyph and blocks) open the strip sheet (below).
The **progress line** is plain words, except while it is a running command or a streaming thought: then it is a `<button>` (`aria-haspopup="dialog"`) with a **peek**: the pointer resting on it for 250ms (fine pointers only), a tap, a click, Enter or Space lift a non-modal popover above it (Base UI, the level 2 floating surface: `raised` fill, 10px radius, the `float` shadow, at most 36rem wide, `role="dialog"`, nothing in it moves), and the pointer leaving, Esc, a press outside or the step ending close it.
For a command its compact head is the eyebrow "OUTPUT", then "· 6 lines · 41s" `muted`, and an `Esc` keycap at the right; its body is the command's newest 6 output lines in `code-sm` on `code-bg` (`LiveOutput`; stderr keeps its `error` tone and its "err" gutter).
For a thought the eyebrow reads "THINKING · 12s" over the thought's text so far (`md-quiet`), its newest lines in a box at most 160px tall.
Waiting for the model, writing the reply, Needs you, waiting on subagents and compacting have no peek.
Without a line the subagents sit alone at the right end.
Each button's name is its own sentence ("Todo 2 of 7 done, 1 in progress, 1 blocked, 3 to do.
Show the list"; "Running go test ./…, under a minute.
Show the output"; "Subagents: 5, 1 failed, 3 running, 1 done.
Show the subagents"), the plain progress line's sentence is `sr-only` beside it ("Now: Build the index page"), and the blocks and words on screen are `aria-hidden`, so nothing is read twice.
A polite `role="status"` region beside it speaks only "Working" when a turn starts, "Compacting the conversation", a retry of the main agent's call ("Retrying: rate limited"), a todo row the turn finished ("3 of 7 done, 1 in progress, 3 to do", every open stage counted) or blocked ("Blocked: Sign in to the registry"), and a stop ("Stopped: credit limit"), each once, at most one every 5s (the latest waits), and never the clock or the intent.
Only the live line's mark moves on it.
While it shows, **Jump to bottom** is a 28px arrow-only button (same `secondary` fill and `float` shadow, "Jump to bottom" as its name and tooltip) on the row, between the progress line and the subagents (at the row's end without them); while the strip has something to say but draws no row (editing a message, answering a plan) the arrow stands alone at the row's end, and with no strip the button keeps its label and takes the centre.
It comes and goes through `Appear`; pressed while focused, it hands focus to the conversation region as it leaves.
A running subagent's retried call hangs under its row in `caption` `muted`, aligned with its name: "Retrying, attempt 2 · HTTP 429 · rate limited", in visible words, not a tooltip.

## Strip sheet and todo reader
Pressing the strip's subagents opens the **strip sheet** (the documented exception to anchored readers: fixed off the strip, never beside what opened it), the one home of subagents.
On a wide screen it is one modal box of fixed place and size: 560px wide and 70% of the viewport tall, its right edge flush with the strip's right end and its foot 10px above the strip, the subagents button lifted above a 160ms dim, so the counts stay in view and the sheet repeats none of them.
A reply's subagent chip in the conversation opens the same box (see Transcript, Subagent sheet); a subagent row opens the subagent in the Conversation pane instead (Subagent view).
Its compact head is `Workflow` and "Subagents" (`ui` 500, its `h2`) and the close button; the body is the subagent sheet's list, which keeps its own foot.
It opens with focus on the list; focus stays inside; Esc, the close button or a press outside closes it and gives focus back to what opened it, unless a jump into the conversation takes it on.
A phone (or a strip given way to another) gets it as a sheet from the bottom (grab handle, 70% of the screen, a Close button, no key hints).
It comes and goes on opacity and an 8px rise, or the sheet's slide, in 160ms; nothing in it moves while it is open.
Pressing the strip's todo button opens the live list as the **todo reader**, the same 440px anchored reader a reply's foot opens (below), above the button and aligned with its start, the button lifted above the dim: "Todo" (or "Plan" while it carries an approved plan) in its head with the meter and "2 done of 6", a facts line only when there is something to say ("Left by the last turn; this turn has not changed it yet" while a working turn has not touched it; idle, "As the last turn left it, 14:02", when the newest turn that changed the list ended; "N more not shown" for the rows past the first 100, and "3 turns" once the kept records are read), then the sections by turn (below), "now" in `accent` after the row the work is at (first among those in progress, only while the Thread works), and the foot "Esc close · Read only · to change it, ask in the chat".
It opens with focus on its heading.
A phone gets it as a sheet from the bottom, which covers the strip and so repeats the stage blocks on top.
Its rows: each its stage's glyph (never a ring), its title, wrapped rather than cut (in progress 500 `ink`, done `muted`), a blocked row's reason under its title in `warning`, and, when uam could tell, the subagent that first wrote it as its identity dot, with its name beside it unless the title already says it, a button that opens it once its name is known (see Transcript, A subagent by name); a screen reader hears ", by {name}" and ", In progress", ", Blocked", ", To do" or ", Done".
A row the agents reopened (uam saw it leave done) adds `RotateCw` and the count in `accent` after its title ("↻ 2"; a screen reader hears ", reopened 2 times").
**Sections by turn**: the live reader and the history reader read the Thread's kept records as they open and group the rows by the turn that added each, newest turn first: the first record holding a row's id is its turn, and a row no record holds yet is the latest turn's (the running turn has no record until it ends).
Until the records arrive, or when they cannot be read, the sections are the stages, as a reply's foot shows them.
A turn's head is the eyebrow "Turn 3 · 3:30 PM" (its 1-based number among the Thread's timings and when it started) with its tally at the end ("1 done · 2 open · 1 blocked", `caption` `muted`), then the first line of the prompt that started it, quoted on one line in `body` and cut with an ellipsis (the user message when the page holds it, else the record's intent, else nothing), and "Go to turn ↗" (`accent` link), which closes the reader and lands on that prompt as a subagent group's jump does.
Its rows follow by stage (in progress, blocked, to do, done), newest first within a stage, with no Show all.
A turn whose rows are all done folds to one line, "▸ Turn 1 · 2:41 PM 4 done “prompt…”", a button that opens it.
**Row detail**: a row's title is a button that opens its detail under it, one row at a time, in a `tint-well` box: the row's note (a blocked row's already stands under its title), "Waits on" and "Unblocks" (the rows its `depends_on` names and the rows naming it, each its glyph and title, a button that opens that row's detail and takes the focus, unfolding its turn), "History" from the turn records then the live list ("added 3:31 PM · blocked 3:36 PM", one step per status change; "reopened" when it left done), then "Go to turn N ↗" and, when a subagent wrote it, "Open {name} ›", which shows the subagent.
Esc and the close button close the reader as before.
**Rails**: when a row waits on another (Copilot's `todo_deps` table, which uam asks the agents to fill), a reader by stage shows its open rows as one list (by stage, newest first) with Done its own section below, and a reader by turn keeps its sections with one gutter down the whole list, crossing the section heads; the dependencies among the open rows shown are drawn in that gutter left of the glyphs (a link into a folded turn is not drawn; the row's detail still lists it): one 7px lane per row waited on, a trunk from it to an arrow at each row that waits; the two rows of a loop (rows waiting on each other, through any others) get lanes of their own beside the glyphs in `accent`, a blocked row's wait on a row not done is `warning`, any other link `faint`; loops take the inner lanes, then the shortest trunks.
At most 8 lanes; links past them are not drawn.
The facts line adds "1 loop" and "N more links not drawn".
Pointing at a row (a tap on a phone) lights its links and dims the others to 25%; a screen reader hears ", waits on {titles}" on each row.
A list without dependencies keeps its sections.
Every stage section lists its rows newest first (by their last status change, then the latest added), and Done shows its newest 8 until "Show all N" (the list kept growing with the recent rows at the bottom).
The service keeps at most 100 rows of a long list: the latest open rows, then the latest done (`agentapi.RecentTodos`).
**Board**: Settings → This browser → Appearance & alerts → **Todo dependencies** (Rails | Board, kept per browser in `uam.todoGraph`, whose stored "graph" means the board, Rails by default) swaps the sections for a dependency board when rows wait on others, in the same reader widened to `min(60rem, 100vw − 2rem)`.
The board is a fixed grid, no layout engine: columns are the turns that added the rows, oldest first (their head the eyebrow "Turn 2 · 3:05 PM" and the prompt's first line, quoted and cut), lanes are the agent that wrote each row (the main agent first, then each subagent by its identity dot and name, a button that opens it, "subagent" under it), and each row is a card in its cell, in the turn sections' order.
The lane column is 152px and each turn column 256px, its left 40px a gutter for the arrows, so no title or prompt moves a column; many turns scroll sideways inside the reader.
A card is its stage's glyph and title in `caption` on `raised`, outlined `accent` in progress (2px for the row the work is at), `warning` blocked, `hairline` done with `muted` words; a screen reader hears its stage and ", waits on {titles}".
uam draws every dependency on the board in one SVG over the grid, measured once fonts are ready and whenever the grid resizes: an arrow from the row waited on to the row that waits, routed at right angles through the cell's left gutter within a column and as a curve across columns; a blocked row's wait on a row not done is `warning`, any other `faint`.
A legend follows ("→ waits on", "— blocked wait", "A card opens its row; a lane opens its subagent"), and the facts line adds "N turns" and "N links".
A card opens the row detail below the board (note, Waits on, Unblocks, History, Go to turn, Open subagent), one card at a time, dimming the arrows not its own to 25%; a row named in the detail picks its card and takes the focus.
**Stages** look the same on every surface (the strip's blocks, the reader and a reply's foot): in progress `CircleDot` `accent`, blocked `Ban` `warning`, to do `Circle` `muted`, done `Check` `success`; no count is colour alone (its glyph, and its words on screen or in the name).
Opened from a reply's foot, the **todo reader** shows the list as that turn left it, below the foot, as a 440px anchored reader of its own: its compact head holds the `ListChecks` glyph, "Todo" (its `h2`), the meter, "2 done of 7" and the close button, then a facts line, "As this turn left it, 14:02 · 2 left open" (or "all done"); eyebrow sections follow, one per stage with rows, in the stages' order (In progress, Blocked, To do, Done), each eyebrow behind its stage's glyph and with its row count in its stage's colour; its rows are the live reader's, and its foot reads "Esc close · Kept by uam when the turn ended".
It opens with focus on its heading.
Pressing the strip's todo history button opens the **history reader**, the ledger: the same 440px anchored reader above its button (a phone's bottom sheet), every row uam ever kept for the Thread, merged by row id from the records of all its turns, which it reads afresh each time it opens (`GET /api/sessions/{id}/todos/history`: the last record per held turn, in the turns' order, and `live`, the open conversation's list or, for a closed Thread, the last list uam wrote to `todos.json` beside the records when a turn ended).
Its compact head is the `History` glyph, "Todo history" (its `h2`), "7 rows · 3 turns" (`caption` `tabular-nums` `muted`) and the close button; its facts line reads "Every row the agents kept, with when it changed; rows they removed stay here" ("…" while the read runs, the error's words when it fails).
The body is the sections by turn (above), each turn's rows by stage, each newest change first; each row is the todo reader's row with a **stamp** under its title (under a blocked row's reason) in `caption` `tabular-nums` `muted`: "done 13:58 · turn 2", "in progress since 14:03 · turn 3", "blocked 13:53 · turn 2", "added 13:40 · turn 1", when the row's status last changed and the 1-based turn, among the Thread's timings, whose record first showed it so (a change the running turn made has no record yet, so no turn).
The live list is the newest state: its rows win, and a row it no longer holds adds " · removed from the list since" in `faint`.
The subagent that wrote a row stands at the row's end as in the todo reader.
The foot reads "Esc close · Kept by uam when each turn ended" (a phone: the words only).
It opens with focus on its heading and gives it back to the button; Esc, the close button or a press outside close it.

## Account allowance in Usage
In the expanded sidebar the Usage button is the footer's Usage and AI button (see [[design/shell-and-navigation#Sidebar]]).
On the collapsed rail it is a flat 40px button that stacks the share left as text ("93%", `caption` medium; `ink` when healthy, else in its tone) over a 24px meter in the pace tone, then the `Cpu` glyph with the model calls in flight (the glyph alone, `faint`, while idle) and the terminal glyph with the local count, so it reads without a hover; its tip and accessible description carry the whole sentence.
The number is the share of the allowance left (`remaining_percent`), never the share used.
Pace compares average consumption so far with the allowance budget per working day.
Time counts working days only, Monday to Friday in the browser's time zone, with no holidays: the current one by the share of it gone, while a Saturday or Sunday adds nothing (use made then still counts), so the pace holds from Friday's end to Monday and there is none before the period's first working day.
Under pace (spending slower than the budget, so allowance is left at the reset) and on pace are green, and ahead of pace is red; within 5% of the budget is on pace.
An exhausted allowance stays red.
When Copilot omits the reset date, use its fixed first-of-month UTC reset.
Stale data, missing quota and unknown billing periods are grey.
Unlimited shows ∞ and unavailable shows —.
Usage is an anchored reader (see [[#Floating panels]]):
- **Head:** "Usage" (`display-sm`) with its help tip, and the share left at the right.
- **Now** ("Model working now" beside the label), first, so a phone reaches by tap what the tip says on hover: one 32px row per Thread at work (44px to a touch), in the Thread list's order, a link that opens the Thread and closes Usage: a `Cpu` glyph in `accent` and "Model", "Model · subagents" or "Subagents", or a terminal glyph in `success` and "Local tool", the Thread's name between.
  Threads the service counts but does not name read "n more threads" in `muted`; Background AI calls follow as a row of their own.
  While idle, "Nothing running" sits beside the label and the section is that one row.
  An older service that names no Threads gets its counts in words.
  Absent when the service does not report `model_calls`.
- **Allowance** (provider and unit beside the label): the used count in `display-md` over "/ 1,500 used", plus the overage in `error`.
  The pace sits in a pill at the right: `success-wash` with a check, `error-wash` with a warning glyph.
- **Month bar:** shown for Copilot's calendar month only (`quotaBurn`).
  The account reports only the total so far, so it is one 8px bar, not a chart:
  - what is used, in the pace tone;
  - that pace carried on to the reset, the same tone at 30% (to the end when it runs out first);
  - a 2px `ink` tick at the even pace's budget to date.

  A `meta` legend line under it says "Used 101 · Budget to date 228 · At this pace ~602" and, at the right, the cap.
  The bar is an image named with the same.
- **Reset:** on the used line, "101 / 1,500 used · Resets Nov 1"; its title gives the date, time and days left.
  Where the pace lands is the bar's legend ("At this pace ~602", or "Runs out ~Oct 26" in `error`, a working day in local time; the reset date is UTC's).
  Another provider, without the bar, gets an At this pace row ("About n working days left").
- **Tokens** ("recorded by UAM"): the period tabs, the totals and the models by token usage.
  **Overview** shows the top five, the rest folded into an "Other n models" row; **All models** shows every model in the same rows.
  There is no model search.
  Total tokens has no model count under it; the All models tab carries it.
  Total tokens, Estimated cost and Cache saving sit three across; when the section is narrower than 22rem (a phone), Total tokens takes the first row and the other two share the second, so no label wraps.
- **Foot:** "Updated 1m ago", unpriced models with **Add prices**, and **Estimates** with its tip.

From the sidebar footer's button it opens above the button (right of it on the collapsed rail), over the dimmed page with the button lifted above the dim; Esc, a press outside and its close button close it, and focus returns to the button.
On a phone it is a bottom sheet.
It is one 36rem column, as tall as its content up to 50rem, so a short model list leaves no blank space: the allowance above the tokens.
The overview's top five models (and their "Other n models" row) fit without scrolling.
In both views each model is one line, its name, then "$1.87 · 1.3M · 78% cached", with the whole wording in its tip, over its token-split bar.
In **All models** only the model list scrolls, and only vertically.
The body scrolls whole only when the screen is too short.
The quota comes from the provider, not UAM's token-cost estimates.
