# Settings

Part of the [web guide](../web.md).

The gear at the bottom of the sidebar opens the Settings view
over the main pane (`#settings` in the address bar). The Thread stays
open beneath it: closing Settings with × or Esc brings the Thread back
where you left it, with its scroll position, open rows and side panels.
Routines covers the Thread the same way. UAM keeps the web
interface's settings in `sessions.json`, so they apply in every browser.
The first is what Enter does while a turn runs: **Send now** (steer, the
default) or **After this turn** (queue). A change is saved as you make
it; if the service refuses it, the old value comes back with the reason. `GET /api/settings` returns the
settings as `{"send_default": "steer", "terminal": false}` (see
[Terminal](approvals-and-safety.md#terminal)), and `PATCH /api/settings` with
`{"send_default": "queue"}` changes them. An unknown key or value is
refused and changes nothing. **New threads** holds what every new Thread
starts with, in every Project: model, effort, context size (where the
provider allows it) and Safe, Assisted or Allow all mode (Assisted falls back
to Safe when the provider cannot offer it, see
[Assisted](approvals-and-safety.md#assisted)), kept as `task_defaults`, e.g.
`{"task_defaults": {"provider": "copilot", "model": "gpt-5-mini",
"effort": "high", "context_size": "default", "mode": "safe"}}`; the
service checks them as it checks a Thread's selection. Until they are set,
a new Thread starts with the provider's own defaults. Defaults that older
versions kept per Project are adopted from the newest Project that had
them the first time the service loads the store. **Compact the
conversation when its context reaches** sets where Copilot starts
compacting a Thread's conversation: 50% to 90% in steps of 5, 80% (Copilot's
own default) unless changed. Compacting earlier keeps answers faster and
cheaper but drops older detail sooner. It is kept as `compact_threshold`
(a whole percent; `null` or 80 puts the default back, which is not
stored) and applies to new Threads and to a Thread already open the next time
its conversation reopens. Where a turn waits for compaction to finish
stays Copilot's default, 95%. `hidden_models`, e.g.
`{"hidden_models": {"copilot": ["gpt-5-mini"]}}`, lists the models not
offered in the pickers; a `PATCH` replaces the list of each provider it
names, and an empty list shows all of that provider's models again. At
least one model the provider lists must stay visible, and a provider can
hide at most 200 IDs of up to 128 bytes each. An ID the provider no longer
lists is kept. Hiding is only a display preference: a Thread or Project
already on a hidden model keeps it. Under the GitHub Copilot models, a line
names the decision model ("Decision API · …") that suggested replies and CI
failure kinds ask, or says why there is none: the Copilot CLI has no
decisions API, the account offers no decision model, or Copilot is signed
out. Without it those two features do not run. A connected instance running
an older UAM shows no line. **UAM** (Server → UAM and access)
shows the version the service runs and, once another version is
installed at the binary it started from, **Restart**; see
[Restart onto a new version](running-the-service.md#restart-onto-a-new-version).
The **Utility model** is the model UAM uses for its own small AI jobs,
including Thread titles, completed subagent result lines and suggested
replies. Pick the cheapest
that does the job. It is kept per provider under `title_model` (the key keeps
its first name). With no entry, or when the chosen model can no longer be
used (no longer listed, or a custom model without its key), UAM
uses the provider's cheapest priced
model, worked out whenever it is needed: among the models `/api/meta`
lists with input and output prices, leaving out `auto` and models hidden
in Settings, the lowest input plus output price per token wins, then the
lower input price, then the lower ID. `/api/meta` gives it per provider
as `cheapest_model`, omitted when no model is priced. When neither
resolves, a job that belongs to a Thread (its title, suggested replies,
memory notes, merge request description) runs on the Thread's own model,
and any other job is not run. A failed call is not retried on another
model: when the title call fails, the Thread keeps its first
message as the title. A `PATCH`
with a model ID, e.g. `{"title_model": {"copilot": "gpt-5-mini"}}`,
chooses that model; `"none"` opts the provider out, so a Thread keeps its
first message as the title, a subagent its own report, and UAM makes no utility AI call; an empty ID removes the entry, back to
the cheapest. Only a provider with the `titles` capability can have a
model, and the model must be in its current list.
In Settings the **Utility model** section shows "Cheapest (currently
GPT-6 Luna)", None, then each visible model
with its prices. When Background AI does not run on the model the owner
would expect, a note under it says which one it uses and why ("GPT-6 Luna,
the cheapest model, is hidden in Settings, so Background AI uses Claude
Haiku 5.5.", or a chosen model that can no longer be used; with no other
model priced, it says a Thread's jobs run on that Thread's own model and
other jobs, such as configuration drafts, are skipped). Settings reloads it
after hiding a model or choosing the Utility model; the service log
records each such change once. UAM asks the model apart from the Thread's
conversation, with no tools.
The model is asked for 2 to 6 words naming what the message asks, not
answering it. A reply longer than 60 characters or 7 words, or one that
reads as an answer (it opens like "Sure", "I will" or "It is", gives a
reason with "because", or holds two sentences), is no title: UAM asks
the same model once more, saying which reply was not used and why, and
when that reply is no title either, the first message stays the title. UAM
then shows the title and writes it into the
Copilot session, so `copilot --resume` shows it too. Only the first
message counts: later messages, attachment-only ones included, commands,
reopened Threads and a changed setting never retitle a Thread. A first
message with no text goes with its images (at most 3) to a title model
that accepts images; otherwise, or when it carried only files, the title
waits for the end of the first turn that has a reply and is made from that
reply, over the provider's placeholder. A name you type wins, even while the title is on its way. The
model has 45 s; if it fails or runs out of time, the Thread keeps the
title it has, and the service log says why. In the Background AI log
a call that ran out of time says how long it waited and at which step,
e.g. "the Utility model did not answer within 45 s (its session was open
after 0.1 s)". Each title costs AI credits,
about 0.002 with gpt-6-luna.
