// States that no role, aria value or word carries. There is no style sheet in this environment, so they can be read only
// from the classes: here, in one place, and a test names the state.

/** Out of reach of the pointer, the keys and a screen reader: a window over it takes the page behind it away. The queries of the library do not look at `inert`. */
export const isBehind = (el: Element) => !!el.closest('[inert], [aria-hidden="true"]');

/** Whether the words are on the screen; the others are only for a screen reader. */
export const isShown = (el: Element) => !el.closest('.sr-only');

const RED = /^(\[&_svg\]:)?(text-error|bg-error|bg-destructive)/;
/** A destructive button in its confirm step. */
export const isRed = (el: Element) => {
  const { variant, tone } = (el as HTMLElement).dataset;
  return variant === 'danger' || tone === 'danger' || el.className.split(/\s+/).some((c) => RED.test(c));
};

/** A button with a fill of its own at rest. */
export const isFilled = (el: Element) =>
  ['primary', 'secondary', 'danger'].includes((el as HTMLElement).dataset.variant ?? '') ||
  el.className.split(/\s+/).some((c) => c.startsWith('bg-'));

/** The colour of a word that says a state: `info`, `attention`, `success`, `warning`, `danger` or `neutral`. */
export const toneOf = (el: Element) => (el as HTMLElement).dataset.tone;
/** A word in a box of its own, not coloured text alone. */
export const isTag = (el: Element) => el.classList.contains('nd-tag');

/** The weight of a button: the one to press, a wider grant, or any other. */
export const weightOf = (el: Element) => {
  const { variant, tone } = (el as HTMLElement).dataset;
  return variant === 'primary' ? 'primary' : tone === 'warning' ? 'warning' : 'neutral';
};

/** How heavy a Thread's row is: `strong` waits on the owner or is new, else `plain`. */
export const rowWeight = (box: Element) => (box.hasAttribute('data-strong') ? 'strong' : 'plain');
/** The row of the open Thread: it has the selected surface. */
export const isChosen = (box: Element) => box.hasAttribute('data-current');
/** How many lines the row of a Thread has. */
export const lineCount = (row: Element) => Number((row as HTMLElement).dataset.lines ?? 1);

/** The two lines of a row, in the order they stand: its title, then what stands under it. */
export const rowLines = (box: Element) =>
  [...box.querySelectorAll('.nd-row-title, .nd-row-detail')].map((part) => part.textContent);

/** The words of two elements that meet without a space in the name `el` takes from its contents: "Stopped|3". */
export function joinedWords(el: Element): string[] {
  const texts: string[] = [];
  const read = (node: Node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) texts.push(child.textContent ?? '');
      else if (child instanceof Element && child.getAttribute('aria-hidden') !== 'true') read(child);
    }
  };
  read(el);
  const words = texts.filter(Boolean);
  return words.flatMap((text, i) =>
    i && /[\p{L}\p{N}]$/u.test(words[i - 1]) && /^[\p{L}\p{N}]/u.test(text)
      ? [`${words[i - 1].trim().split(' ').at(-1)}|${text.trim().split(' ')[0]}`]
      : [],
  );
}

/** What is on the screen, and not in a list or a thread that stays ready behind another one. */
export const onScreen = (selector: string, root: ParentNode = document) =>
  [...root.querySelectorAll<HTMLElement>(selector)].filter(
    (el) => !el.closest('[class~="[content-visibility:hidden]"]'),
  );
