# Publishing a page

Use `uam_publish` for a version the owner can revisit. Publish a single file
or a clean output directory with `index.html`. Check for secrets and private
data first. Use the same title or artifact ID for the next version.

Build with a relative base. Include local dependencies, fonts and data.
The sandbox has an opaque origin. Avoid external assets, runtime fetches,
browser storage and history changes. Prefer built output for packages or
dynamic imports. Check the result for skipped files and bundling failures.
A page can publish even when its module scripts will fail to run.
