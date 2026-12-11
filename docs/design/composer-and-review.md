---
id: design/composer-and-review
kind: design
summary: Composer layout, toolbar folding, answer mode, background tasks, and Since you left / evidence review design.
status: current
topics: [design, composer, answer-mode, background-tasks, evidence-review, since-you-left]
covers:
  - web/packages/ui/src/components/Composer.tsx
  - web/packages/ui/src/components/ComposerTools.tsx
  - web/packages/ui/src/components/BackgroundTasks.tsx
  - web/packages/ui/src/components/Finish.tsx
  - web/packages/ui/src/components/Changes.tsx
  - web/packages/ui/src/components/PlacePicker.tsx
  - web/packages/ui/src/components/AskAside.tsx
  - web/packages/ui/src/components/WaitingLine.tsx
  - web/packages/ui/src/components/Attachments.tsx
  - web/packages/ui/src/components/CommandOutput.tsx
  - web/packages/ui/src/lib/toolbarFold.ts
  - web/packages/ui/src/lib/answer.ts
  - web/packages/ui/src/lib/review.ts
---

# Composer and review components

## Composer
The floating control plane: `raised`, `lg`, the `float` shadow, detached from the pane's foot by the gutters (16px below) and overlapping the transcript's last 40px, which fades out beneath it (the dock's gradient); the transcript's 48px bottom scroll padding clears it, so a row focused near the foot scrolls out from under the fade.
The composer keeps its normal shadow and fill on focus; the caret shows where typing goes.
One surface: the textarea (`chat`, `field-sizing: content`, 56px to 40dvh, to 30% of the visible height while the on-screen keyboard is open) above one control row.
From left: **Attach**, then the pickers; at the right the branch (below), then the actions, with the primary button always last so Stop and the other action rise in beside it and nothing else moves.
A Send that cannot act now is `aria-disabled`, not `disabled`, so hover and focus still show its tooltip saying why ("Type a message or attach a file first.").
A settled or archived Thread's composer is that row alone, 44px on `raised` with the float shadow: no textarea and no pickers.
From left: `Archive` in `muted` and "Settled" (`ui` 500, `ink`) with a secondary `sm` **Reopen** beside it, the Thread menu's action (an archived Thread reads "Archived" and, in `caption` `muted`, "This thread is read-only."); at the right the model, effort and context, and permissions and execution as one line of `caption` `muted` text ("Claude Haiku 4.5 · Default · 200K · Safe"; values, not controls: its tip and its name list each with its label, the model the latest turn was routed to, and that the Thread is read-only), the live **Tools** button, a hairline, the background tasks, the branch and the time split.
Its warnings (uncertain, rejected, errors), a command's result, the queue and kept attachments stand above the row when there are any.
Once reopened the textarea is back and takes focus.
On a narrow row the text truncates, then the row folds as below and wraps; nothing overflows at 390px.
When the row runs short (side panels open beside the sidebar), it folds in a fixed order, the least important first, each fold keeping the ones before it (`lib/toolbarFold`): Permissions and execution drops the execution word ("Safe"); Effort and context becomes its glyph; Permissions and execution becomes its glyph; both move into the **More** menu; the Model picker becomes its glyph, and so does Tools; and only then does the row wrap: the branch and the time split take a row of their own under it, where the branch's name truncates before anything overflows, while the actions keep the first row's right end (on a phone Send stays beside the pickers, with no gap above it).
A folded control keeps its accessible name and its tooltip leads with the value ("Model: GPT-5 mini").
The Model's name may truncate, but only once the other pickers have moved into More and never below 48px (about five letters); it folds to the glyph instead, so no label shows as one letter.
The row refolds when its width or contents change, by one attribute on the row, without rendering the composer.
On a phone the effort/context, permissions and execution pickers fold into a **More** (`Ellipsis`) menu that holds the same groups, the account allowance lives in Usage and the per-turn cost estimate stays in the Tools panel's Context tab; the row stays one row at 420px.
**The suggested reply** is ghost text in the empty textarea, in place of the placeholder: `chat` (`chat-lg` on a phone) in `muted` italic, so it never reads as typed text, in the textarea's own padding, on a layer over it and out of its flow, so it never changes the composer's height; it clamps to two lines with an ellipsis.
Right Arrow or End in the empty box takes it, and so does a `subtle` icon button at its end, an arrow alone named "Use suggestion", on every pointer (its tooltip names Right Arrow).
The textarea's accessible description carries it; the visible copy is `aria-hidden`.

- **Pickers** (on a phone their menus span the viewport less the 8px collision gutters, so a wide menu never hangs off its trigger; the Model's choices are a bottom sheet there instead, as Tools is: head `Cpu` + "Model" + close, each provider an eyebrow section of radio rows with their cost line, opened on the current choice; a choice saves and closes it): Model (`Cpu`, value in `caption`; its tooltip adds "Latest turn ran on ‹model›" when routing differed), combined Effort and Context (`Gauge`, e.g.
  "High · 200K"; effort levels read as words, "Extra high" for `xhigh`, while the value sent stays the provider's; it names only what can change, and for a model that fixes both it reads "Default", disabled, with the reason in its tooltip), and **Permissions and execution**, one menu for how freely the agent acts: a Permissions group (**Safe**, **Assisted**, **Allow all**) and, where the provider reports execution modes, an Execution mode group under a separator (Interactive, Autopilot, with the objective, reasons and Retry). The Execution mode group shows only while Settings → Conversation → High risk → Autopilot is on, or for a Thread that is in Autopilot (to leave it: Autopilot is then disabled, its description "Off in Settings"); `/autopilot` and a plan's autopilot actions are hidden with it, and a typed `/autopilot` then gets the refusal without the confirmation below.
  Its value reads both, "Safe · Interactive" (the mode as reported, so "Plan" too; "Execution unknown" in its place while the last reading is no longer current and the Execution mode group shows; permissions alone where there are no execution modes), and its glyph steps by risk: Safe · Interactive `ShieldCheck` in `success`, Assisted `Shield`, Safe · Autopilot `ShieldHalf` in `warning`, Allow all · Interactive `ShieldOff` in `attention`, Allow all · Autopilot `ShieldAlert` in `error` (the glyph only; the control stays neutral).
  The menu's first line and the tooltip say the step in words, in the step's tone.
  The pickers are separated by hairlines.
  The combined menu has two named sections; unsupported choices show their reason.
  Model/effort/context changes stay disabled during a turn.
  Permissions can change during a turn.
  A subagent's values remain visible and cannot change; a settled or archived Thread's are text on its one row (above).
- **Tools:** one `subtle` `sm` button after Model for the Thread's context, usage and custom agent, in place of a control each: `SlidersHorizontal` in `faint`, "Tools", the context bar (below, once a limit is reported) and a `ChevronDown`.
  Its accessible name carries the context ("Tools.
  Context 84.3K of 200K tokens · 42%") and its tooltip lists its tools.
  It opens one anchored reader (480px, a bottom sheet on phones) over the dimmed backdrop with the button lifted: the head (`SlidersHorizontal`, "Tools", close) holds a tab row (Base UI tabs, `ui`; the chosen tab `tint-selected` under `ink`), one tab per tool the Thread has, in the order **Context**, **Usage**, **Agent**: Context only where usage is reported or the provider reads a context breakdown, Usage only with native usage metrics, Agent only where the provider selects custom agents; a Thread with none has no button.
  The body has one fixed height (min(440px, 60vh); 60dvh in the sheet) whichever tab shows, so switching never moves or resizes the panel; it scrolls inside.
  Context holds the latest report (used/limit/percentage, "Compacts at 80% (218K tokens)", prompt/cache counts, the Thread's AI units, the per-turn estimate) and, on a provider that reads it, the native breakdown; Usage (the budget first, then logical tables that fit) holds **Budget** first: a set budget is a meter (`hairline` track, `accent` fill, capped at full) with "12.4 of 20 AI credits since set · 62%" under it and "stops at 20" at its end, a thinner `hairline-strong` meter for the account quota, its warn notes, and a `secondary` `sm` **Change** (or **Set a budget** without one) that opens the form under the meter and closes it once saved; then **This Thread**: six `tint-well` tiles three across (two on a phone), each a `caption` label, a `title` figure and a `caption` sub line: AI credits (recorded; requests), Model time (calls · share), Local time (runs · share), Tokens in (from cache), Tokens out (reasoning), Code (files; +added in `success`, −removed in `error`), "…" while a read runs and "Not available" where the native read cannot happen, the reason once under the grid (on a closed or inactive Thread Tokens in and Tokens out come from the Thread's session log instead, with their cache and reasoning sub lines only where its records have them, and the reason adds "tokens are from the session log"; Code stays "Not available"), with the section's Refresh and the waiting time in its line; then four native details, closed by default (a `faint` `ChevronRight`, no animation): By model, By agent, Local time by tool (each tool's local time on a thin `success` bar, the top five and the rest folded) and Tokens, each a small table with right-aligned figures; Agent holds the Default agent and the Project's agents as radio rows with their descriptions, disabled with the reason during a turn.
  A tab mounts its body only while shown, so its native read happens on open and stops on close.
  The foot carries `←` `→` tool (with more than one tab) and `Esc` close, and the tab's note; arrow keys move between tabs, Esc closes and returns focus to Tools.
  The panel keeps the last tab chosen; `/context` opens it on Context.
  A change of Thread, conversation, selection, stage or open state closes it.
- **Context bar:** a flat 36×4px bar (`hairline-strong` track, rounded) and its share ("42%", `caption` `tabular-nums` `muted`) on the Tools button, absent until the conversation reports usage; the last report stays on the button across a reopen and a restart until the next one, and a model change clears it.
  The fill is `accent`, `attention` at 80% and `error` at 95%, where the share gains the word and the tone: "84% context", "96% context".
  A 1.25×8px tick in `ink` crosses the bar where the conversation starts compacting (the open conversation's threshold, else Settings → New threads, 80% by default).
  A bar, not a ring: the Working mark is the only ring on screen. A phone, or a row folded to `model`, keeps the bar (28px) and drops the share; the button's name keeps it ("Tools. Context 84.3K of 200K tokens · 42%").
  The per-turn input-cost estimate (using current context, cache-read prices, and long-context pricing where known; excluding output) lives in Tools → Context and on each Model picker choice. Account allowance lives in Usage (see [[design/controls-and-status#Account allowance in Usage]]).
- **Background tasks:** the Thread's background shells (never a shell its agent waits on, such as a turn's own command or a subagent's: that is a step, not a background task), after the pickers and only while it has any: a quiet chip with the `Terminal` glyph (`accent` while any runs, else `faint`) and how many run in words ("1 shell", "3 shells"; a phone, or a row folded to `model`, keeps the number), or the `Terminal` glyph alone once none runs or the status is unavailable ("Background tasks: 1 running", "Background tasks: 0 running" as its name and tooltip, so the number and the name agree).
  A click or tap opens an anchored reader above it (up to 384px, the chip lifted above the dim, a bottom sheet on a phone; the list scrolling past 256px): its head "Background tasks" with how many run (or that the status is unavailable), each shell's description, its status in plain words (Running, Idle, Completed, Failed, Cancelled, else the reported word; the trigger's count already says how many run, so no chip), its command in `code-sm`, **Output** on a shell whose output can be read (the provider reports which; a Copilot attached shell has none), and **Stop** on a running one, which confirms first (Confirmations), then the Esc keycap foot. A shell the provider refused to stop keeps its row and status, has no **Stop**, is not counted, and says in one `caption` line under its command that UAM cannot stop it.
  **Output** closes the reader and opens the shell's output in the command output panel (`SquareTerminal` + the command): mono `code-sm` lines read from the start, 8 KB at most a read. While more waits, **Load more** and **Jump to latest** under the text; Jump to latest replaces what was read with the newest chunk, under the `muted` caption "Earlier output was skipped.", and the view moves to its end; once caught up with a running shell, the caption "Running. New output appears here." and a read every two seconds while the panel is open and the page visible, which keeps the view at the end only for a reader already there; at the end of a finished one, "End of output.". Output that cannot be read says so in one `caption` line ("This command’s output cannot be read here.", "The rest of this output is no longer kept.", or for a finished shell with nothing to show "No output. The command printed nothing, or its output is no longer kept."); a failed read shows its error with **Try again**.
  Unknown status says so and disables Stop.
  It stays on a phone, where the row still fits.
- **Branch** (on the control row, left of the actions, 28px; it never spins): every fact once.
  First, where the Thread runs: in the Project folder the branch dropdown alone (`GitBranch`, the name in `ink`, `ChevronDown` in `faint`; it opens the branch menu, plain text when the Thread cannot switch), in its own worktree "Worktree" in `muted` and the branch in `ink` behind `FolderGit2`, read-only, the whole branch and the path on its tip (the folder, named for the branch, is left out).
  No "Current branch" label.
  A draft offers a segmented **Project folder | New worktree** (`Folder`, `FolderGit2`) before the branch dropdown, in a 32px row under its composer (`ComposerFoot`), outside the composer's surface. (Routines reuse the same **Runs in** control; see [[guide/agents-and-automation#Routines]].)
  What the turn waits on now is not here: it is the status strip's live line.
  The time split is not on the row: Tools → Usage shows it.
  The branch's name is capped at 192px with its picker (plain text carries the whole name in its `title`); when the control row has wrapped the name truncates further, so nothing overflows at 390px.
- **Actions** at right: while a turn runs, **Stop** (a round ink button like Send, square glyph; red is for errors and destructive confirmations, never a control at rest), then one primary split pill of two `icon-md` halves (44px on a coarse pointer) joined by a 1px `on-primary` rule: a glyph with no visible text, named (`aria-label`) and drawn for what Enter does (the setting: **Send now** (steer) by default with `ArrowUp`, the same arrow as Send, since it goes at once; or **After this turn** (queue) with `ListEnd`, the waiting strip's glyph, since that is where it lands), and a `ChevronDown` half ("More send options") that opens a menu above it holding the other action, in words, with its shortcut; on a phone it stays on the toolbar's row, wrapping under it only when the row cannot hold every 44px target.
  Otherwise **Send** (round primary, `ArrowUp`).
  Every action is a glyph; its name is for screen readers and its tooltip, which says what it does and carries the shortcuts: Enter does the named action, Ctrl+Enter (⌘+Enter on a Mac) the other, Shift+Enter adds a line.
  Up from the first line (or an empty textarea) recalls the Thread's previous prompts newest first, shell-style, with the caret at the end; Down from the last line comes forward and, past the newest, restores the draft, as does Escape.
  Editing a recalled prompt makes it the draft; chips and uploads are untouched.
  An open inline picker takes Up and Down first.
  When a steer is impossible (the provider cannot steer a running turn, or the draft's model settings differ from the turn's) Send becomes After this turn and Enter queues; Send now stays in the menu, disabled, with its reason under it, and a note above the textarea says why.
  Read-only Threads show no send controls.
- **Answer mode:** while a question with one question waits on the open Thread, the composer is its one place: the question is the composer's extension, above what answers it, on the same surface.
  From the top: the `chip-attention` with the `MessageCircleQuestion` glyph ("Needs answer", the card's cue), the question as markdown in `ui` (its header in `caption` `muted` above it), and its choices as selectable rows (a radio, or a checkbox where several may be chosen; 32px, 44px on a coarse pointer; the chosen row fills `tint-hover`); the chosen option shows there and nowhere else; the chosen radio's row ends in "Click again to answer" ("Tap again" on a coarse pointer, `caption` `muted`), and choosing it again sends it, so a recommended option is one click away and any option two.
  Where several may be chosen the chip row adds "Choose any that apply" in `caption` `muted`; for Copilot, whose `ask_user` has no such flag, the adapter marks a question whose text ends in "(Choose any that apply)" (the convention the Thread prompt and the `uam` skill give the agent), drops the marker, and hands the CLI the chosen labels joined by ", " as a free-form answer.
  Every question takes a typed answer (Copilot's `ask_user` accepts one even when the agent sent `allowFreeform: false`), and the answer is exactly one of the chosen options or the typed text: typing clears the chosen options, and choosing an option clears the typed text.
  An option whose label ends with "(Recommended)", in any case (the first, if several do), arrives chosen, else the first option of a single-choice question (a "choose any" question starts empty), once per question: a change, or a clear by typing, stands, and its label shows and is sent as offered.
  The question and its rows scroll inside a box capped at min(240px, 30dvh), never the surface, with no mask; a fading rule separates them from the textarea.
  The placeholder reads "Type your answer…" when nothing is chosen and "Or type your own answer…" when an option is ("Choose an option above…" for a question that takes no free text).
  The action row reads Stop · Decline · **Answer**: Decline is a round `icon-md` `danger` button with the `X` glyph, named "Decline" ("Decline to answer this question" its tooltip), that rises in beside Stop and leaves with the question (the same enter and exit as Stop); the primary is the round Send, named **Answer**, with `ArrowUp` (Enter; Ctrl+Enter does the same, Shift+Enter adds a line; the send-mode setting does not apply), enabled by a chosen option, or by typed text where free text is allowed.
  Nothing goes with an answer: Attach stays visible, dimmed and `aria-disabled` with "Answer the question first." as its reason, a dropped or pasted file is refused with the same words as a `warn` note (no drop overlay), and `@`, `/` and `$` open no picker (an answer is plain text, never a file or a command). The one exception is a question whose provider advertises image support (Copilot CLI 1.0.116+ sends limits on `ask_user`): Attach, paste and drop then take images of the advertised types, alone or with the answer, other files are left out with "An answer takes images only." as a `warn` note, and the service checks each image against the question's type, size and count limits.
  The mode has its own buffer: the Thread's draft is parked when the question arrives, is what the storage keeps meanwhile, and comes back when the question resolves, however it resolves (answered, declined, withdrawn, answered from another tab); an answer left unsent stays only where the draft was empty.
  Once the answer succeeds, its text and images leave the composer even if the live update arrived first.
  Sending: the typed text is the answer, else the chosen options.
  A 409 or 410, on Answer or on Decline, shows the card's wording as a `warn` note here.
  A question arriving on a desktop focuses the composer when nothing else holds focus, never on a touch screen.
- Notices (uncertain, rejected, errors) sit in a strip above the textarea (above the one row of a settled or archived Thread), separated by spacing alone; the queue is a disclosure strip with numbered rows, a per-row edit (a pencil: the row's text becomes a Textarea with ghost **Cancel edit** and secondary **Save**) and cancel, Resume and Clear.
- **Waiting line:** a request out of view (a subagent fills the pane, or the conversation is scrolled away from its foot) is one `raised` `md` row above the composer, on the `raised` shadow, in `caption`: "1 request" or "N requests" in `attention` `tabular-nums` (never "waiting", the queue strip's word), then up to three rows of the kind (`ink`), who asked (`muted`, left out on a phone) and what is asked on one truncated line (`body`), "and N more" beyond them, and a `secondary` `sm` **Show** at its end, which returns to the Thread's foot where the request is answered.
  It answers nothing, and never shows while the request itself is in view: a request is said once per place.
- **Arrival guard:** a request that arrives over a draft takes no Enter for 600 ms, a card that just appeared takes no Enter or Space for 600 ms, and a card never puts focus on an action (a form card focuses its first field).
- **Edit strip:** while a past prompt is edited, a flat strip above the textarea: the `accent` pencil, "Editing your prompt from 10:42" in `ink`, what sending removes in `caption` `muted`, a `sm` Segmented (**Conversation only** first and chosen by default, **Conversation and files**), and an `icon-sm` close; under it one `caption` line names the files that Conversation and files restores (`mono`, `body`; a file outside the project in full with "(outside the project)" in `warning`), twelve at most and "and N more".
- **Inline pickers:** typing `/` or `$` as the first character or `@` at the start or after whitespace opens a level-2 listbox above the textarea, full width on phone and 440px from `sm` up, max height min(300px, 40dvh).
  Rows are 30px (44px on touch); the highlighted row is `hairline` under `ink`, its secondary text a step darker (`muted` to `body`, `faint` to `muted`) so it stays readable there; `/` groups rows under Commands and Skills, `$` offers only Skills, and `@` lists files and folders in `caption`.
  Changing the query or branch hides previous file matches until the new results arrive.
  Focus never leaves the textarea, which drives the list through `aria-activedescendant`: Up and Down move, Enter or Tab picks, Escape dismisses.
  Loading, empty, and reason lines (for example, an unavailable provider catalogue) sit inside the popover.
- **Ask aside (`/btw`):** `/btw` is the first command in the `/` list wherever the Thread can take an aside (the provider answers asides, the Thread is not read-only, and it is not a new Thread); while the conversation is closed the entry is dimmed with "Ask aside needs the Thread's conversation open.
  Send a prompt to open it first."
  Its question is optional: Enter with `/btw ‹question›` asks aside instead of sending (Send reads "Ask aside"), clears the composer and opens the **Thread's asides reader**; a bare `/btw` (Send reads "Show asides") only opens it.
  The reader is an anchored reader on the composer (up to 640px, a bottom sheet on phones) over the dimmed backdrop: head `MessageCircleQuestion` + "Asides in this Thread" and "‹n› asides, oldest first.
  Answered from this conversation with its current model, without tools.", one eyebrow section per aside (its clock time, then "while the agent worked" or "after the turn ended" in `muted`), and the foot `Esc` close, `/btw` ask another and an `Info` tip, "Never sent to the agent.".
  It lists every aside kept with the Thread, oldest first, scrolled to the newest: each the question as typed (`ui` `ink` medium, `code` spans as code, long ones clamped) and its answer as Markdown, "Waiting for the answer…" in `caption` `muted` while it waits (words, no ring), or the error in `error`.
  With none yet it says "No asides yet.
  Type /btw and a question to ask one."
  Asides never interleave with the transcript: each turn with asides gets a **btw chip** in its reply's foot (`MessageCircleQuestion` + "btw" + the count, `stamp`, on `raised`; it keeps the foot in view like a todo count), or in its message's foot while the turn runs or if it ended without a reply.
  The chip shows the one ring while an aside of that turn waits.
  Pressing it lifts the chip above the dimmed page and opens the same reader under it, "Asides in this turn", with that turn's asides oldest first and no facts line.
  Esc or close hides a reader; a question still waiting goes on and lands in the history.
  One aside waits at a time; leaving the Thread drops it, and a failed one stays in the page only.
  A new aside carries up to five of the newest kept ones as context in its question, the oldest dropped first to stay within the service's 16 KiB; no reader shows that wrapping.
- **Command outcomes and execution:** alias search and literal argument choices reuse the inline picker.
  Disabled commands carry a reason and never fall through as prompts; catalogue failures hold slash input with Retry commands.
  Command results use a compact composer strip for text or explicit subcommand choices, or open existing controls.
  The strip holds only confirmations and choices, one short line or a list to pick from; a native command's longer output (Markdown, or text of more than one short line: `/context`, `/usage`, `/env`, `/skills`) opens in the **command output panel** instead, a right side panel like Files (`SquareSlash` + the command, a close button; inline from the side-panel breakpoint, a sheet below it) that replaces the other right panels and is replaced by them, so the composer never grows with it.
  A press in the composer leaves it open (the next command is typed there), a press on the conversation's empty canvas closes it with the other inline panels, and closing it returns focus to the conversation only when focus was inside it; a polite status line says where the output went.
  Its plain output is terminal output: it keeps its line breaks and is set in `code-sm` mono like a tool's output; Markdown output renders as Markdown.
  The body is a labelled, keyboard-reachable scroll region; a new run replaces the output and starts at its top.
  Execution mode shares the Permissions and execution menu in the composer toolbar; its group shows objective state, reported turns, credits, limits and reasons.
  Unknown observations stay qualified.
  Stop remains available during autonomous continuation, including between turns, and never optimistically claims completion.
  Safe/Assisted/Allow all remains the separate permission policy.
- **Chips row:** picked `@` files and uploads sit in a wrapping row above the textarea.
  An upload chip is a 44px `sunken` well holding a 36px thumbnail (or the kind's glyph), the name, and its state: `Uploading… 42%` with a 2px `accent` bar along the bottom edge, size and kind when done, or the refusal in `error` on an `error-wash`.
  A file-reference chip is a smaller chip with `@`.
  Each chip has a remove button.
  Queued prompts repeat these as 20px caption chips.
- **Attach:** a subtle `Paperclip` icon button opens the control row at the left.
  Its tooltip gives the model's media gate and the limits (images 3 MiB, any other file 10 MiB, 5 per message).
  It never disables for the model, since text is always allowed: the gate narrows the file picker and the tooltip names it.
  Once a message holds the most uploads it can carry, the button stays visible, dimmed, `aria-disabled`, and says why.
  Read-only Threads show no composer controls, so no Attach button.
  Paste and drag-and-drop also work; while files are dragged over the composer, a `raised` overlay with an inset dashed `accent` outline shows "Drop to attach" and the same note (`fade-in`).
- **Transcript attachments:** a user turn's images render as thumbnails up to 160px high; hover lifts the shadow and scales the image to 1.02.
  Clicking one opens the lightbox: a `raised` surface (`lg` corners, `modal` shadow, 12px padding) on the see-through `scrim` holding the image (max 94vw by 1400px, 78dvh, `sunken` fill for transparent images), its name and details above with the close button, **Open original** below; a press outside the surface closes it, and it scales from 0.98 and fades (`slow`).
  Other files are 32px chips with glyph, name, and size that open the stored copy; without a stored copy the chip is inert.
  A file that is not an image, a PDF or text (owner pick C, 2026-12-10) shows its type mark by name, the Files panel's `FileIcon`, in place of the glyph, in the composer chip (labelled "File") and here.
  A PDF the provider did not pass to the model as a document (`not_native`, from the provider's own record of the message) adds one `caption` `warning` line with `TriangleAlert` under the chips: the agent got the file to read with the tools on this machine instead, which can miss scanned pages, images and layout, or fail without a PDF text tool.
  Images, text files and a PDF the model received get no line.
- Phone: the control row stays one row (More menu, glyph faces); controls have 44px coarse-pointer targets and the textarea is 16px.

## Since you left and the evidence review
**Since you left** is one line under the Thread header, outside the scroller, on an `info-wash` `md` strip: the `History` glyph in `info`, "**Since you left** (42 min): …" in `ui` `ink`, then **Jump to where you stopped** (`subtle`, `info`) and a dismiss ×.
It wraps to two lines on a phone.
It is built from the Thread's own record only (`components/Finish.tsx` via `api.evidence()`).
**The evidence review** lives inside the Changes side panel after a completed turn.
The **Changes** button in the Thread header (`FileDiff` + "Changes" + file count) opens that panel directly, showing a steady amber `warning` dot only when review is needed (no grey dot at rest; never pulsing).
A collapsible, scrollable evidence section above the file list is titled "Finished — check the evidence": a `warning-wash` chip counts unverified claims, followed by checks with commands, results and **Show output** (the main agent's and its subagents' alike: a subagent's result line ends "by subagent ‹name›", or "by a subagent" when the Thread no longer holds its record, and Show output opens that subagent's call; identical checks, the same kinds with the same outcome, share one row with a count, "Ran the tests ×4", that expands to each run in turn order with its own command, result and **Show output**; failing rows come first), claims with what backs them, and files changed in the turn.
A piped pytest run whose recorded output ends in pytest's own summary line ("4 passed in 0.01s") passes or fails on that line, since that line counts the whole run; other runners' piped output stays unclear, since their counts span lines a pipe can drop.
Evidence takes at most 35% of the panel height.
Commit messages, file selection and commit actions remain in Changes.
No model writes any of it.

### Changes panel
The Changes panel lists only the Thread's own files.
From 960px, **Expand changes** puts the list and diff side by side. **Back to thread** or Escape restores the panel, retaining the selected file, draft, viewed marks and scroll position. A second Escape closes the panel.
Its summary ("3 files by this thread · +17 −1 · 1 committed · 0 of 3 viewed") wraps between its parts rather than truncating.
When some files are wholly committed, they sit below the rest under their commits, and an All | Not committed | Committed switch narrows the list to one group.
It opens on the list: files by folder under a `code-sm` `muted` folder line, the root's files first, one 32px row each with git's status letter in its tone (`success` added or untracked, `accent` modified, `error` deleted, `muted` otherwise), the name in `ink` 500 (`muted` once viewed), a risk reason in `error`, `meta` `muted` notes that shorten before the name does (the path a rename came from, Changed since viewed, Committed, Session tracking), an `accent` comment count, the line counts and the Viewed box.
A row opens its file in the list's place: the header becomes a back arrow (All changed files), "2 of 9" and Previous file and Next file; under it the whole path in `code-sm` (`muted` folder, `ink` name, wrapping), one line of status, counts and notes with Viewed, Open file and "…" at its end, wrapping on a narrow column, then the diff on a `raised` surface.
Going back restores the list's scroll and puts focus on that file's row; a file that leaves the list while open closes to the list.
The finish evidence, the notes and the committed switch belong to the list and are not drawn over an open file; the comment batch stays under both.
The folder's other changed files are one `caption` `muted` line under the list that opens to name them.
On a touch screen the icon buttons' hit areas grow to 44px.
The diff's code always wraps, breaking anywhere, so no line scrolls sideways (see [[design/controls-and-status#Scrolling]]).
A turn's **View changes** opens Changes on the first file that turn edited.
