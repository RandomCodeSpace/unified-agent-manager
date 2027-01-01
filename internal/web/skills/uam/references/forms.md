# Owner decisions

Skip questions that repeat a tool confirmation.

Use `uam_request_approval` for supported Git losses and budget increases
in an Allow all Thread that is no automated run. An `ask_user` answer cannot release
a guarded operation.

For other decisions use `ask_user`, in the form your instructions give.

Never ask for a password, token or key in a reply or with `ask_user`.
If `uam_run_with_secret` is available, use it for one short command
that needs the value: the owner gives it in UAM and you get the output
without it. `credential` says which one it is (`npm @acme`, `ghcr.io as
build-bot`), because one variable can take several. UAM can remember a value
by that name for a day: the `sense` operation of `uam` lists the names as
`saved_credentials`. Use the same words for the same credential. When the
output shows that a saved value is wrong, has expired or lacks access, call
again with `another` set to true. For Git, SSH and sudo (`sudo -A`) run bash as usual: they ask
the owner themselves, but only for the main agent: do not give such a
command to a subagent. Do not print, encode, save or look for the value.
Without the tool, tell the owner which command to run in a terminal.

Read the returned values before acting. A declined or dismissed form, or
a missing answer, gives no consent. Continue independent work or explain
what still needs a decision.
