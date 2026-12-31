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
- **Card**, raised: only an object with its own actions, such as a question, an
  approval, a chart, a table or a file.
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

A Thread has two lines and is 52px high. The first line holds its title and the
time of its last activity. The second line holds its Project and its state, in
coloured text without a fill. The title gives way first. No state, hover or
action moves the text of a row.

A Thread and the Threads it started are one raised card. Its head has the bar
with one part for each child, and each child is one line of 32px. Pinned Threads
lie in a tray of their own tone, one line of 32px each. A line is 44px high for
a finger.

[[guide/threads#Sidebar]] · [[guide/threads#States shown for each session]] · [[guide/threads#Since you left]]

## Thread header

Two lines: the Project and the state, small, and under them the name of the Thread.
The text starts where the text of the conversation starts. The buttons stand at the
right.

## Composer

[[guide/conversation#Composer layout]] · [[guide/conversation#Prompt delivery]] · [[guide/threads#Stop turn]]

## Transcript

The conversation, the message field and the row with the live line and the counts are
one frame. The row stands above the field, keeps its height and never covers text.
The live line is the one place that says what the turn does now: the header does not
say "Working". A reader further up has a round
button to the newest message. In a wide window, marks at the right edge show the
owner's messages.

The newest version of a published page shows its start as a still picture, 350px
high and 280px on a phone. The height is there from the first draw and does not
change while the card is read. An older version is one row. **Open** is the one
button, and a press on the picture does the same.

[[guide/conversation#Conversation]] · [[guide/conversation#Receipts]] · [[guide/agents-and-automation#Subagents]]

## Work column

In a list of agents, threads or commands, what waits for you stands first, then what
failed, then what runs, then the ended ones in a fold. All rows have their mark in one column. A subagent has
the logo of its model with a still badge: running, finished, failed, stopped or
waiting for you. So many agents cost no more than one. Past the first minute a time
has no seconds. A reason stands at one place only.

Todos have four marks: a green check for done, the teal dot and a strong title for
each one that runs, a crossed ring for one that waits, with the reason under it, and
an empty ring for one that is not started. The done ones are one line, before the
others.

[[guide/conversation#Work column]] · [[guide/conversation#Each turn's todo list]] · [[guide/usage-and-budgets#Budget]]

## Routines

One card per Project and one two-line row per routine. A press opens the
rest in place, and rarer actions are in the row's menu.

[[guide/agents-and-automation#Routines]]

## Confirmations

Red is for the button that confirms a loss, and for **Stop**. A button or menu
entry that opens the confirmation looks as those beside it, or quieter: in
Settings, what signs out, unlinks, removes or deletes has no fill.

[[guide/approvals-and-safety#Approvals and questions]] · [[guide/approvals-and-safety#Commands that use UAM]]

## Settings view

Labels and help write UAM in letters. The mark is for the logo and for what
UAM itself says or does in a conversation.

A page has the settings of one topic and does not repeat its title or its
group. In the list of a phone, the second line of a page is its state in at
most about 40 characters, or it is absent.

[[guide/settings]] · [[guide/approvals-and-safety#Terminal]]
