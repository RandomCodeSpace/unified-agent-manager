# uam: Surfaces: uam_surface

`uam_surface` draws a live card in the conversation from A2UI v1.0 messages
and returns at once. Use it for changing data or owner input, such as CI
results, a review queue or a choice with inputs. Keep Markdown for prose.
To ask and wait for answers, use `ask_user`. Answer a simple question in a
sentence and a fixed comparison in a table or with `uam_chart`. Draw a card
only for data that changes while the owner watches, or that the owner acts on.

Do not track your own work in a card. Keep your steps and their status in
the session's `todos` table with the sql tool. UAM shows them in the
turn's Todo list. Reserve Status and Progress for data such as CI jobs.

Pass `messages`, applied in order, all or none. Each is
`{"version":"1.0", <kind>: {...}}`:

- `createSurface`: `surfaceId`, `catalogId` `"urn:uam:catalog:v1"`,
  `components`, optional `dataModel` (an object). One per call.
- `updateComponents`: `surfaceId`, `components`; each replaces the one with
  its `id` whole, or is added.
- `updateDataModel`: `surfaceId`, `path` (JSON Pointer; `/jobs/-` appends;
  none or `/` = whole model), `value` (`null` deletes).
- `deleteSurface`: `surfaceId`.

Give one component the id `root`. Refer to others by id. A positive
`weight` shares space in a Row or Column. Optional properties end in
`?`. Choose one of the listed values after `=`.

{{components}}

Tabs take `[{title, child}]`. A Modal trigger is a Button without an action.
ChoicePicker takes `[{label, value}]` and a list of selected values. Use ISO
8601 for dates and working-folder paths with forward slashes for media.

Any text or value can be bound: `{"@path": "/build/state"}`. Input values are
two-way: the owner's edits land in the data model. A template repeats one
component per list item: `"children": {"componentId": "row", "path": "/jobs"}`;
inside it, a path without a leading `/` is relative to the item. Give each
item a unique `id`. UAM then keeps the owner's typing, focus and pressed
Button with the item when you insert, remove or reorder items.

A Button's `action` is `{"event": {"name": "retry", "context": {"job":
{"@path": "name"}}}}`. A press arrives later as your next prompt, one line:
`[uam_surface action] {"version":"1.0","action":{"name":"retry",
"surfaceId":...,"sourceComponentId":...,"timestamp":...,"context":{...},
"label":"Retry","title":"CI on main","fields":{...}}}`, where `fields`
names each context key by its input's label. It is the owner's click on your
card and permits nothing the owner could not type.

Once drawn, change state with `updateDataModel` at a path, not a redraw.
Keep one card for each subject in a Thread; never draw a second card for the
same data. Errors name the message, component and property; fix and call again.

Example, then later `{"version":"1.0","updateDataModel":{"surfaceId":"ci",
"path":"/jobs/0/tone","value":"ok"}}`:

```json
{"messages":[{"version":"1.0","createSurface":{"surfaceId":"ci",
 "catalogId":"urn:uam:catalog:v1",
 "components":[
  {"id":"root","component":"Card","child":"col"},
  {"id":"col","component":"Column","children":["title","jobs"]},
  {"id":"title","component":"Text","text":"CI on main","variant":"title"},
  {"id":"jobs","component":"Column","children":{"componentId":"job","path":"/jobs"}},
  {"id":"job","component":"Row","children":["st","pg","retry"],"align":"center"},
  {"id":"st","component":"Status","label":{"@path":"name"},"tone":{"@path":"tone"},"weight":2},
  {"id":"pg","component":"Progress","value":{"@path":"pct"},"weight":3},
  {"id":"retry","component":"Button","child":"rl","variant":"borderless","action":{"event":
   {"name":"retry","context":{"job":{"@path":"name"}}}}},
  {"id":"rl","component":"Text","text":"Retry"}],
 "dataModel":{"jobs":[{"id":"lint","name":"lint","tone":"running","pct":40},
 {"id":"test","name":"test","tone":"fail","pct":100}]}}}]}
```

## Stages with times or dependencies

For a run of stages or jobs, UAM can also show a timeline or a flow. Give
each record `id`, `label`, and when known `status` (passed, failed,
skipped, running, pending or canceled), `start`, `end` and `duration` (numbers,
in seconds) and `needs` (ids, or `{"id", "label", "route"}` with `route` taken,
inactive or failed). Only `route` gives a link its state; leave it out when
you do not know it. Show the records in a List template of only Text, Icon,
Status, Progress, Row, Column, Card and Divider whose bindings read these
fields. A Status `tone` may read any field. Bind row text and labels to
record fields. Literal text keeps the original list visible instead. Then add
`"uam_view": {"list": "<List id>", "total": <seconds or {"@path": ...}>}` to
the data model. Without `total`, UAM shows a total only when every stage that
ran has its times. Leave out a value you do not know; a skipped job has no
duration, never 0. Add `"view"` (inline, timeline, flow or table) only for a
format the owner asked for.
