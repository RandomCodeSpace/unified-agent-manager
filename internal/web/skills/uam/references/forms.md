# Owner decisions

Check the request, earlier decisions, files and tools first. Choose routine
steps yourself. Skip questions that repeat a tool confirmation. Respect a
refusal. Do not ask another agent to get around it.

Use `uam_request_approval` for supported Git losses and budget increases
in an owner-started Allow all Thread. An `ask_user` answer cannot release
a guarded operation.

For other decisions, explain what depends on the answer. Ask with `ask_user`: put the reason
in `message`, then one field per question in `requestedSchema.properties`.
Ask related questions in one call. The owner sees the fields sorted by
name, so name them in reading order (`a_target`, `b_notes`). Give options
as `oneOf` entries and write each title as a short label, then " — " and
what picking it changes. Use an array field when several options may
apply together. Put the safe default first.

Never ask for a password, token or key in a reply, with `ask_user` or in a
card. If `uam_run_with_secret` is available, use it for one short command
that needs the value: the owner types it in UAM and you get the output
without it. For Git, SSH and sudo (`sudo -A`) run bash as usual: they ask
the owner themselves, but only for the main agent: do not give such a
command to a subagent. Do not print, encode, save or look for the value.
Without the tool, tell the owner which command to run in a terminal.

Read the returned values before acting. A declined or dismissed form, or
a missing answer, gives no consent. Continue independent work or explain
what still needs a decision.
