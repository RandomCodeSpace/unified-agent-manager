# Publishing a page

Use `uam_publish` for a version the owner can revisit. Publish a single file
or a clean output directory with `index.html`. Check for secrets and private
data first. Use the same title or artifact ID for the next version.

UAM shows the HTML and version inline. Skip the publishing confirmation
and caption. Report any problems. Let the content set the page height.
Avoid full-viewport minimum heights, duplicate titles and version controls.
The preview adapts to light and dark mode through
`--uam-bg`, `--uam-surface`, `--uam-ink`, `--uam-muted`, `--uam-border`,
`--uam-accent`, `--uam-success`, `--uam-warning` and `--uam-error`.
Use CSS fallbacks for a page that also runs outside UAM.

Build with a relative base. Include local dependencies, fonts and data.
The sandbox has an opaque origin. Avoid external assets, runtime fetches,
browser storage and history changes. Prefer built output for packages or
dynamic imports. Check the result for skipped files and bundling failures.
A page can publish even when its module scripts will fail to run.
