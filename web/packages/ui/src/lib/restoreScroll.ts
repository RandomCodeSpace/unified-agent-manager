/** Scrolls `el` back to `top` while its content grows in over the next frames (diff slices, a late image), until it holds or the reader scrolls. */
export function restoreScroll(el: HTMLElement, top: number): () => void {
  let frame = 0,
    tries = 0,
    last = -1;
  const apply = () => {
    if (last >= 0 && el.scrollTop !== last) return;
    el.scrollTop = top;
    last = el.scrollTop;
    if (last < top && tries++ < 30) frame = requestAnimationFrame(apply);
  };
  apply();
  return () => cancelAnimationFrame(frame);
}
