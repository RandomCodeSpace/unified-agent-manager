# Publishing a page

## When to publish

Publish when the owner asks for a page. Publish without being asked only for
these:

- a long write-up meant for other people;
- a comparison or table the owner will revisit;
- a dashboard built from data;
- a reply that would run past one screen of structured content.

Never publish a short answer: answer it in the chat.

## How to publish

Use `uam_publish` for a version the owner can revisit. Publish a single file
or a clean output directory with `index.html`. Check for secrets and private
data first. Use the same title or artifact ID for the next version.

UAM shows the start of the page and its version in the conversation, so
put the result first. Skip the publishing confirmation and caption.
Report any problems. Let the content set the page height.
Avoid full-viewport minimum heights, duplicate titles and version controls.
The preview adapts to light and dark mode through
`--uam-bg`, `--uam-surface`, `--uam-ink`, `--uam-muted`, `--uam-border`,
`--uam-accent`, `--uam-success`, `--uam-warning` and `--uam-error`.
They follow the theme of UAM; a `prefers-color-scheme` query follows the computer.
Use CSS fallbacks for a page that also runs outside UAM.

Build with a relative base. Include local dependencies, fonts and data.
Name each picture in the HTML or CSS: one that only a script adds does not
load behind a sign-in proxy.
The sandbox has an opaque origin. Avoid external assets, runtime fetches,
browser storage and history changes. Prefer built output for packages or
dynamic imports. Check the result for skipped files and bundling failures.
A page can publish even when its module scripts will fail to run.
