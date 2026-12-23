// Keeps the person's selection while a slice of a long diff changes between its text and its rows (rows.tsx).

/** An end of the selection, and where it is in the text of a slice not drawn: its line and column there. */
export interface SelectionEnd {
  node: Node;
  offset: number;
  text?: { slice: Element; line: number; column: number };
}

/** The selection's anchor and focus, when one of them is in a slice of `box` not drawn: drawing it takes that text away. */
export function selectionEnds(box: HTMLElement): SelectionEnd[] | null {
  const s = document.getSelection();
  if (!s?.anchorNode || !s.focusNode) return null;
  const end = (node: Node, offset: number): SelectionEnd => {
    const pre = box.contains(node) && (node instanceof Element ? node : node.parentElement)?.closest('pre');
    if (!pre) return { node, offset };
    const before = document.createRange();
    before.setStart(pre, 0);
    before.setEnd(node, offset);
    const lines = before.toString().split('\n');
    return { node, offset, text: { slice: pre.parentElement!, line: lines.length - 1, column: lines.at(-1)!.length } };
  };
  const ends = [end(s.anchorNode, s.anchorOffset), end(s.focusNode, s.focusOffset)];
  return ends.some((e) => e.text) ? ends : null;
}

/** How far down the window the selection starts. */
export const selectionTop = () => document.getSelection()!.getRangeAt(0).getBoundingClientRect().top;

/** Selects the same text again where rows took its place, and holds it where it was in the window: a row is not as high as its text. */
export function selectAgain(ends: SelectionEnd[], top: number, scroller: Element | null) {
  if (ends.every((e) => e.node.isConnected)) return;
  const [anchor, focus] = ends.map(({ node, offset, text }): [Node, number] => {
    const cell = !node.isConnected && text?.slice.querySelectorAll('tr > td:last-child')[text.line];
    if (!cell) return [node, offset];
    let left = text.column;
    const texts = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    for (let n = texts.nextNode(); n; n = texts.nextNode()) {
      const { length } = n.textContent!;
      if (left <= length) return [n, left];
      left -= length;
    }
    return [cell, cell.childNodes.length];
  });
  document.getSelection()!.setBaseAndExtent(...anchor, ...focus);
  if (scroller) scroller.scrollTop += selectionTop() - top;
}

/** A slice in use keeps its rows out of view: the selection starts or ends in it, or it has focus. */
export const inUse = (slice: Element) => {
  const s = document.getSelection();
  return [document.activeElement, s?.anchorNode, s?.focusNode].some((n) => n && slice.contains(n));
};
