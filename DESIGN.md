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

The interface uses the design system Nodaic. Colours, fonts, radii and shadows come
from its looks: **Paper**, the default, and **Transit**, which the owner can choose in
the settings. Each look has light and dark modes. UAM has no colours of its own: the
[theme](web/packages/ui/src/index.css) only gives the names of Nodaic to the classes.
The [contrast tests](web/packages/ui/tests/theme.test.ts) check all four palettes.

## Sidebar

A Thread has two lines and is 52px high. The first line holds its title and the
time of its last activity. The second line holds its Project and its state, in
coloured text without a fill. The title gives way first. No state, hover or
action moves the text of a row.

A Thread and the Threads it started are one raised card. Its head has the bar
with one part for each child, and each child is one line of 32px. Pinned Threads
lie in a tray of their own tone, one line of 34px each. A line is 44px high for
a finger.

[[guide/threads#Sidebar]] · [[guide/threads#States shown for each session]] · [[guide/threads#Since you left]]

## Composer

[[guide/conversation#Composer layout]] · [[guide/conversation#Prompt delivery]] · [[guide/threads#Stop turn]]

## Transcript

The newest version of a published page shows its start as a still picture, 350px
high and 280px on a phone. The height is there from the first draw and does not
change while the card is read. An older version is one row. **Open** is the one
button, and a press on the picture does the same.

[[guide/conversation#Conversation]] · [[guide/conversation#Receipts]] · [[guide/agents-and-automation#Subagents]]

## Work column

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
