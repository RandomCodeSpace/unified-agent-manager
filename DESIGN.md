---
id: design/tokens
kind: design
title: UAM web design
summary: Guide to the web interface and theme.
status: current
topics: [design, tokens, themes, navigation, accessibility]
covers:
  - web/packages/ui/src/index.css
  - web/packages/ui/src/components/
---

# UAM Web Design System

The interface uses the design system Nodaic. It has two looks: **Paper**, the default,
and **Transit**, which the owner can choose in the settings. Each look has light and
dark modes.

Each control, surface, colour, size, font, edge and movement comes from Nodaic. UAM
gives the data, the words, the layout and the logic. A part that Nodaic does not have
is added there first, for each application, and then UAM uses it. The
[theme](web/packages/ui/src/index.css) only gives names to the values of Nodaic, and
the [tests](web/packages/ui/tests/theme.test.ts) check this and the contrast of the
words in all four palettes.

## Materials

Each ground has one job, so a reader sees at once what a part is:

- **Paper**, the page: text, lists and notes, without a box.
- **Well**, a little lower than the page: what a machine writes, such as code,
  commands and output.
- **Card**, raised: only an object with its own actions, such as a chart, a table or a
  file.
- **Tint**, a quiet blue: the words of the owner.

Menus and the message field float above the page, and windows are above both. In
the dark, a higher part is lighter.

Titles and strong words have the full ink, text to read is softer, and small data
is the quietest. Weights are 400, 500 and 600. Each line of text is a whole number
of pixels high. Blue is for actions, the selection and links. Teal is only for
running work. Orange needs you, red failed, and green passed or was added.

## Movement

One mark moves at most: the dot of the live line, in the open conversation. All
other marks of running work are still dots, so the cost does not grow with the
number of Threads and agents. The dot stands still for a system that asks for less
movement.

## Sidebar

The list answers two questions at a glance: which Thread needs me, and why. A Thread
has two lines and is 52px high. The first line holds its title and the time of its
last activity. The second line says the reason of its state after a still point: the
question itself or the command that waits (orange), the step that runs (teal), the
error (red), or what it made while you did not see it (green). Only a Thread at rest
names its Project there; for the others the tile, the tip and the screen reader have
it. At the end of the second line stand the bar of the todos with "3 of 8" and the
logos of two models at most. A title that needs you or is new is heavier. No state,
hover or action moves the text of a row or changes its height.

A line above the list starts with **Home**, always at the same place, and counts the
Threads that need you and that work. A press on a count shows only these.

A Thread and the Threads it started are one card. Its head has the bar with one part
for each child, and each child is one line of 32px with its reason. Pinned Threads
lie in a tray of their own tone. A line is 44px high for a finger.

[[guide/threads#Sidebar]] · [[guide/threads#States shown for each session]] · [[guide/threads#Since you left]]

## Home and Search

Home is the same list in the full width. Each row keeps its place, its height and its two
lines as a Thread opens and as Home comes back: Home only adds what stands to the right of
the edge of the sidebar. In each row that is, from the left, the reason in full on two
lines, then what you can do or the bar of the todos, then the changes. Hover and focus go
over the full width, so the eye keeps the row.

- An answer stands in the row only while the row shows all of the request. A longer or a
  stranger one has **Review**, which opens the Thread. **Allow once** is blue only for a
  command without a risk.
- After an answer its word stands at the place of the buttons, and the row stays until the
  pointer leaves it. So the next press never meets another Thread.
- A question before work goes away opens in the row itself.
- The search has no window. It filters the list where it is, and its field stands where the
  button was that opened it.
- A count above the list, the search and a Project are filters of this one list. Home has no
  second list of the same Threads.
- On a phone Home is one column with the buttons under the words, and there is no sidebar.

[[guide/threads#Home]] · [[guide/threads#Search]] · [[guide/threads#Settle suggestion]]

## Thread header

Two lines: the Project and the state, small, and under them the name of the Thread.
The text starts where the text of the conversation starts. The buttons stand at the
right.

## Composer

Each request of the agent has one form, on the message field: a permission, a choice, a
form, a password, a link and a plan. From the top:

- The head in orange says what it is and who asks, what it asks, and "1 of 3".
- Then comes what to decide. Only this part scrolls, and it is never higher than 45% of
  the window. A long command has beside it what is dangerous, with its lines. A form
  has its fields in 3, 2 or 1 columns.
- The text line is there while a text can answer or guide the turn.
- The foot has **⋯**, **Attach** and **Stop**, one quiet note, no, 24 px of room, the
  wider yes, and yes at the place of Send. On a phone, the wider yes has a line of its
  own.

Yes is blue, but not for a command that deletes, changes rights or goes outside. The
wider yes is short, and the note says all that it allows. More requests have one line
each, and the next one opens at the same place after an answer. In the conversation, a
request has a line only after its answer.

A question that you start yourself has the same form: Rewind, Edit, Branch and Ask aside.
Its head is quiet and has no dot, because nothing works and nobody waits. Yes says how
much changes, for example "Rewind 1 message and 3 files", and it is red only if something
is lost. In the conversation, a red line shows where it is cut, and all below it is pale.
Cancel and Escape change nothing, and the draft of before comes back.

[[guide/conversation#Composer layout]] · [[guide/conversation#Prompt delivery]] · [[guide/threads#Stop turn]]

## Transcript

The conversation and the message field are one frame. The live line is the top edge of
the field, and the one place that says what the turn does now: the step, the todo it
is for, the time and the bar of the todos. The header does not say "Working". The
arrow of the live line opens the steps of the turn above it, on the same sheet: one
list, with the place of each step in the time of the turn as a bar in its row, and
without the bars where the field is narrow. A reader further up has a round
button to the newest message. In a wide window, marks at the right edge show the
owner's messages.

The newest version of a published page shows its start as a still picture, 350px
high and 280px on a phone. The height is there from the first draw and does not
change while the card is read. An older version is one row. **Open** is the one
button, and a press on the picture does the same.

[[guide/conversation#Conversation]] · [[guide/conversation#Receipts]] · [[guide/agents-and-automation#Subagents]]

## Messages and errors

A message stands where its cause is. Nothing lies over the work.

- After Settle and Archive, Undo stands in the place of the row for 8 seconds or more.
  No row moves while the pointer is over the list.
- What concerns the whole of UAM is one line for each fact, above the message field: a
  strong start, the reason, one button. The start page has it at its foot, and the quiet
  line and the disk in its head. Red is a loss, amber a danger.
- A part that cannot be drawn is one line with **Show its text** and **Copy the
  report**. A conversation shows its plain text, and the message field still works. The
  full page with **Load again** is only for a fault of the list itself.
- Text that only explains is behind an information mark beside its label. On the page are
  facts that change, faults, why a control is off, and what a step takes away.
- **Copied** stands beside the tick for a moment. The copy button of a reply always
  shows.
- Sign in and the last page have one form, at a fixed height from the top.

[[guide/threads#Settle, archive, and delete]] · [[guide/running-the-service#When the disk is nearly full]]

## Work column

In a list of agents, threads or commands, what waits for you stands first, then what
failed, then what runs, then the ended ones in a fold. All rows have their mark in one column. A subagent has
the logo of its model with a still badge: running, finished, failed, stopped or
waiting for you. So many agents cost no more than one. Past the first minute a time
has no seconds. A reason stands at one place only.

The pipeline opens in its row, as a light card: the job that failed first, then those
that did not end, then the others. The buttons stand below the jobs, and what comes later
stands below the buttons, so that they do not move.

Todos have four marks: a green check for done, the teal dot and a strong title for
each one that runs, a crossed ring for one that waits, with the reason under it, and
an empty ring for one that is not started. The done ones are one line, before the
others.

[[guide/conversation#Work column]] · [[guide/conversation#Each turn's todo list]] · [[guide/usage-and-budgets#Budget]]

## Pages of the work column

A list that needs more room opens as a page in the same column: Agents, Commands, Todos,
Asides, Context and usage, Agent and MCP servers. There is no window and no shade, and
the conversation does not move. All pages have one form (`ColumnPage`): the arrow back,
the title, a search where the list is long, a line of counts that filter, and groups
below the message that they belong to.

- A press opens a row in its place, as a light card. One row at a time is open.
- Back and Escape go one step back, and the focus goes to what opened the page. Work
  stays at its place behind it. A hidden column opens for the page and hides again.
- On a phone the page fills the window. The message field has room for the ring alone, so
  the menu of the thread has Agent and MCP servers.
- What is closed draws and reads nothing. While the agent works, only the rows that
  change are drawn.
- A part that a thread cannot change is a fact, not a control that is off.

[[guide/conversation#Pages of the work column]] · [[guide/usage-and-budgets#Context usage]] · [[guide/copilot#MCP servers]]

## Routines

One card per Project and one two-line row per routine. A press opens the
rest in place, and rarer actions are in the row's menu.

[[guide/agents-and-automation#Routines]]

## Confirmations

Red is for the button that confirms a loss, and for **Stop**. A button or menu
entry that opens the confirmation looks as those beside it, or quieter: in
Settings, what signs out, unlinks, removes or deletes has no fill.

[[guide/approvals-and-safety#Approvals and questions]] · [[guide/approvals-and-safety#Commands that use UAM]]

## Pages of a Project

Edit project and Add project are pages in the frame of a Thread, not windows. The
sheet has what you change; the quiet column has what belongs to it. In a narrow place
the column stands below the sheet. The Thread stays behind the page as it was.

Edit project has no Save. Each change is saved at once, and one line under each control
is always free for the answer: "Saved" with Undo, or the reason why not. So nothing
moves. What a person wrote is never lost: a refused value stays in its field, also when
the page closes.

What is in the way of a removal stands there before the press. The question opens in the
place of the button, with the safe answer where the press was.

[[guide/threads#Projects]]

## Settings view

Labels and help write UAM in letters. The mark is for the logo and for what
UAM itself says or does in a conversation.

Settings is a page beside the list of threads, not a dialog. Its list has all
pages in one order; what needs the owner is said there in words. In the list
of a phone, the second line of a page is its state in at most about 40
characters, or it is absent.

A row has the name of the setting and its control. What it does and its complete
rule are behind the information mark at the name. What became of a change is said at the row:
saved with **Undo**, or refused with the reason and **Try again**. A form opens
under its row, and a question before a loss opens in it and names what is lost.
What can act without the owner, or with their rights, is together under **High
risk**.

[[guide/settings]] · [[guide/approvals-and-safety#Terminal]]
