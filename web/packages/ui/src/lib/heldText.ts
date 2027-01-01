/** How the service marks the end of a text it shortened. */
export const CUT = '\n[truncated by uam]';
/** At most this much of a shortened message shows before its whole text is asked for: the service may hold megabytes of it. */
export const HELD_PREVIEW = 64 << 10;

/** The part of a shortened text that shows, without its mark: cut at a line break when one is near, never inside a surrogate pair. */
export function heldText(text = ''): string {
  const held = text.endsWith(CUT) ? text.slice(0, -CUT.length) : text;
  if (held.length <= HELD_PREVIEW) return held;
  const line = held.lastIndexOf('\n', HELD_PREVIEW);
  let cut = line > HELD_PREVIEW / 2 ? line : HELD_PREVIEW;
  const unit = held.charCodeAt(cut - 1);
  if (unit >= 0xd800 && unit <= 0xdbff) cut--;
  return held.slice(0, cut);
}
