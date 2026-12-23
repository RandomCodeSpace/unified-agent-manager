// Text the owner selected in a reply, as the message box takes it (components/QuoteBar.tsx).

/** An aside question has a limit of 16 KiB (lib/aside.ts): at most this many characters of it are the quote. */
const ASIDE_CHARS = 4000;

/** `text` as a Markdown quote. */
const quoted = (text: string) =>
  text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => (line.trim() ? `> ${line.trimEnd()}` : '>'))
    .join('\n');

const after = (before: string, quote: string) => `${before.trim() ? `${before.trimEnd()}\n\n` : ''}${quote}\n\n`;

/** The draft with the quote after it, and room to go on. */
export const withQuote = (draft: string, text: string) => after(draft, quoted(text));

/** A side question about the text; one that is being typed takes it too. */
export function asideWith(command: string, draft: string, text: string): string {
  const quote = quoted(text.length > ASIDE_CHARS ? `${text.slice(0, ASIDE_CHARS)}…` : text);
  return draft.startsWith(`/${command} `) ? after(draft, quote) : `/${command} ${quote}\n\n`;
}
