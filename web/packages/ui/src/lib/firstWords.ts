import { stripInlineMarkdown } from './words';

/** The first words of a reply as one plain line: a heading, a list and a picture say their words alone. */
export function firstWords(reply: string): string {
  const words = reply
    .replace(/^\s*(```|~~~)[\s\S]*?(\n\s*\1|$)/gm, ' ')
    .replace(/!\[([^\]\n]*)\]\([^()\n]*\)/g, '$1')
    .split('\n')
    .map((line) => stripInlineMarkdown(line.replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/, '').trim()))
    .filter((line) => line && !/^[-|:=*_\s]+$/.test(line));
  return words.join(' ').slice(0, 300);
}
