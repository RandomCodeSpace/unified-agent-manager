---
id: guide/mind-map
kind: guide
summary: "Build a map of how you think from the messages you typed in your Threads: runs, the inbox, rules and the models each step uses."
status: current
topics: [mind map, focus view, decision model, runs, inbox, rules]
covers:
  - internal/web/mindmap.go
  - "internal/mindmap/*.go"
  - "web/packages/ui/src/components/mindmap/*"
---

# Mind map

A Thread shows what you asked for. The mind map shows how you think: the
principles, preferences, decisions, constraints and open questions in the
messages you typed, grouped into concepts under a few themes.

Open it with the Mind map button in the sidebar header, beside Routines.
It has five tabs: Map, Inbox, Rules, Timeline and Runs.

## The map

The Map tab is a focus view: one concept in the centre, the concepts it
builds on to its left, the ones it leads to on its right, and the ones it is
in tension with below, joined by a dashed line. It opens on the heaviest
concept (then the one with most links, then by label). Selecting a neighbour,
a row of the index of all concepts under it, or a result of **Ask the map**
moves the focus there and opens that concept's details beside the map; the
trail above keeps the last few concepts you came through, each a way back.
With less than 620px of room the three groups stack under one another. The
day slider shows the map as of a day, and its play button replays how the
map grew.

A link is stored without a direction. The arrows are derived, not recorded:
a related link runs from the concept seen first to the one seen later (on the
same day from the heavier concept, then by id), so "builds on" and "leads to"
say which thought came first, not that one caused the other. A tension has no
direction.

## What it reads

Only the messages you typed in this UAM's Threads. Left out are Threads
started by `uam_create_task` or a routine, imported conversations, the mind
map's own run Threads, messages UAM writes itself (messages between Threads,
wake notes, budget wrap-ups, surface actions) and messages shorter than 15
characters. The same text is counted once.

Secrets are masked before a prompt is stored or sent to a model, with the
[gitleaks](https://github.com/gitleaks/gitleaks) program, which must be
installed in a system directory such as `/usr/local/bin` or in a folder on
the `PATH` UAM runs with. Masking fails
closed: a text that cannot be checked is not stored, and without gitleaks no
run starts.

The map lives in its own database, `mindmap/mindmap.db` beside the store. It
is not shared with connected instances.

## Runs

A run is a Thread in the **Mind map** Project, which UAM adds on the first
run. **Run now** starts one on the model you pick, in Allow all; a
[[guide/agents-and-automation|routine]] in that Project with the prompt
"Run the mind map" starts one on a schedule. Nothing runs by itself.

The run Thread has the `uam_mindmap` tool, which no other Thread has. It
reads batches of masked prompts from its folder, writes the thoughts it
finds, and UAM applies them. Its model does the extraction, the written
account on changed-mind and tension cards, and the reading of your notes.

Matching a new thought to the concepts already on the map goes to Copilot's
decision model. Settings can name which one when your account lists more
than one ([[guide/settings]]). A run makes at most 600 of these calls; what
is left waits for the next run, and the run ends as partial. The calls are
in the Background AI log but do not count against its daily limit
([[guide/usage-and-budgets]]). Without a decision model no run starts.

Each run shows the model that extracted and the model that matched, and
links to its Thread. A run that left prompts or thoughts for the next one is
marked Partial. The Background AI log shows each match's likeliest options.

## The inbox

What needs your eye is a single-choice card: a new concept, a possible
merge, a changed mind, a tension between two concepts, or a concept ready
to become a rule. The recommended option is already applied, so you act
only when you disagree. A card takes an optional note of up to 4,000
characters; the next run reads it and may change the card's answer. Cards
you did not answer lock when the next run starts.

A new concept with a single thought behind it is held back, with no card
and not on the map, until a second thought confirms it.

## Rules

Concepts you promote can be written into Copilot's global
`copilot-instructions.md`, inside a section UAM manages between
`<!-- uam:mind-map:start -->` and `<!-- uam:mind-map:end -->`. Nothing is
written until you confirm the list of files; the file is backed up first as
`copilot-instructions.md.uam-mindmap-bak`, and text outside the section is
never touched. Writing replaces the whole section with the rules you chose.
