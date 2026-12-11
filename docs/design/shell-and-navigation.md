---
id: design/shell-and-navigation
kind: design
summary: Component specs for Sidebar, Home/loading states, Settings view, Thread header, and docked Terminal.
status: current
topics: [design, sidebar, home, settings, thread-header, terminal, navigation]
covers:
  - web/packages/ui/src/components/Sidebar.tsx
  - web/packages/ui/src/components/Home.tsx
  - web/packages/ui/src/components/Settings.tsx
  - web/packages/ui/src/components/SettingsNav.tsx
  - web/packages/ui/src/components/Task.tsx
  - web/packages/ui/src/components/Panes.tsx
  - web/packages/ui/src/components/CommandRunner.tsx
  - web/packages/ui/src/components/ProjectPicker.tsx
  - web/packages/ui/src/components/Projects.tsx
  - web/packages/ui/src/components/ArchivedTasks.tsx
  - web/packages/ui/src/components/CopilotAccount.tsx
  - web/packages/ui/src/components/ConfigCards.tsx
  - web/packages/ui/src/components/ConfigurationSettings.tsx
  - web/packages/ui/src/components/McpServers.tsx
  - web/packages/ui/src/components/OutputStyles.tsx
  - web/packages/ui/src/components/Routines.tsx
  - web/packages/ui/src/components/Login.tsx
---

# Shell and navigation components

## Sidebar
Sits on `rail`, 384px, no border to the main pane: the `rail` → `canvas` step is the seam, with a full-height 1px `hairline` rule at the column's right edge (`rail-edge`).

**Header (one 44px bar; two rows below 481px).**
The row keeps its 44px box and its controls sit flat on `rail`, with no bar card, in the same 36px box as the Thread header's card (see Thread header): 4px from the row's top and bottom and 8px from its sides (6px on a phone), so the two top rows line up.
In it, the compact 16px UAM mark with the `title` wordmark "UAM" beside it (one button) sits in the top-left corner, followed, at the bar's right, by Search, the Project filter, **Routines** and **Add project** as icon buttons (`muted` glyphs, each named in its tip and its accessible name), and **New thread**, the one tonal icon button (`fill`, 28px, a pen; "New thread" and Alt+N in its tip).
Search opens a centred search dialog (the command-palette surface, 12dvh from the top): a box that takes focus, then the results under it; Down moves into them, Enter opens the first, choosing one opens its Thread and closes the dialog, and the box starts empty each time. The sidebar's list never filters.
The mark stays in the same position when the sidebar opens or closes.
The UAM mark collapses the sidebar to its rail without changing the selected Thread or URL, retaining Ctrl/Cmd+B and focus restoration (focus on the sidebar moves to the rail's mark, and back).

**Collapsed rail (48px, wide layout only).**
Full height on `rail` with the same `rail-edge` seam, the sidebar's own controls stacked in one centred column with tips opening to the right: at the top, in a 44px row level with the pane headers, the UAM mark without the wordmark, which the 48px rail has no room for (Show sidebar, with the Needs you count pill on its corner); below it, in the header's order, the Project filter (its badge or glyph alone and the same list, opening to the right of the rail), Routines, Add project (the same dialog) and New thread (the pen, Alt+N, the same palette); at the foot Settings, the allowance (the share left over a short meter; see Account allowance in Usage) and the connection mark.
Buttons are the header's 28px icon buttons, 6px apart, with 44px hit areas and 16px gaps on a coarse pointer.
Search and the Thread list wait for the expanded sidebar.
A phone keeps the drawer and never shows the rail.
The rail's connection mark is silent while connected (its status is for screen readers); once the stream is lost it is a 16px glyph, `RefreshCw` in `warning` while reconnecting or `CloudOff` in `error` offline, with the full sentence in its tip.
Search matches all entered words across Thread name/title and real Project name/directory/branch within the selected Project filter.
Results include active, settled and archived Threads; clearing Search restores the active list and shelves.
No backend search or PR lookups.

**Project filter.**
The header's filter icon is the filtered Project's badge, or a `Layers` glyph for all Projects; its tip says "All projects", or "Project filter" with the chosen Project's name.
It opens a 352px Base UI popover below it, the level 2 surface: a "Search projects…" box that takes focus (name and directory, every word), an **All projects** row, then one 30px row per Project: the option (its badge and name, named by the Project alone) and, beside it at the right, the Routines, web link and gear ("Edit <project>") buttons, separate controls the Tab key reaches; Routines and the gear act once the popover has closed, so focus lands back on the button.
The web link ("Open <project> on the web", tip "Open on the web") is the host's mark (GitHub's, GitLab's, else an external-link glyph); it opens the Project's `web_url` in a new tab, leaves the popover open, and is absent, not disabled, for a Project without one ([[guide/git-and-gitlab#Project web link]]).
The current choice carries an `accent` check.
The box keeps focus: arrows move the highlight (`aria-activedescendant` over `role="option"` rows), Enter chooses, Esc closes, a pointer over a row takes the highlight.
Choosing a row closes the popover.
A filter limits the flat Thread list and lifecycle shelves to that Project, and is remembered per browser (`uam.projectFilter`); a remembered Project that no longer exists counts as no filter.
The button is present whenever there is a Project.

**Project badge (8px dot in 16px slot).**
An 8px solid dot (`size-2 rounded-full`) in the Project's palette tone (`bg-badge-<tone>`), `aria-hidden` beside the Project name (see [[design/foundations#Badges]]).
It leads each Thread row, the filter button and its rows, the New thread palette's rows, the Thread header before the title, the Edit project dialog's title, and the Remove dialog's name row.

**Thread list.**
All unsettled Threads across the visible Projects share one flat list without group headings or group counts.
Each row keeps its actual state beside its Project name.
Rows keep creation order, newest first, whatever their state: a row never moves because its Thread started, finished, asked for something or was opened; the row's state words and the Needs you count carry the urgency.
Alt+J / Alt+K open only the next / previous Thread needing attention, in list order, wrapping, except in the terminal and in a text field where the key types.
"Opened since" is the per-browser read tracking (`uam.viewed`, from the first visit `uam.viewedSince`).
There are no Project headings: Project membership is the badge on each row, and the filter shows one Project.
A Project is managed in one place, **Edit project** (the gear on its filter row): its name and its **Branch link** (a text field with the hint "An https address with {branch} where the branch name goes." under it and a secondary **Detect from git remote** beside it, which fills the field for review; Save saves it and a refused link shows the server's reason in the dialog's error note), with **Previous sessions** (import) and **Remove project** as secondary actions that open over it and land back on their button when closed.
Thread menus carry Thread actions only.
Adding a Project selects its filter.
The tab title, the app badge and the sidebar toggle (a filled `attention` count pill on its corner when the list is hidden or a drawer) carry the Needs you count.

**Thread row (46px on a 48px pitch).**
Every row in every group is flat on `rail`: no card, no shadow and no ring in either theme, a 46px tile with `md` radius, 2px apart, so a hovered row beside the open one stays a separate tile.
Hover tints the tile `tint-hover` (`fast`, no lift), its Settle button included; the open Thread's tile is `tint-selected`, with its name in semibold; every row's name is `ink`, and an unread or Needs you row sets it in medium.
Two lines (the same two lines, the Project line steps back and the title carries the row): first the 16px Project badge, the Project name in normal-weight `muted`, the Thread's branch where it is not its Project folder's, the files it changed, and the state label.
On a row "Starting" and "Working" set their word in `body` beside the `accent` ring, and "Finished" is its `muted` word beside the `success` glyph: plain words, so the one fill on a row is a waiting state's tag.
**State labels** (the urgency ladder; `StateLabel` in common.tsx, the same on a row and in the Thread header): a 14px glyph and the word in `caption`, coloured by how much the state asks of the owner.
"Needs answer" and "Needs permission" are the one filled tag: `attention` on `attention-wash`, 20px, `sm` radius, medium, the colour of the request's own glyph and of the Needs you count.
The Thread header leaves the label out while a request shows where it is answered (its card, or the composer for one question; `askShown`): the Thread list's row says the state, the request says what is asked, and the header keeps only its name, "State: Needs permission".
"Starting", "Working", "Error" and "Interrupted" colour the glyph and the word (`accent`, `error`, `warning`).
"Finished" colours only its glyph (`success`) and sets the word in `muted`; an unread one takes an eye in `badge-teal` and the word in medium `ink`.
A Finished Thread with a settle suggestion ([[guide/threads#Settle suggestion]]) reads "Can settle" in the same label, with a double tick (`CheckCheck`) in `muted`, no colour: the tick alone marks it. The unread eye wins over the tick. On hover or keyboard focus its Settle keeps the suggestion: `CheckCheck` in `ink`, medium, with no fill, in the same slot and minimum width; every other row's Settle stays the muted check-circle. It is no new state and adds no element: the reason goes in the row's tip and in the header label's hover words.
"Idle", "Stopped", "Settled" and "Archived" have no colour: a `faint` glyph and a `muted` word.
A new state takes one of these four rungs; nothing else on a row or a header is filled.
These are the only Thread states (more create confusion): a phase of the work (compacting, wrapping up at a budget), what a finished turn found (tests fail, commands failed, a claim contradicted), why a turn failed (rate limit reached, sign-in needed) and why a Thread is idle (closed, a branch not started) are the row tip's and the header chip's hover words, never another state.
The second line holds the Thread title at 13px in `ink`, the full width up to the relative time of its last change.
The branch is on the first line, after the Project name and a `faint` middle dot, in normal-weight `meta` `muted`, only when the Thread is off its Project folder's current branch (`Project.branch`): a Thread in its own worktree, mostly (a branch on a row means "not where the folder is", so rows in one folder no longer repeat it).
A folder on no named branch (a detached head) compares the default branch of the Project's origin instead (`default_branch`, never guessed from a name); when git can tell neither, the branch is drawn.
The name and the branch share what the state label leaves: the branch truncates first, the name only past 60% of that room.
Long titles and branches truncate.
The row's tip (the styled tooltip, to the right, like a shelf row's; no native title) keeps the full question, permission request, outcome, quiet duration, branch (always, the default one too), and reported `+N −M` line counts.
A Needs you row carries no answer controls: questions and permissions are answered in the Thread.
Selected rows set the name in semibold (600).
Keyboard focus retains its visible outline.
Thread-row actions live in the context menu, opened by right-click, Shift+F10/Menu key or supported touch long-press.
The one visible action is **Settle** on an active row that can settle: the status becomes a check-circle and **Settle** on row hover or keyboard focus.
The action is a sibling of the row button, so settling never opens the Thread.
On touch a tap anywhere on the row, the status included, opens the Thread; touch Settle is in the long-press menu and the Thread header menu.
The original status stays in the row tooltip and accessible name.
All lifecycle/context menu actions, F2/double-click rename, keyboard navigation and the pinned selected Thread remain available.
Search results are one flat list of the same rows and label settled/archived state, under a count ("1 matching thread", "3 matching threads"); no name match says "No thread names match" and what Search looks at. Past 50 name matches the count adds "the latest 50 shown".
From 3 characters, an **In conversations** group follows: the Threads whose prompts or replies hold every word (the last one also as a prefix), best first, one entry each, its name in `ui` `ink` and the matching passage in `caption` `muted` with the words in medium `ink`; choosing one opens the Thread.
It searches the conversations Copilot keeps, read-only (`GET /api/search`), once typing pauses for 250ms, cancelling the previous read; uam keeps no index of its own.
When that index is missing or unreadable, the group says so in words.
The Search box shows the 2px `focus` ring while focused.

**Shelf.**
The **Settled** shelf header (28px): the word and count in `caption` `muted`, a fading rule, a chevron.
The **Pinned** section header at the top of the Thread list has the same shape without the chevron, and is not a control (the list's label names it to screen readers); full rows follow, then a fading rule above the rest of the list. Pinned rows carry no mark of their own.
Settled sits at the foot of the sidebar, under the Thread list's own scroller, so the active list keeps its place however long it is; open, its rows scroll on their own within 40% of the screen height (`40dvh`), and it shows its newest ten (newest settled first) with **Show all N** / **Show fewer**.
A shelf row is one 32px line holding the Project badge and the Thread title, its title `muted` at rest and in the row's normal ink when hovered, focused or selected (colour, never opacity, so it keeps AA).
Its tip (to the right) carries the full title, the badge with the Project name, the directory in `on-primary/70`, and the created and settled times (local date and time; a time the Thread lacks is left out); a Thread the service settled says so ("Settled automatically after 7 quiet days", "Settled after you reviewed it").
Collapsed by default; an open shelf persists (`uam.shelves`).
A collapsed shelf still shows the open Thread pinned beneath its header.
Shelf state is scoped to All projects or the selected Project.
Archived Threads have no shelf: they are listed in Settings → Archived, Search still finds them, and they open like any other, read-only.

**Keyboard.**
The list is one tab stop (roving: the row last focused, else the open Thread's, else the first).
Arrow Up/Down move between the rows on screen, the shelf header and its Show all included (a closed shelf's rows are skipped), Home/End jump, Enter opens, F2 renames (Enter or Esc ends it on the row), Right moves to a row's Settle and Left back, a row settled or archived while it holds keyboard focus hands it to the row now in its place, Shift+F10 or the context-menu key opens the row menu.
Focus rings sit inside rows (`-outline-offset-2`).
A visually hidden **Skip to main content** button, the page's first tab stop, moves focus past the sidebar to the conversation (else the main pane).

**Footer.**
One row under a fading rule:
- **Settings**: an `icon` button in `muted` with its name in its tip, `aria-pressed` while its view is open.
- **Usage and AI (the Usage button):** one flat 28px `sm` button, like the gear beside it: no surface or shadow at rest, `tint-hover` on hover and `tint-selected` while Usage is open; a touch's hit area is 44px tall.
  One row in `caption`: a 28px meter of what is left (4px, `hairline` track, the fill in the pace tone, drawn with `scaleX`) and the share left ("93% left", "Unlimited", or "Usage" when nothing is reported) in medium `ink`; a pace that needs saying follows in its tone ("ahead", "used up", "stale", "resetting"), so colour never stands alone.
  A 1px `hairline-strong` separator, then the AI part: a `BrainCircuit` glyph and the model calls in flight (Threads, subagents and Background AI) in `accent`, or a `faint` `BrainCircuit` and "idle" in `muted`; while any Thread runs a tool locally, a `Laptop` glyph (this machine) and that count in `success`.
  Nothing spins.
  Its name is "Usage and AI"; the tip and the accessible description say all of it in words: unit, share left, pace and reset, then whether a model works, for what, and what runs locally.
  A service that does not report `model_calls` shows the allowance alone, named "Usage".
  It opens Usage, an anchored reader.
- **The service version** at the right, in `meta` `faint`.
  A `git describe` build (`v0.7.1-161-g228dbee0`) reads `v0.7.1+161`, with the whole string, the commit count and the build hash in its tip; a release version reads as it is.

While connected nothing shows the connection (a screen-reader status says "Connected").
When it is lost a banner row appears above the footer: `warning-wash` (reconnecting) or `error-wash` (offline) with a still dot and the full sentence.

## Home and loading states
With no Thread open, Home is the Needs you list, filling the main pane (20px gutters, 40px from 960px; no centred column, no hero): a header with "Needs you" (`display-md`) and its count in `muted`, a `caption` `muted` line ("Across all projects") beside it (under it below 960px), and a primary `lg` **New thread** button on the right using the existing Project picker or opening the draft directly for one Project.
Rows are grouped by what you owe, latest update first within a group: **Answers** ("The agent asked you something"; plan reviews included), **Permissions** ("Allow or deny one action") and **Other** ("Stopped, or holding a message": an unread error or interruption, or a held Thread message). A group without rows is not shown.
A group heading is `caption` semibold in `attention` with its count and note in `muted`; the heading carries the tone, so rows do not: a row leads with the Project badge dot, the title (`ui` medium) with the Project name (`meta` `muted`) beside it, the request alone on one `caption` `muted` line under it (plain text, inline Markdown stripped, its full text as the tip) and the relative time on the right. Below 960px the Project name moves to the start of the second line, which wraps to two. Selecting a row opens that Thread.
**Budgets** follows with the same rows, its second line the budget's state.
When nothing needs you the header line says "Nothing needs you."; with no Threads it says "Start your first thread in this project." (or "Choose a project and start your first thread."). New thread stays in the header.
With no Projects, show "Start with a project", explain that the folder is on the machine running UAM, and offer **Add project** using the existing dialog.
Once a snapshot confirms zero Threads, the desktop sidebar starts collapsed to its rail; its toggle can still open it.
Automatic collapse does not replace the saved preference used when Threads exist.
When the sidebar is a drawer, a 44px header above Home carries its toggle, the brand and the connection dot; the desktop rail retains the existing controls.
**Loading is never blank, and never the empty state.**
The app knows, per data set, whether it has loaded at least once, and until then draws a **skeleton** (`Skeleton` in `common.tsx`): a few `sunken` bars in the shape of what is coming, with a delayed quiet ring and label (`Loading`, after 300ms).
Bars stay still.
The label is a `role="status"`, the bars are `aria-hidden`, and the region around them is `aria-busy`.
Decorative companion skeletons carry no duplicate label or animation.
Only once a load has confirmed there is nothing does the empty state appear ("No projects yet…" with Add project in the sidebar, "Start with a project" in Home, "New thread in …" over an empty conversation, "No changes.", "No previous sessions…", "No project matches").
A failed load is an error line with **Retry**, not the empty state.

The flags: `state.loaded` (the first snapshot; before it the Projects and Threads are unknown, the sidebar list is a deck of card-shaped bars and the main pane is the loading pane), `meta` with `metaError` (the catalogs: the composer's pickers hold a skeleton bar and Settings shows the New threads, Utility model and Models cards as skeletons until `GET /api/meta` answers; a failure puts an error line with Retry in the Models card and `checkVersion` keeps the last catalogs once there are some), a Thread's `history === 'loading'` with no items (a transcript skeleton in place of the "New thread" intro), the Changes list and a file's diff (`null` until the reply), a subagent's transcript (`loading` in `state.agents`, Retry on failure), Previous sessions (`null` until the reply; Refresh retries), and the New thread palette while `loaded` is false.
The folder picker keeps its own loading and status lines inside the well.
While a Thread's detail loads and nothing was on screen before, the loading pane keeps the header's height over a transcript-shaped skeleton (a bubble at the right, then lines); when another Thread was open it stays, inert, until the new one has rendered (no skeleton between the two) or the wait passes 600ms.
While the stream opens (the first load, another Thread, a reload of the open one) and the wait passes 600ms, a **loading veil** covers the pane below its header: `canvas` at 70% over whatever is there (a cached Thread, Home), taking the pointer, with the plain spinner and "Loading…" (`caption` `muted`, `role="status"`) on a `canvas` pill at its centre.
It fades in and out (`base`, opacity only), leaves the header usable, and never covers Settings, a new Thread or the skeleton, whose own delayed ring and label are the one loading indicator there; a retry after a lost connection keeps the connection banner instead.
Every other wait (a button's own request, the inline picker) is the `Loading` line (nothing for 300ms, then a spinner and a word) and whatever was loaded before stays in place.
The in-browser mock takes `?mock&slow=<ms>` to hold the first snapshot and every reply that long, so each of these states can be looked at.
A deleted Thread explains itself and offers **Back to projects**.

**New thread** is a command palette: a `sheet-wide` modal near the top of the screen (a bottom sheet below `sm`) without a title row, a close **×** and a "Search projects…" box that takes focus, a "Projects" group listing every Project as a 44px row with its badge, name and directory (`meta`, `muted`), a keycap hint **Alt+1…9** at the right of the first nine (each Project's place in the full list, kept while searching; none on a coarse pointer), and a footer of keycaps: ↑ ↓ Navigate · Enter Select · Esc Close (hidden on a coarse pointer).
The filtered Project starts highlighted, else the most recently active one; the search box matches name and directory, and "No project matches" is the empty state, with a secondary **Add project** that opens the Add project dialog once the palette has closed.
Enter, a click or Alt+digit choose (Alt+digit while the search shows that Project); the palette closes, then the draft opens with its composer focused (the closing dialog leaves focus alone).
With exactly one Project the pen opens the draft at once.
Alt+N opens the palette from anywhere but a menu or dialog (Ctrl+N and Ctrl+digits belong to the browser).
Choosing a Project opens a draft, not a Thread: the pane shows a 44px header with the Project badge and `title` "New thread", the same centred "New thread in …" lines as an empty Thread, and the composer on the New threads defaults from Settings, focused on a fine pointer.
Nothing is created, listed in the sidebar or put in the URL until the first Send, which creates the Thread with the chosen settings, sends the message with its `@` files and attachments, and opens the Thread.
Leaving the draft (another Thread, Settings, a reload) discards it; its text is kept per Project in this browser (`uam.draft.new.<project>`), attachments are not.
The `/` and `$` lists say commands and skills are available after the first message; the execution picker appears once the Thread exists.

## Settings view
Not a dialog: a view over the Thread, which stays mounted beneath it, `#settings` in the URL, opened from the sidebar footer's gear and closed by its **×**, Esc (not while typing in a field or with a popup open), by opening a Thread, or by the gear again.
Like Routines, it is an opaque `canvas` layer over the main pane: the pane beneath is inert, hidden from assistive technology and skipped (`content-visibility: hidden`, never `display: none`), so closing reveals the Thread as it was (scroll position, open rows, side panels) without rendering it again; an anchored reader the Thread had open (the subagent sheet, a todo list), which floats outside the pane, closes as the view opens (Back or an edited fragment can open the view under it); its own keys (a side panel's Esc) stand back meanwhile, the terminal dock hides, and a visit is not leaving the Thread (no Since you left on the way back).
Opening and closing render in a transition, like a Thread switch: what is on screen stays until the next view is ready, the first open's code load included.
Closing by × or Esc gives focus back, once the Thread is uncovered, to the button that opened it, or to the Thread's conversation when that button cannot take it.
Like Routines, opening and closing it adds a browser history entry, so Back and Forward retrace the views (and edited fragments open them); a fragment the app corrects (unknown, or a view that is off) replaces the entry.
Its header is the Thread header's flat bar (the 44px row and its 36px box, `title` "Settings", the drawer toggle first on a narrow screen, a spinner while a change saves), on the `canvas` with the pane header's scroll fade; Routines and the loading panes use the same bar, so the title keeps its size and place from one view to the next.
Below the header a 256px **rail** (`SettingsNav.tsx`) holds **Find a setting** (an `md` search field with a leading magnifier; Escape clears it before it closes Settings) and the pages in groups, each under an `eyebrow` `muted` label: **Threads** (New threads, Conversation, Projects & worktrees, Archived), **Models & AI** (Models, Background AI, Custom providers), **Accounts** (GitHub Copilot, GitLab), **Agent toolkit** (Agents, Skills, Hooks, Instructions, MCP servers), **Replies** (Output styles), **Server** (UAM and access, Session stats) and **This browser** (Appearance & alerts).
A page row is a 32px `ui` button (44px on a coarse pointer), `tint-selected` with `ink` 500 for the page on screen (`aria-current`), `tint-hover` on hover.
A page that needs the user carries a `Dot` and says why in its description: `warning` for Background AI paused for today, a Copilot CLI update, a UAM restart and, once, Appearance & alerts while the OS asks for reduced motion and Motion is Always on (gone, for good, once that page has been on screen; `uam.motion.noticed` in this browser, and the gear carries it too), `error` for a custom provider's missing key and Copilot signed out.
A page without a supporting provider (GitHub Copilot or MCP servers) is left out.
Find a setting matches every word against a page's group, name, description, keywords and current values: the rail keeps the matching pages, and the page area shows each one's cards under a `caption` breadcrumb (group › page) that opens the page.
The page area fills the rest of the pane with 16–24px gutters: one `caption` `muted` line saying what the page holds (on a phone only; the rail names it on a wide screen) and where it is saved unless that is the server (in this browser only; Copilot's own files, global or for one project), then the page's **sections**, each a floating card (`raised`, `lg`, 20px padding, the `raised` shadow) with a `title` heading, 16px gaps within and between cards, and no lines between rows: rows are separated by their 8px vertical padding alone.
A custom provider and the Add provider form sit in a `tint-well` block inside the Custom providers card; the models checklist is a `raised` well.
Models use compact rows in one column on narrow screens, two at 1280px and three at 1800px; provider headings span the grid.
Names, IDs, costs, visibility state and 44px touch targets remain available.
The header stays fixed while the body scrolls; the page area keeps a stable scrollbar gutter, so cards end at the same edge on every page.
A page's cards stay mounted, hidden, once shown (from the start for most), so an unfinished form survives a visit elsewhere; Archived, GitLab and Projects & worktrees mount only while on screen, as does the Token costs card on Models.
Related settings share a page rather than a page each: Conversation holds the Composer card, Models ends with Token costs, and Projects & worktrees opens with one Folders card (Default project location, then Folder for new worktrees), and Instructions ends with Commits & pull requests, UAM's own rules for every project, whose help says the scope picker does not apply to it.
Below 768px the rail is the whole view: a list whose rows add the page's current values in `caption` `muted` and a chevron.
A row opens its page, the header swaps the title for a back button (**All settings**) and the page name, and going back returns focus to the row.
A **row** is the label (`ui` 500 `ink`) with its help on the left, in a label column capped at 28rem, and the control right after it, label and control centred on one 32px line (stacked on a phone, and the control wraps under its label when the card cannot give the label 12rem beside it); every card's controls use this one column.
A card that is a single switch or select (a lone Utility model) puts it in its header row, the title labelling it.
A card's **Add** button (Add provider, Add server, Add agent, skill or hook file) sits at the right of its header.
An inline Add or Edit form focuses its first field when it opens, Escape cancels it (a menu or tooltip open inside it closes first), and closing it returns focus to the button that opened it, or to the card's Add button.
Disclosures (Create with AI, Install with npx skills, Advanced settings, error details) use the same rotating chevron as Background AI's log.
**GitHub Copilot** comes first (one card per provider whose sign-in can be managed, `CopilotAccount.tsx`): a status line with a `success` dot and "Signed in as <login>" or a `warning` dot and "Signed out", a `caption` `muted` line saying how (a sign-in stored on the server, or the token in a named environment variable shown in a `sunken` code chip) or Copilot's reason; a GitHub CLI sign-in instead ends the status line with "· via gh" and a help tip naming `gh auth logout`, and at the right secondary **Check again**, **Use another token**, and a `danger` **Sign out** only for a stored sign-in.
Signed out, with no environment token and the provider's `device_sign_in`, a primary **Sign in with GitHub** comes first; once started it shows the code in mono (`display-md`, selectable, a group named "Device code") with a secondary **Copy code** (focused when the code appears), a `muted` Note to enter the code on GitHub, a primary **Open GitHub** link button, a secondary **Cancel** and a `WorkingMark` status line, and polls every 2s; a failure is an `error` Note with **Try again**.
The token form follows it as "Or sign in with a token" and hides while a code waits.
The token form (signed out, or after Use another token) is a labelled password field with a `github_pat_…` placeholder and a **Sign in** (secondary below Sign in with GitHub, primary otherwise) in one row (stacked on a phone), help naming the token type and permission with an `accent` underlined link to GitHub's token page, and a `warning` Note that it changes the account for every Thread on the server.
Replacing a sign-in and Sign out are confirmed in an alert dialog.
A linked account other than the one signed in (or while signed out) adds a `muted` "Linked account: <login>" line with a `danger` **Unlink** (`sm`, confirmed in an alert dialog); when it is the one signed in, only **Unlink** shows, with the other buttons; a signed-in account other than the linked one a `warning` Note naming both, and the signed-out start a `muted` Note naming the GitHub account to use.
An environment token shows a `warning` Note naming the variable instead of the form.
Without `device_sign_in`, a last `muted` Note says device-code sign-in is not supported and names `copilot login`.
The **Composer** section has a row "Enter while a thread is running", a **segmented control** (`Send now` | `After this turn`, Send now the default) whose help names the other action's shortcut and menu, and the Suggest replies switch.
Under it on the same page, the **High risk** section holds the **Autopilot** switch row (off by default), with its help always visible in `caption` `muted` rather than behind a tip: what Autopilot does, that it is neither offered nor accepted in a Thread while off, and that a routine keeps its own choice.
The routine form has the same choice per routine: a `caption` `muted` "Autopilot" label with a `switch` at the row's end under the Mode control, off for a new routine, and under it a `caption` line saying how long a run then works, in `warning` and starting "High risk." while on.
**New threads** holds what every new Thread starts with (the same Model, Effort, Context size and Mode fields the composer's pickers set, `TaskDefaultsFields`, in a two-column grid capped at 576px, one column on a phone), saved as each field changes; Projects carry no defaults of their own.
Below them, in the same column, the field "Compact the conversation when its context reaches" with a select of 50% to 90% in steps of 5 ("80% (default)"); Effort menus read Low, Medium, High, Extra high, Max or None while the stored values stay the provider's; its help says that compacting earlier keeps answers faster and cheaper but drops older detail sooner, and that an open Thread picks a change up when it reopens.
**Utility model** (the model UAM uses for its own small AI jobs, such as titling new Threads; with one provider its select sits in the card header and the provider is the `caption` line under the title, with several each gets a row named by provider) offers, for each provider with title support, "Cheapest (currently <model>)" as the default, the provider's own title (no AI), then each visible model with its reported prices; it is absent when no provider has title support.
**Background AI** shows today's Utility calls against the daily limit (`title` count over a thin meter, `warning` once paused, with a `warning` Note saying it is paused until tomorrow), the limit as a row (Daily limit, a number field and Save beside it), a **No daily limit** switch row (on: the headline reads "N calls today · no daily limit" with no meter, and the limit field is disabled but kept), and the log behind a subtle disclosure button with a chevron ("Show log" / "Hide log"), collapsed on every visit and read only while open, opening with the shared `Collapse`: per server-local day a `ui` 500 heading with the day's totals in `caption` `muted`, then indented rows (time, purpose, the Thread as a subtle button or the Project, a `warning`/`error` chip for skipped or failed calls, a `caption` line of model, characters, tokens, duration and credits), 25 at a time with **Show older calls**.
**Models** lists names, IDs, reported costs (without their unit, which the provider heading names once) and visible/hidden switches, sorted by display name within each provider (numbers compared as numbers); a provider heading is `ui` 500 with "Custom provider" in `meta` `muted` beside a custom one; a hidden ID the catalog no longer lists shows its ID once, with "Not offered now"; the switch alone says whether a model is shown; a model not offered now has its switch disabled, described by that line, until the catalog offers it again.
Token costs starts on a model the Models list offers.
Hidden current selections keep their label with "hidden in Settings" but do not appear as choices.
Unknown hidden IDs stay removable: their switch is disabled and a `danger` `sm` **Remove** beside it clears the hidden entry.
**Access** (UAM and access) holds the **Terminal** switch (off by default; see Terminal), whose help says what turning it on allows: shell commands for anyone signed in, as the uam user, without the agent's permission prompts, and, when the server requires sign-in, a **This browser** row with **Log out**.
**UAM** (UAM and access, present when the instance reports its binary, `UamService.tsx`) is one group named Version: `ui` 500 "Version" with the running version in `muted` tabular figures, then, when another version is installed, a `muted` Note "UAM <installed> is installed (running <running>)." with a primary **Restart** at the right; once requested and waiting, "Restarts when no thread is working or waiting." replaces the button; while it restarts the button shows its spinner over "Restarting onto UAM <installed>…"; an unreadable binary says "Could not read the installed UAM: <reason>".
While a restart is available or waiting, the Settings gear and the UAM and access page carry a `warning` Dot, said in words ("UAM <installed> installed; restart to run it").
**Configuration cards** (Agents, Skills, Hooks, Instructions and MCP servers, `ConfigCards.tsx`): every item is a card in a grid that fills the Settings card (`repeat(auto-fill, minmax(16rem, 1fr))`, one column on a phone), 8px apart; the cards are grouped by source, each group under an `eyebrow` `muted` heading with its count ("Global · 3", "Plugin · 1", "Built in · 1"), groups 16px apart in the order the service lists the sources.
A card is `tint-well`, `md` corners, 10px/12px padding, no edge, and lifts on hover (`lift`); its whole surface is one button (Enter or Space opens, its focus ring drawn on the card) with the name (`ui` 500 `ink`), one or two `caption` `muted` lines of detail (clamped; the full text is in the reader) and outlined state chips (`Read only`, `Disabled`, `Off`, `Off in Copilot`, an `error` `Error`, a type).
A switch on a card (MCP servers) sits above the button's area.
Pressing a card opens its **reader**: the anchored-reader popover (560px, `lg`, the modal shadow, below the card, over the dimmed page with the card lifted above the dim as a still copy without its switch), or a bottom sheet on a phone.
Its head is the name in `title` with a `caption` `muted` facts line (source, type, Disabled, Read only, Off); the body holds state notes first (Disabled, the read-only reason, why actions are unavailable: Terminal off or a form already open; a refused action's `error`), then eyebrow sections; the foot is `Esc close` in keycaps with the item's actions at the end (on a phone the actions sit under the body): secondary **Edit** (or **Add <file>** for an instructions file not written yet), **Disable**/**Enable** and a `danger` **Remove**.
Disable, Enable, Remove and a skill's Turn off/on globally ask in the anchored confirmation over the reader; Cancel or Esc closes only the confirmation, and success closes the reader.
Edit closes the reader and opens the section's inline form, which takes focus and gives it back to the card when it closes; Esc or × closes the reader with focus on the card.
A read-only item's reader has no actions, only its reason.

**MCP servers** (present when a provider manages them) is one `muted` Note, **Add server** (secondary, `sm`) in the card header, then the server cards: the servers configured here under Global, then From a plugin, Built in or Managed.
A card holds the name, the command line or address in `code-sm` mono, its type as an outlined chip (`HTTP`, `SSE`, `Command`), `Off` when new Threads skip it, and the switch for new Threads at its top right.
Its reader lists the command line or address with the env or header names as `NAME=••••` under Command or Address, and Edit and Remove (`danger`, behind the confirmation) for the servers configured here; a read-only plugin or built-in server says so instead.
The built-in `github-mcp-server` card, when the instance offers its setting, has only UAM's own switch (off by default, `Off` while off), its detail line saying it is UAM's switch, what it costs and that it reaches open Threads (the switch's description).
Edit on a command server while Terminal is off is `aria-disabled` with the reason in its tooltip.
The add/edit form is a `tint-well` block like the custom provider form: Name and a segmented type control (`HTTP` | `SSE` | `Command`; Command only while Terminal is on, with a Note saying why otherwise), then Address with a Note that it is shown to everyone signed in, or Command, Working folder and a mono Arguments textarea (one per line); env variables or headers are rows of a mono name and a password-type value whose stored value reads `•••• set` and is never filled in.
The Thread's **MCP servers** dialog (a `Dialog`, sheet on a phone) lists the servers: name and source, a `Dot` with the state word (`success` Connected, `error` Failed, `warning` Needs sign-in, `muted` Starting, `faint` Off for this thread) and a text button with the tool count that opens a `tint-well` list of tool names in mono with two-line descriptions; on the right Sign in (secondary), Sign in again (ghost, connected remote servers), Restart (secondary, failed or stopped) and the switch for this Thread; a failure's text in `caption` `error` below.
Signing in opens a numbered `tint-well` panel under its row: a link that opens the provider's page in a new tab, the plain explanation that the page it ends on may not load from another computer, and a mono address field with **Finish sign-in** (primary).
The footer holds **Reconnect with current settings**.
**Agents**, **Skills**, **Hooks** and **Instructions** show one configuration card per file: the name (the file name for instructions), the description (an agent's or skill's frontmatter or Copilot's own), a hook file's events, or an instructions file's first line ("No saved file at this path." when it is not written yet), grouped by Copilot's source when discovery reports one (Project, Global · Copilot, Plugin, Remote, Built in), else by scope (Project or Global); Skills without a reported source group by folder (the scope's own folder, .agents, .claude, Built in).
The reader shows Copilot's name, source, description and global state (with a skill's Turn off/on globally), the path (wrapping after a slash) and the document under Document with the `Preview` | `Source` segmented control in its section head (hooks are always source).
Skills adds a filter with a count above the cards, names the source in a chip on a duplicated name, and puts Install with npx skills above them; an unreadable skill is a notice whose error reads in words with the raw text behind Details, not a card.
The duplicate-definition notices keep their own View, Disable and Remove rows, and their View opens the file viewer dialog, titled by the file once.
**Archived** lists the archived Threads of the instance on screen (every Project; the sidebar has no Archived shelf), newest archived first, in the card as one column of 36px rows (44px on a coarse pointer): the Project badge, the title in `ui` `body`, the Project name in `meta` `muted` (hidden on a phone) and the relative archived time in `meta` `muted` `tabular-nums` (the date and time in its title); a row is a button that opens the Thread (`tint-hover` on hover, no fill at rest), and a `muted` **⋯** icon button beside it opens the Thread menu's actions: **Unarchive** opens the same Thread as **Finished**, without sending a prompt; Delete stays behind its anchored confirmation.
Past eight rows a `md` filter input (as Skills') with the shown count leads the list; none at all is one `muted` Note.
**Appearance & alerts** (This browser), last, holds settings kept in `localStorage` rather than by the service: **Notify me when a thread needs me or finishes**, a switch that asks for the browser's permission only when turned on (a refusal leaves it off with an `error` Note naming the fix; its help says where notices arrive, and on an iPhone or iPad tab it is disabled and explains Add to Home Screen; see [[guide/running-the-service#Notifications]]), **Theme**, a segmented control (`Light` | `Dark` | `Match system`, Match system the default; see [[design/foundations#Theme]]), and **Motion**, a segmented control (`Always on` | `Match system`; Match system the default on a coarse pointer, Always on elsewhere; see [[design/motion-accessibility-csp#Motion]]).
Controls disable while saving; stale responses cannot overwrite a newer save.
A change shows at once and is saved through `PATCH /api/settings`; a refusal puts the old value back and an `error` Note says why.
(See [[design/controls-and-status#Buttons and inputs]] for `Segmented` and `Switch` specs.)

## Thread header
44px, its own row above the conversation like the sidebar's top row: no strip, rule or fade of its own; the conversation scrolls in its box below it, which starts 8px under the row, so scrolled content clips 12px under the bar, never against it; a subagent open in the pane keeps the same gap.
The row keeps that box and everything sits in one 36px box inside it, 4px from the row's top and bottom, flat on `canvas` like the sidebar's top row on `rail` (`BAR_ROW`/`BAR_BOX` in common.tsx; no card, no shadow, no edge).
**The state is a label beside the title**: the Thread list's state label (see [[#Sidebar]]), with the header's own detail as its hover words.
Working is a still `accent` dot and the word, never a ring: the one moving mark in the pane is the strip's live line.
A phone keeps the glyph alone after the title, and a Settled Thread's label is hidden there, since its composer row says so.
The box is a group named "State: <word>" (the Thread list's word) for assistive tech.
Left: the drawer toggle (on a narrow screen), then for a Thread another Thread started (`spawned_by`) the trail's first crumb, that Thread's badge and name (`ui`, regular `body`, a button that opens it; "Another thread", plain, once it is gone; a "…" menu holding it on a phone) and a `ChevronRight`; then the Project badge dot and the title (`title`, 14px semibold `ink`, one step over the crumbs and the buttons beside it, truncating; double-click, the hover pencil, or Rename in the menu edits it in place with the same rules as the row).
Then the state label (`Archived`/`Settled` when read-only), "Updating…" (`caption` `muted`) while a lifecycle request is in flight, the rename pencil, which keeps its 28px slot and only fades in (opacity) while the title is hovered or it is focused, so nothing beside it moves.
The last turn's outcome is not in the header; the row tip keeps it.
The title's tooltip carries the whole name.
Right: **Changes** (`FileDiff` + count, `aria-pressed` while open; label hidden below 481px; where the Project has no Git, one `warning` button `TriangleAlert` + "Not a Git repository" or "Git not installed" stands in its place and opens a popover with the reason), then the **branch link** (an `icon-md` ghost link `<a target="_blank" rel="noopener noreferrer">` with GitHub/GitLab/`ExternalLink` mark, present when the server sends the Thread's filled link; or `BranchGitLab` when the branch has a GitLab MR or pipeline — MR chips link directly to GitLab and a pipeline chip opens the pipeline popover), **Charts** and **Pages** (when pinned charts or published pages exist), **Terminal** (`SquareTerminal`, tooltip "Terminal in <Project>", `aria-pressed` while its panel is open; label hidden below 481px; present while Settings → Server → UAM and access → Terminal is on, with or without Git and on read-only Threads too; see [[#Terminal]]), and the **"…"** menu with the same items as the row plus, for an active Thread of a provider that manages MCP servers, **MCP servers…** (`Plug`), which opens the Thread's MCP servers dialog.
The Thread's subagents are counted on the status strip above the composer, not in the header (see [[design/controls-and-status#Status line]]).
The model, branch, and context details live in the composer.
At 420px the title truncates and action labels shorten.
Below 481px (`max-sm`, a phone; `PHONE` in `ui/dialog` is held to `--breakpoint-sm` by a test) the title keeps the row, the state shows as its glyph after the title, and secondary header actions fold into the "…" menu.
The switch is a media query in the component, not `display: none`, so a hidden item is never a stop in the menu's arrow-key order.

## Terminal
For the user, never the agents: a command line for the Project folder, its commands running as the uam user.
**Settings → Server → UAM and access → Terminal** turns it on (off by default); then the Thread header offers **Terminal**, and turning the setting off ends every running command, the panel with it.
The terminal is docked at the bottom of the main pane, under the Thread view, at every width: part of the layout, never an overlay; the Thread view (transcript and composer) gives it the height.
It shows only under a Thread: Settings, Routines, a new Thread's draft and Home hide it, with its command still running, and it returns with the next Thread.
Its top edge is a fading rule and a drag handle (`uam.panel.terminal-h`, 320px at first, 160px up to the height that leaves the Thread view 280px; arrow keys and double-click as for side panels) that shows its grip as theirs does: on hover, focus and drag the rule turns into a solid `accent` line at twice its thickness (`scale-y`, `fast`).
Opening commits the band's height at once (the Thread view above steps up once) and slides the panel's content up into it from below (transform, `slow`).
Closing hands the header's **Terminal** and focus back at once, slides the content back down, then removes the band; the edge stays put throughout.
Hiding the dock for another view and showing it again does not move it.
It is not one of the one-at-a-time side panels: Changes, Files, command output and a preview open beside the conversation above it.
It belongs to the app, not the Thread: switching Threads keeps it, its log and its command; the Thread header's **Terminal** shows pressed while it is open and closes it, opens it in that Thread's Project folder when closed, and in a Thread of another Project moves it there with an empty log.
Its header (36px): `SquareTerminal`, "Terminal" (`title`), the folder the next command runs in (`meta` `muted`, truncating, the full path in its tooltip), the status (`meta` `muted`, a live region: Running, Exit N, Canceled, Failed) with the command's time beside it and outside the live region (ticking while it runs), **Clear**, a short fading rule, and **×**.
The body is the log: one entry per command, its line (`$` in `muted`, the command in `code-sm` mono), a chip with how it ended and its time (`success` for Exit 0, `error` for any other code or a failure, `muted` for Canceled), and what it printed in the shared output block (CommandOutput.tsx `OutputPre`: `code-sm` mono, lines kept, long ones wrapped), stderr in `error`, in the order it came.
The log is page text: it scrolls, takes focus, and selects and copies as any text does. It stays at its end while the reader is within 24px of it, and holds the last 100 commands and 512 KB of output, the oldest dropped first ("Earlier output was dropped.").
Under it, the command line: a `muted` `$`, a mono text input ("Command") that takes focus when the panel opens, and **Run**, which is **Stop** (`danger`) while a command runs.
Enter runs; ↑ and ↓ step through the commands run and back to what was being typed; Ctrl+C stops the running command unless text is selected; Ctrl+L clears the log, as **Clear** does (a running command stays, without what it has printed).
One command runs at a time, in a shell of its own without input; the folder it ends in is where the next starts.
While a command runs, × and the header's close or move confirm first (an `AlertDialog`: "Close the terminal?" / "Move the terminal?", the command stops); idle, they act at once.
Keys in the dock are the terminal's: uam's shortcuts and Esc do nothing there, and only **×** (or the header's **Terminal**) closes it.
**Kill-on-close:** a command lives exactly as long as its request.
Closing the dock, reloading, removing its Project or turning the setting off ends it and whatever it started; there is no reattaching.
A refused command (the setting off, the folder gone, eight commands already running) says why in its entry, as an `error` `caption` line.
