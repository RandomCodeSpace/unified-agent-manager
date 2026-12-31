// The paths of the folder picker (components/FolderPicker.tsx). Pure, so the
// tests in tests/folders.test.ts cover it without a DOM.

/**
 * Turns what was typed into the clean, absolute form the server accepts: repeated and
 * trailing slashes go, `.` and `..` resolve. A relative or empty value comes back trimmed and
 * otherwise untouched, so the server refuses it and the picker falls back to the instance default.
 */
export function cleanPath(input: string): string {
  const s = input.trim();
  if (!s.startsWith('/')) return s;
  const parts: string[] = [];
  for (const p of s.split('/')) {
    if (p === '' || p === '.') continue;
    if (p === '..') parts.pop();
    else parts.push(p);
  }
  return '/' + parts.join('/');
}

/** Starts at the root, at the home folder or at a drive: a path of its own, and not a name in the folder that shows. */
export const isWholePath = (text: string): boolean => /^(?:[/\\~]|[a-z]:[/\\])/i.test(text);

/** The parent of an absolute path, undefined at the root. Used when the server could not list a folder, so Up still works. */
export function parentOf(path: string): string | undefined {
  if (path === '/' || path === '') return undefined;
  const i = path.lastIndexOf('/');
  return i <= 0 ? '/' : path.slice(0, i);
}

/** What the picker says when a listing fails; the server's technical reason is kept for anything unexpected. */
export function listingError(status: number, message: string): string {
  switch (status) {
    case 403:
      return "You don't have access to this folder";
    case 404:
      return 'This folder does not exist';
    case 400:
      return 'This is not a folder';
    default:
      return message;
  }
}
