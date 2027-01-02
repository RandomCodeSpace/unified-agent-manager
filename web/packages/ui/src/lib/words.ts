// Words that Home and the Threads share, apart from the views they came from: Home loads none of those.

/** A GitLab status in words: "waiting_for_resource" reads "Waiting for resource". */
export function statusLabel(status: string) {
  if (status === 'opened') return 'Open';
  const label = status.replaceAll('_', ' ');
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** Strips common inline Markdown (`code`, **bold**, __bold__, [text](url)) to plain text for previews. */
export function stripInlineMarkdown(text: string): string {
  return text
    .replace(/\[([^[\]\n]+)\]\([^()\n]+\)/g, '$1')
    .replace(
      /`([^`\n]+)`|\*\*([^*\n]+)\*\*|(?<!\w)__([^_\n]+)__(?!\w)/g,
      (_, code: string | undefined, bold: string | undefined, under: string | undefined) => code ?? bold ?? under ?? '',
    );
}

/** A line of a Markdown text that has no words: a rule, the frame of a code block or of a table. */
const FRAME = /^\s*(?:```.*|[-*_|: ]{3,})$/;

/** A Markdown text as plain words in one paragraph: "## Findings" and its list are "Findings: 12 images have no alt". */
export function plainText(text: string): string {
  const lines = text.split('\n').map((line) => {
    if (FRAME.test(line)) return '';
    const heading = /^\s*#{1,6}\s/.test(line);
    const bare = line.replace(/^\s*(?:#{1,6}|>|[-*+]|\d+[.)])\s+/, '').replace(/\s*\|\s*/g, ' ');
    const words = stripInlineMarkdown(bare).trim();
    return heading && /[\p{L}\p{N})]$/u.test(words) ? `${words}:` : words;
  });
  return lines.filter(Boolean).join(' ');
}

// Do not turn a path, identifier, hostname, email or CLI invocation into a logo.
export const UAM_NAME =
  /(?<![\p{L}\p{M}\p{N}_./~@#$=\\-])(UAM|uam(?![ \t]+(?:--?\w|(?:web|version|help|source)\b)))(?![\p{L}\p{M}\p{N}_/@=\\-]|\.[\p{L}\p{N}_]|:[\w/])/u;
