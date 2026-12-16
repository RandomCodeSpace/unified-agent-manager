# Owner decisions

Explain what depends on the answer. Ask with `ask_user`: put the reason
in `message`, then one field per question in `requestedSchema.properties`.
Ask related questions in one call. The owner sees the fields sorted by
name, so name them in reading order (`a_target`, `b_notes`). Give options
as `oneOf` entries and write each title as a short label, then " — " and
what picking it changes. Use an array field when several options may
apply together. Put the safe default first.

Read the returned values before acting. A declined or dismissed form, or
a missing answer, gives no consent. Continue independent work or explain
what still needs a decision.
