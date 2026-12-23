// Which file a path in the text or in a tool's arguments names. Apart from the Markdown rules, whose parser Home does not load.

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/**
 * `ref` without a trailing `:line`, `:line:column` or `:line-line` (as compilers and agents cite a
 * place in a file: `src/a.go:12`, `src/a.go:12-20`, `a.ts:3:5:`) or a bare trailing `:`, with the
 * first line as a `#L<line>` fragment, a range as `#L<line>-L<line>`. Only a file-like remainder (a
 * "/" or a `.ext` ending) loses it, so `tel:123` stays an address; a ref with its own `?` or
 * `#` keeps everything.
 */
export function splitLine(ref: string): { ref: string; hash: string } {
  const m = /[?#]/.test(ref) ? null : /:(?:(\d+)(?:-(\d+)|:\d+)?:?)?$/.exec(ref);
  const rest = m ? ref.slice(0, m.index) : ref;
  return m && (rest.includes('/') || /\.[A-Za-z0-9]{1,10}$/.test(rest))
    ? { ref: rest, hash: m[1] ? `#L${m[1]}${m[2] ? `-L${m[2]}` : ''}` : '' }
    : { ref, hash: '' };
}

/** Text percent-decoded (agent, file or fragment text); a malformed escape keeps the text as written. */
export function decodePath(p: string, decode: (text: string) => string = decodeURIComponent): string {
  try {
    return decode(p);
  } catch {
    return p;
  }
}

/**
 * The file path a markdown `src` or `href` names on the host, or null when it is a web
 * address (`https:`, `data:`, `blob:`, `mailto:`, ...). Agents write `![](shot.png)`,
 * `![](./shots/a.png)`, `![](/home/me/x.png)` and `file:///home/me/x.png`; all of those
 * are paths for the service to serve from the Task's directory, percent-decoded. Windows
 * drive letters are not paths here: the service runs on Linux.
 */
export function localPath(ref: string | undefined): string | null {
  if (!ref) return null;
  if (/^file:\/\//i.test(ref)) {
    try {
      return decodeURIComponent(new URL(ref).pathname) || null;
    } catch {
      return null;
    }
  }
  if (SCHEME.test(splitLine(ref).ref)) return null;
  return decodePath(ref);
}

const realWorkdirs = new Map<string, string>();

/** Records the Task folder `workdir`'s real path, so `taskFile` maps absolute paths written through it too. */
export function registerRealWorkdir(workdir: string, real: string | undefined) {
  if (real && real !== workdir) realWorkdirs.set(workdir.replace(/(?<!\/)\/+$/, ''), real.replace(/(?<!\/)\/+$/, ''));
}

/** The path a markdown link names, as written, and its `#fragment` or `:line`; null when it is a web address. */
function refPath(ref: string | undefined): { path: string; hash: string } | null {
  if (!ref || !localPath(ref)) return null;
  const line = splitLine(ref);
  ref = line.ref;
  // Cut before decoding, so an escaped `%23` stays in the name.
  const path = /^file:/i.test(ref) ? localPath(ref)! : decodePath(ref.replace(/[?#].*/s, ''));
  return { path, hash: /#.*/s.exec(ref)?.[0] ?? line.hash };
}

/**
 * The absolute path outside the Task's folder `workdir` that a markdown link names, for a file of another Project; null
 * when `taskFile` has it, or when it is no such path.
 */
export function outsideFile(
  ref: string | undefined,
  workdir: string | undefined,
): { path: string; hash: string } | null {
  const named = refPath(ref);
  if (!workdir || !named?.path.startsWith('/') || taskFile(ref, workdir)) return null;
  // A folder, an empty part, "." and ".." name no file by its own path.
  return /\/(\.{0,2}(\/|$)|$)/.test(named.path) ? null : named;
}

/**
 * The file a markdown link names, as a "/"-separated path relative to the Task's folder
 * `workdir` with the link's `#fragment` (a `:line` suffix becomes `#L<line>`), or null when it is a web address or lies outside
 * the folder. A relative path is relative to `base`, a folder of the Task's folder ("" is
 * the folder itself, as for a reply; a Markdown file's own folder when one renders); a path
 * is percent-decoded, as markdown encodes it, and its `?query` dropped.
 */
export function taskFile(
  ref: string | undefined,
  workdir: string | undefined,
  base = '',
): { path: string; hash: string } | null {
  const named = refPath(ref);
  if (!named) return null;
  let p = named.path;
  const hash = named.hash;
  if (p.startsWith('/')) {
    const dir = workdir?.replace(/(?<!\/)\/+$/, '');
    const real = dir && realWorkdirs.get(dir);
    const root = [dir, real].find((root) => root && p.startsWith(`${root}/`));
    if (!root) return null;
    p = p.slice(root.length + 1);
  } else if (base && p) p = `${base}/${p}`;
  const parts: string[] = [];
  for (const part of p.split('/')) {
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else if (part && part !== '.') parts.push(part);
  }
  return parts.length ? { path: parts.join('/'), hash } : null;
}

/**
 * Whether an inline code span's text may name a file: no whitespace, no scheme, at most
 * 300 characters, and a "/" or a `.ext` ending (1–10 letters or digits), before a `#fragment`
 * too. Calls (`foo()`), globs (`*.ts`), flags (`--force`), versions (`v1.2.3`), home paths
 * (`~/x`) and variables (`$HOME/x`) are not; `package.json`, `src/a.go:12`, `a.go#L10`,
 * folders (`out/`) and route files (`app/[id]/page.tsx`, `src/(app)/x.ts`, `app/$id.tsx`)
 * are. The Task's folder decides the rest.
 */
export function looksLikePath(text: string): boolean {
  text = splitLine(text).ref;
  const folder = /[^/]\/$/.test(text);
  if (folder) text = text.slice(0, -1);
  if (!text || text.length > 300 || /[\s{}*?<>|"'`\\]/.test(text) || SCHEME.test(text)) return false;
  // Brackets, parentheses and `$` only as route folder or file names: in a path that is no call.
  if (/[()[\]$]/.test(text) && (!text.includes('/') || text.endsWith(')'))) return false;
  if (/^[-~$]/.test(text) || text.endsWith('/') || /^v?\d+(\.\d+)+$/i.test(text)) return false;
  return folder || text.includes('/') || /\.[A-Za-z0-9]{1,10}(?:#[^#]*)?$/.test(text);
}

/**
 * The file of the Task folder `workdir` an inline code span names, as `taskFile` maps a
 * link, or with `outside` one outside it (`outsideFile`), or null when the text does not look like a path. Code is literal: a `%` is part of
 * the name, never an escape, and so is a `#` unless what precedes it ends in an extension
 * (`docs/README.md#install`), as in `a#b.txt`.
 */
export function codeFile(
  text: string,
  workdir: string | undefined,
  outside = false,
): { path: string; hash: string } | null {
  if (!looksLikePath(text)) return null;
  let ref = text.replaceAll('%', '%25');
  const at = ref.indexOf('#');
  if (at >= 0 && !/\.[A-Za-z0-9]{1,10}$/.test(ref.slice(0, at))) ref = ref.replaceAll('#', '%23');
  return taskFile(ref, workdir) ?? (outside ? outsideFile(ref, workdir) : null);
}

/** Paths in inline code and link targets, as written. */
const MENTION = /`([^`\n]{1,300})`|\]\(([^)\s]{1,2048})\)/g;

/** `text` without its fenced code blocks, whose paths are no links: an open fence runs to the end. */
export function withoutFences(text: string): string {
  const out: string[] = [];
  let fence = '';
  for (const line of text.split('\n')) {
    const mark = /^[\s>]*(`{3,}|~{3,})(.*)$/.exec(line);
    if (!fence) {
      if (mark && !(mark[1][0] === '`' && mark[2].includes('`'))) fence = mark[1];
      else out.push(line);
    } else if (mark?.[1].startsWith(fence) && !mark[2].trim()) fence = '';
  }
  return out.join('\n');
}

/** The tails of the files that share a base name, by that name: each path as written, and its tail. */
export type FileTails = ReadonlyMap<string, ReadonlyMap<string, string>>;

/**
 * For the files a reply names that share a base name, the shortest tail of each path that tells it apart from the
 * others (`review-1201/README.md` beside `README.md`), by the path as written; `plain` are those in its plain text. Names
 * that appear once are not listed.
 */
export function sameNameTails(text: string, plain: readonly string[] = []): FileTails {
  const written: string[] = [];
  for (const [, code, href] of text.matchAll(MENTION)) {
    const path = code !== undefined ? (looksLikePath(code) ? code : null) : localPath(href);
    if (path) written.push(path);
  }
  return nameTails([...written, ...plain]);
}

/** `sameNameTails` for a list of files. */
export function nameTails(files: readonly string[]): FileTails {
  const byName = new Map<string, Set<string>>();
  for (const file of files) {
    const path = splitLine(file)
      .ref.replace(/[?#].*/s, '')
      .replace(/^(?:\.\/)+/, '')
      .replace(/\/$/, '');
    const name = path.split('/').pop();
    if (!name) continue;
    byName.set(name, (byName.get(name) ?? new Set()).add(path));
  }
  const tails = new Map<string, Map<string, string>>();
  for (const [name, paths] of byName) {
    if (paths.size < 2) continue;
    const split = [...paths].map((p) => p.split('/'));
    const tail = (segs: string[], n: number) => segs.slice(-n).join('/');
    const found = new Map<string, string>();
    for (const parts of split) {
      let k = 1;
      while (k < parts.length && split.some((o) => o !== parts && tail(o, k) === tail(parts, k))) k++;
      found.set(parts.join('/'), tail(parts, k));
    }
    tails.set(name, found);
  }
  return tails;
}

/** Whether two sets of tails say the same, so a reply that streams keeps the one its links have. */
export function sameTails(a: FileTails, b: FileTails): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [name, paths] of a) {
    const other = b.get(name);
    if (other?.size !== paths.size) return false;
    for (const [path, tail] of paths) if (other.get(path) !== tail) return false;
  }
  return true;
}

/** The tail `tails` gives the file at `path` (relative to the Task's folder): the longest written path it ends with. */
export function tailOf(tails: FileTails | null, path: string): string | undefined {
  let best: string | undefined;
  let found: string | undefined;
  for (const [written, tail] of tails?.get(path.slice(path.lastIndexOf('/') + 1)) ?? []) {
    if ((path === written || path.endsWith(`/${written}`)) && (!best || written.length > best.length))
      [best, found] = [written, tail];
  }
  return found;
}

/** The file of the workdir a literal path names; tool arguments are such paths, unlike Markdown hrefs. */
export function hintPath(path: string, workdir: string): string | undefined {
  return taskFile(path.split('/').map(encodeURIComponent).join('/'), workdir)?.path;
}
