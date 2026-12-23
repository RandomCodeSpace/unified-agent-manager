/** The first sentence of a help text, which stays in sight; the rest is behind its help tip. */
export function firstSentence(text: string): string {
  const end = /[.!?](?=\s+[A-Z"“])/.exec(text);
  return end ? text.slice(0, end.index + 1) : text;
}
