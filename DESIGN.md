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
the dark, a higher part is lighter. A line of 1px and a small dark shadow show the edge
of a higher part. Nothing has a pale glow around it.

Titles and strong words have the full ink, text to read is softer, and small data
is the quietest. Weights are 400, 500 and 600. Each line of text is a whole number
of pixels high. Blue is for actions, the selection and links. Teal is only for
running work. Orange needs you, red failed, and green passed or was added.

Nothing scrolls to the side: text, code and tables take the width that is there. Only a table with too
many columns for its place does, in its own box. A window never scrolls as a whole: its head
and its switches stay, and one part of it scrolls down.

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

The draft of a new Thread has a row too, above the Threads that are not pinned. Its first
words are the title, and its second line starts with **Draft** in the color of a link.
So does the second line of a Thread at rest in which text waits. The draft that is open
has no row: its message field shows it.

A line above the list starts with **Home**, always at the same place, and counts the
Threads that need you and that work. A press on a count shows only these.

A Thread, its forks and the Threads they start share a named group, even across
Projects. A group is one white card with a line of 1px and no shadow. Its heading folds it
and has a tile with the sign of a group, the name, and one count: what needs the owner, or
else what works, or else the number of Threads. Under the pointer **⋯** opens the menu of
the group. A member has a short row of 36px with a point for its state, or a check when it finished. Only a member that
needs the owner or failed has a second line. A pinned member brings its group to the top.
The control to fold a group is 44px high for a finger.

Groups and single Threads keep their order while the pointer or the focus is in a list.

[[guide/threads#Sidebar]] · [[guide/threads#States shown for each session]] · [[guide/threads#Since you left]]

## Home and Search

Home is the same list at the left, at the same width as beside a Thread, and the news at
its right, up to 1400px wide. The list keeps its rows as a Thread opens and as Home comes
back. The news starts with the field for a new Thread. Then come **Needs you**,
**Working**, **Finished since you left** and **Before that**, each a white card with one
row for each Thread, and then the next routines. A part without a Thread is not there.
The edge between the two takes the width with the mouse, as beside a Thread.

- An answer stands in the row only while the row shows all of the request. A longer or a
  stranger one has **Review**, which opens the Thread. **Allow once** is blue only for a
  command without a risk.
- After an answer its word stands at the place of the buttons, and the row stays until the
  pointer leaves it. So the next press never meets another Thread.
- A question before work goes away opens in the row itself.
- The search has no window. It filters the list where it is, and its field stands where the
  button was that opened it.
- A count above the list, the search and a Project are filters of the list and of the news.
  The results of a search take the place of the news.
- On a phone Home is one column with the buttons under the words, and there is no sidebar.

[[guide/threads#Home]] · [[guide/threads#Search]] · [[guide/threads#Settle suggestion]]

## Thread header

One line of breadcrumbs (Nodaic's `Breadcrumbs`): all Threads above this one, the Project,
and the name of the Thread, which is strong. Each part opens something; the Project opens
Home with only its Threads. The line never gets longer than four parts: the first one,
**…** with a menu of the parts between, and the last two. Where the room is small, the
names before the last one get shorter first. On a phone only the name stays, behind **…**
or the mark of the Project. A subagent, a page
and Settings have the same line.

A part of the line is a button that looks as a link: grey, with no background and no blue,
and a line under the words at the pointer. **Show more**, **Show less** and the name of a
Thread or a subagent in a message look the same. Only an address is a blue link.

The mark of its row in the list says that a Thread finished, so the header does not. The
header has a state only where a Thread asks for something, failed, was stopped or can
settle. A phone has no list beside the Thread, so there the header has the mark.

The text starts where the text of the conversation starts. The buttons stand at the
right. The button of the work column is always there: where the window has no room for the
column, it opens it over the conversation, 440px wide at the right, and over all of it only
on a phone. Nothing else repeats what the column counts.

## Composer

Each request of the agent has one form, on the message field: a permission, a choice, a
form, a password, a link and a plan. From the top:

- The head in orange says what it is and who asks, what it asks, and "1 of 3".
- Then comes what to decide. Only this part scrolls, and it is never higher than 45% of
  the window, or 35% for some questions in one request. A long command has beside it what is dangerous, with its lines. A form
  has its fields in 3, 2 or 1 columns.
- The text line is there while a text can answer or guide the turn.
- The foot has **⋯**, **Attach** and **Stop**, one quiet note, no, 24 px of room, the
  wider yes, and yes at the place of Send. On a phone, the wider yes has a line of its
  own.
- A question of the agent has only what answers it. The model, the permissions and the
  two pages stay away until the answer, also in Allow all. A permission and a plan keep
  them, because there they change what happens next.
- The choices of a single question are white buttons, and one press answers. Nothing is
  chosen before. The one that the agent recommends has a green frame, with the mark
  **Recommended** and a sparkle on its upper edge. Several questions, or several answers,
  keep radio buttons and check boxes, with the same mark in the line, and **Answer** sends
  them. Short choices stand beside each other.
- A password field that UAM can fill shows dots, how long the value is still saved, and a
  button that forgets it. The time without a question is a menu below it, and it always
  starts at "Ask each time".
- The head folds the request and opens it again.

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

Messages from a Thread or a subagent stand on the side of the owner, because the agent
gets them as it gets a message, but in the grey of the sidebar. The sender is an
underlined link at the start of the text, with the symbol of its Project or of a
subagent, and it opens the source. Its name follows the sender's ID. These messages
have no owner editing actions. Routine completion notices stay in the details.

These messages and the ones of the owner show two lines. A longer one has **Show more**
and **Show less** below them, and it stays as the reader left it.

The newest version of a published page shows its start as a still picture, 350px
high and 280px on a phone. The height is there from the first draw and does not
change while the card is read. An older version is one row. **Open** is the one
button, and a press on the picture does the same.

[[guide/conversation#Conversation]] · [[guide/conversation#Receipts]] · [[guide/agents-and-automation#Subagents]]

## Messages and errors

A message stands where its cause is. Nothing lies over the work.

- After Settle, Archive and Discard draft, Undo stands in the place of the row for 8 seconds or more.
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
Asides. There is no window and no shade, and the conversation does not move. All pages have one form (`ColumnPage`): the arrow back,
the title, a search where the list is long, a line of counts that filter, and groups
below the message that they belong to.

- A press opens a row in its place, as a light card. One row at a time is open.
- Back and Escape go one step back, and the focus goes to what opened the page. Work
  stays at its place behind it. A hidden column opens for the page and hides again.
- On a phone the page fills the window.
- What is no list is in one `Reader` beside the ring, "Thread details", on a phone from the
  bottom: tabs Context, Usage, Agent and MCP servers, and one height for all. The column and the
  menu of the thread do not repeat it. "…" has the place of the ring until the context has figures.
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

Settings is a window over the page, up to 80rem wide and nearly as high as the screen, and the
thread goes on behind it. On a phone it fills the screen. Usage is a small window at its button. Rows of settings stand
close: one line of text has 38px with a mouse, and the room of a finger with touch.

The list has the pages in one order, without those of features that are off; what needs
the owner is said there in words. In the list
of a phone, the second line of a page is its state in at most about 40
characters, or it is absent.

The settings of a page are at the top, two beside each other where there is room
(`SettingGroup split`). Its lists come below (`PageLists`): they take the rest of the window and
scroll there, each one in a tab, and their buttons stand at the end of the row of tabs. On a phone
the page scrolls as one. A long list in a closed line scrolls in its own place.

Models are rows in two columns: logo, name, price, switch. Those out of the menus are in
one closed line.

A row has the name of the setting and its control. What it does and its complete
rule are behind the information mark at the name. What became of a change is said at the row:
saved with **Undo**, or refused with the reason and **Try again**. A form opens
under its row, and a question before a loss opens in it and names what is lost.
What can act without the owner, or with their rights, is together under **High
risk**.

[[guide/settings]] · [[guide/approvals-and-safety#Terminal]]
