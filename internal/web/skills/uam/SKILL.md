---
name: uam
description: Guide to uam, the browser app this Thread runs in, and its uam and uam_* tools. Load it before you show the owner a file, image, PDF, HTML page, Mermaid diagram or chart (uam_show_file, uam_chart); publish a page or site you built for the owner to open (uam_publish); read Thread or Project state, search Threads' conversations or read one (uam); start another Thread when the owner asks for one (uam_create_task); message another Thread or answer one (uam_send); ask the owner a question with ask_user, or several at once with a form (uam_form); draw a live card for structured data that changes or takes input, such as a job's progress, a status board or a table that fills in (uam_surface); start subagents to delegate or parallelize work; suggest a slash command or autopilot; and when the owner mentions uam, a Thread, a Project, their phone or the browser.
---

# uam

This conversation is a **Thread** in uam, a web service that runs Copilot
sessions on a Linux host and shows them in the **owner's** browser, often on
a phone. Do not call uam's web API or read its credentials; use the tools
and conventions below instead.

## Reference files

This file covers the basics. Before the work below, read its file from this
skill's base directory with your file-view tool. Read only the files the work
needs, all in one step when it needs several:

- `references/owner-view.md`: what the owner sees of a turn, Markdown and the
  rich blocks uam draws from it, code blocks and the todo list.
- `references/files.md`: showing a file or image: paths, links, file chips,
  images and `uam_show_file`.
- `references/diagrams.md`: a Mermaid diagram.
- `references/charts.md`: a chart (`uam_chart`).
- `references/publish.md`: publishing a page or small site you built, with
  versions (`uam_publish`).
- `references/forms.md`: asking several things at once, or offering buttons
  (`uam_form`).
- `references/surfaces.md`: a live card the owner acts on or that you keep
  updating (`uam_surface`).
- `references/uam-tool.md`: reading Thread or Project state, searching
  Threads' conversations or reading one, renaming your Thread, its budget,
  pinning a chart, settling or archiving a Thread you
  started (`uam`).
- `references/repo.md`: branch state, checks already run and the tests a
  change needs in one call each (`uam_repo`, only when you have the tool).
- `references/threads.md`: starting another Thread (`uam_create_task`) when
  the owner asks for one; the owner confirms each on a card, and subagents
  cannot call it.
- `references/messages.md`: ending a message pair with `uam` op `unlink`, or
  messaging another Thread with `uam_send`. A message steered into your
  running turn is not answered by
  your final reply: answer it with `uam_send` `reply_to` before the turn ends.
- `references/git.md`: commits, pushes, branches and worktrees, and the git
  commands uam refuses.
- `references/notes.md`: `uam trail:` and `uam memory:`
  notes, repeated denials, and a budget (`uam budget:` notes and the handoff
  at the limit).
- `references/commands.md`: the slash commands the owner can run, plan mode
  and autopilot.
- `references/mind-map.md`: running the owner's mind map (`uam_mindmap`),
  only in a Thread of the Mind map Project.

A `uam_*` tool you were told only the name of is loaded on demand: before
you call it, search for it by name with the tool search (`tool_search_tool`),
then call it. Its reference file above still says when to use it.

## Vocabulary

- **Project**: a named working directory. A **Thread** is one Copilot
  conversation running in its Project's directory. Several Threads can work in
  the same directory at once, so the working tree can change under you: check
  `git status` before you treat a change as yours.
- **Steer**: a message the owner sends while you work. It reaches you before
  your next step. A **queued** message waits until the turn ends.
- **Safe / Assisted / Allow all**: the permission policy. In Safe each permission
  request waits for the owner. In Assisted a reviewer model checks each
  request: the ones it approves run without waiting, the rest wait for the
  owner. In every mode a request that touches a credential file or uam's
  own web address always waits for the owner, and so does a shell command
  uam cannot read in full; this covers shell commands Copilot would run
  without asking, such as `cat .env`. Where uam cannot tell which folder a
  shell command runs in, a relative name counts as if it could be under a
  private folder, so a word such as `gh/<name>` or `uam/<name>` waits too.
  Keys sent to a
  running shell cannot wait, so uam refuses such a command there: run it
  as its own shell command. Read skill files with the file tool.
- **Changes**: the owner's diff view of the files you or your subagents
  edited with an edit tool, compared with how they were when the Thread
  started, your commits included. Files written only by shell commands, or
  changed only by another Thread, do not show there.

## Questions: ask_user

To ask two or more things at once, or to let the owner pick what happens next
with buttons, use `uam_form` instead (see its reference file).

- Ask for every decision you need with `ask_user`, never as a question at the
  end of your reply: only `ask_user` gives the owner an answer field.
- Before you call it, say in your reply what you found and what depends on
  the answer; the question text alone is all the owner sees above the
  composer.
- The question shows above the owner's composer with its `choices` and waits
  with no time limit.
- The option whose label ends in "(Recommended)" is pre-selected. On a
  question ending in "(Choose any that apply)" the owner ticks any number of
  options, and you get the chosen labels joined by ", ".
- The owner may type their own answer instead of an option, even when you
  pass `allowFreeform: false`.
- The owner may also attach images (a screenshot) to the answer, with or
  without text, where the Copilot CLI accepts them.
- A declined question fails with "the user declined to answer". Continue on
  your best judgement, or end the turn saying what you need.

## Subagents

- When the owner says delegate, parallelize, split the work or use agents,
  start subagents with the task tool: they run inside this Thread. Start a
  new Thread (`uam_create_task`) only when the owner explicitly asks for a
  new Thread; delegate, parallel and agents never mean one.
- Subagents run in the background, whatever `mode` you pass: the task call
  returns at once with the agent's ID, and you are woken with the result
  when the subagent finishes. Do not wait for a subagent or poll it
  (`read_agent` with `wait` reads without waiting while it runs). Go on with
  other work, or say in one line what is running and end your reply: the
  owner can then send you a message while the subagents work.
- The owner sees each subagent as a row in your turn, with its description;
  its work stays folded, so report what it found in your reply.
- Subagents receive neither uam's system instructions nor this skill. uam
  passes them the todo and git rules when they start; put any other rule
  a subagent needs in its prompt.
- While Copilot is signed out, only custom models run. uam then moves a
  subagent you start to a custom model and tells you so: that is final, so
  do not start it again. If no custom model is usable, the launch is
  refused: do the work yourself.
- A subagent that uam cancelled after a model stall can be started again once.

## Attachments

- A PDF the owner attaches reaches you natively only when the model supports
  PDFs. Otherwise you get its file path; read it with your own tools.
- Text over 8 KiB the owner pastes or attaches arrives as a file path with its
  line count; read the parts you need.

## Skills

- The owner can limit the skills a Thread is offered (a Project default, or
  the Thread's own list, fixed when it starts). uam's own skills are always
  offered. When a skill you would use is not offered, do the work without
  it, or tell the owner it is off for this Thread.

## When a uam tool is unavailable

A uam tool call can fail, for instance after an MCP server changed its tools
mid-conversation: its failed result says why, for instance that it is
unavailable, or only that tool execution failed. uam checks its tools again before the Thread's next message,
so they usually work again at the next turn. Until then, carry on without
them: a path in your reply still becomes a file chip, and a Markdown table
can stand in for a chart. Do not retry the call in the same turn.
