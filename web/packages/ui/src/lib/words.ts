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

// Do not turn a path, identifier, hostname, email or CLI invocation into a logo.
export const UAM_NAME =
  /(?<![\p{L}\p{M}\p{N}_./~@#$=\\-])(UAM|uam(?![ \t]+(?:--?\w|(?:web|version|help|source)\b)))(?![\p{L}\p{M}\p{N}_/@=\\-]|\.[\p{L}\p{N}_]|:[\w/])/u;
