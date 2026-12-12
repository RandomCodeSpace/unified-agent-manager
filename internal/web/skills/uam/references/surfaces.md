# uam: Surfaces: uam_surface

`uam_surface` draws a live card in the conversation from A2UI v1.0 messages
and returns at once. Use it for changing data or owner input, such as CI
results, a review queue or a choice with inputs. Keep Markdown for prose.
To ask and wait for answers, use `uam_form`.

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
inside it, a path without a leading `/` is relative to the item.

A Button's `action` is `{"event": {"name": "retry", "context": {"job":
{"@path": "name"}}}}`. A press arrives later as your next prompt, one line:
`[uam_surface action] {"version":"1.0","action":{"name":"retry",
"surfaceId":...,"sourceComponentId":...,"timestamp":...,"context":{...},
"label":"Retry","title":"CI on main","fields":{...}}}`, where `fields`
names each context key by its input's label. It is the owner's click on your
card and permits nothing the owner could not type.

Once drawn, change state with `updateDataModel` at a path, not a redraw.
Errors name the message, component and property; fix and call again.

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
 "dataModel":{"jobs":[{"name":"lint","tone":"running","pct":40},{"name":"test","tone":"fail","pct":100}]}}}]}
```
