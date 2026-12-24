// The tokens in a text that is about to go to an agent (Settings, "Warn before you send a token"). Only known forms,
// never a guess by how random a word looks. The check runs in this browser: what it finds goes nowhere.

/** One token in a text: what it is, and where. */
export interface FoundToken {
  name: string;
  start: number;
  end: number;
}

/** What people write where a token would be: `xxxxx`, `your-token`, AWS's `AKIAIOSFODNN7EXAMPLE`. */
const STANDS_FOR_TOKEN = /(.)\1{4}|example|your|token|redacted|placeholder/i;
/** The start is enough to see it. In the 500 characters of some tokens such a word can be there by chance. */
const standsForToken = (token: string) => STANDS_FOR_TOKEN.test(token.slice(0, 50));

/**
 * Each form as its provider documents it, or as its keys look where no document says it (Google's `AQ.`, OpenAI,
 * Anthropic). Group 1, if a form has one, is what comes before the token. Where two forms match at one place, the first
 * one here names it.
 */
const FORMS: { name: string; form: RegExp; notOne?: (token: string) => boolean }[] = [
  {
    // docs.gitlab.com/security/tokens, "Token prefixes"; the service removes them from logs (gitlab_client.go).
    // After a dot comes the check part of a routable token, or the next part of a stateless one.
    name: 'GitLab token',
    form: /\b(?:gl(?:pat|ptt|dt|rtr?|cbt|jsrt|imt|agent|oas|soat|ffct|ft|wt|hcat)-[\w-]{20,}(?:(?:\.[0-9a-z]{2})?\.[\w-]{9,})*|GR1348941[\w-]{20,})/g,
  },
  {
    // An app's token (ghs_) is a JWT of about 520 characters since 2026.
    name: 'GitHub token',
    form: /\b(?:gh[opru]_[A-Za-z0-9]{36,}|ghs_[\w-]{36,}(?:\.[\w-]{9,})*|github_pat_[A-Za-z0-9]{22}_[A-Za-z0-9]{59}\b)/g,
  },
  { name: 'AWS access key ID', form: /\bA[KS]IA[A-Z0-9]{16}\b/g },
  { name: 'Google API key', form: /\b(?:AIza[\w-]{35}(?![\w-])|AQ\.Ab[\w-]{40,})/g },
  { name: 'Slack token', form: /\b(?:xoxe\.)?(?:xox[abeoprs]|xapp-\d|xwfp)-[\w-]{20,}/g },
  { name: 'npm token', form: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { name: 'Anthropic key', form: /\bsk-ant-[a-z]+\d\d-[\w-]{40,}/g },
  {
    name: 'OpenAI key',
    form: /\bsk-(?:(?:proj|svcacct|admin)-[\w-]{40,}|[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20})/g,
  },
  {
    // A whole PEM block, also with its line ends written as \n. One without a line of base64 stands for a key.
    name: 'Private key',
    form: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[^-]*(?:-(?!----)[^-]*)*-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----/g,
    notOne: (key) => /^(?:(.)\1*)?$/.test(/[A-Za-z0-9+/]{40,}/.exec(key)?.[0] ?? ''),
  },
  {
    // The part between ":" and "@". Quotes, brackets, "," and ";" end it: they hold a placeholder, or the address ends
    // there. An image's digest follows its version after "@" too (docker://alpine:3.19@sha256:…).
    name: 'URL password',
    form: /(\w:\/\/[^\s/?#@:,;()<>"'`{}[\]|\\^]*:)[^\s/?#@,;()<>"'`{}[\]|\\^]+(?=@(?!sha\d+:))/g,
    notOne: (password) =>
      /redacted|example|placeholder|^(?:(.)\1*|\$\w+|your[-_].*|pass(?:word|wd)?|pwd|secret|token)$/i.test(password),
  },
];

/** The tokens in `text`, in its order; none is inside another. */
export function findTokens(text: string): FoundToken[] {
  const all: FoundToken[] = [];
  for (const { name, form, notOne = standsForToken } of FORMS)
    for (const match of text.matchAll(form)) {
      const start = match.index + (match[1] ?? '').length;
      const end = match.index + match[0].length;
      if (!notOne(text.slice(start, end))) all.push({ name, start, end });
    }
  let last = 0;
  return all
    .sort((a, b) => a.start - b.start)
    .filter(({ start, end }) => {
      const free = start >= last;
      if (free) last = end;
      return free;
    });
}

/** What was found, in words: "GitLab token and npm token"; '' for nothing. */
export const tokenNames = (tokens: readonly FoundToken[]): string =>
  [...new Set(tokens.map((t) => t.name))].join(' and ');

/** `text` with each token's name in brackets in its place, and where `caret` is then. */
export function takeOut(text: string, caret: number): { text: string; caret: number } {
  let out = '';
  let at = 0;
  let moved = caret;
  for (const { name, start, end } of findTokens(text)) {
    out += `${text.slice(at, start)}[${name}]`;
    at = end;
    if (caret > start) moved = out.length + Math.max(0, caret - end);
  }
  return { text: out + text.slice(at), caret: moved };
}
