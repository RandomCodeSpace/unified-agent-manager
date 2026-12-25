import type { Item } from '../api';
import { decodePath } from './filePaths.ts';
import { readableInput, toolKind } from './transcript.ts';

// GitLab items a turn touched (DESIGN.md GitLab from the conversation): GitLab
// links on the Thread's own project, the merge requests, issues, epics,
// pipelines and jobs its `glab` commands name or print, the merge request a
// `git push` announces, and the pipeline of the Thread's own commit. Text in,
// references out; the service reads their state.

export type GitLabKind = 'mr' | 'issue' | 'epic' | 'pipeline' | 'job';
/**
 * `group` is an epic's group when it is not the project's parent group, `project` the item's project when it is not the
 * Thread's, and `url` its address as written when that has a port the project's address does not have.
 */
export interface GitLabRef {
  kind: GitLabKind;
  id: number;
  group?: string;
  project?: string;
  url?: string;
}
/** `web_url` is the project's web address (scheme, host, port, sub-path and `path`); without it, https on `host`. */
export interface GitLabOrigin {
  host: string;
  path: string;
  web_url?: string;
}
/** The Thread's own tracked commit and its pipeline (the service's receipt). */
export interface GitLabOwnPipeline {
  sha: string;
  pipelineId: number;
}

/** The most items one turn lists. */
export const MAX_TURN_REFS = 20;
/** How much of one call's output is searched. */
const OUTPUT_LIMIT = 64 << 10;

/** The service's reference for an item: `mr:2`, `epic:3:group/sub`. */
export const refKey = (r: GitLabRef) => [r.kind, r.id, r.group ?? r.project].filter(Boolean).join(':');
export const sameRef = (a?: GitLabRef | null, b?: GitLabRef | null) => !!a && !!b && refKey(a) === refKey(b);

/** A service reference back to a ref; undefined for anything else. */
export function parseRefKey(key: string): GitLabRef | undefined {
  const m = /^(mr|issue|epic|pipeline|job):([1-9]\d*)(?::(.+))?$/.exec(key);
  if (!m || (m[3] && m[1] !== 'epic')) return undefined;
  return { kind: m[1] as GitLabKind, id: Number(m[2]), ...(m[3] ? { group: m[3] } : {}) };
}

/** How GitLab writes the item: !2, #14, &3, group/other!2; a pipeline or job by its ID. */
export function refText(r: GitLabRef): string {
  const sigil = r.kind === 'mr' ? '!' : r.kind === 'epic' ? '&' : '#';
  return `${r.project ?? ''}${sigil}${r.id}`;
}

const parentGroup = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const lower = (s: string) => s.toLowerCase();
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

function epic(id: number, group: string, origin: GitLabOrigin): GitLabRef | null {
  if (!group || !lower(origin.path).startsWith(`${lower(group)}/`)) return null;
  return lower(group) === lower(parentGroup(origin.path)) ? { kind: 'epic', id } : { kind: 'epic', id, group };
}

/** The GitLab site the project is on: its web address without the project's path. */
const siteUrl = (origin: GitLabOrigin) => gitLabProjectUrl(origin).slice(0, -(origin.path.length + 1));

/**
 * An address's path on the project's GitLab site (its web address' host, port and sub-path; `http` and `https` are one
 * site), its trailing slashes dropped; null for any other site. The project itself is also known by the remote's host,
 * at any port: before GitLab gave its web address, that has the port only when the remote is a web address.
 */
function sitePath(url: URL, origin: GitLabOrigin): string | null {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const path = decodePath(url.pathname).replace(/\/+$/, '');
  const site = new URL(siteUrl(origin));
  if (lower(url.host) === lower(site.host)) {
    const prefix = decodePath(site.pathname).replace(/\/+$/, '');
    return !prefix || lower(path).startsWith(`${lower(prefix)}/`) ? path.slice(prefix.length) : null;
  }
  return lower(url.hostname) === lower(origin.host) && lower(`${path}/`).startsWith(`/${lower(origin.path)}/`)
    ? path
    : null;
}

function webUrl(href: string): URL | null {
  try {
    return new URL(href);
  } catch {
    return null;
  }
}

/** Whether an address is on the GitLab of the Thread's project. */
export function isGitLabUrl(href: string, origin: GitLabOrigin): boolean {
  const url = webUrl(href);
  return !!url && sitePath(url, origin) !== null;
}

/** An item's page. Addresses from before GitLab 12 have no "-", and GitLab still leads them on. */
const ITEM_PAGE =
  /^\/([^/]+(?:\/[^/]+)+?)\/(?:-\/)?(merge_requests|issues(?:\/incident)?|work_items|pipelines|jobs)\/([1-9]\d*)$/;

/** A GitLab URL of an item of the project's GitLab (an epic: of one of the project's groups). */
export function parseGitLabUrl(href: string, origin: GitLabOrigin): GitLabRef | null {
  const url = webUrl(href);
  const path = url && sitePath(url, origin);
  if (!url || !path) return null;
  const group = /^\/groups\/(.+?)\/-\/(?:epics|work_items)\/(\d+)$/.exec(path);
  if (group) return epic(Number(group[2]), group[1], origin);
  const m = path.startsWith('/groups/') ? null : ITEM_PAGE.exec(path);
  if (!m) return null;
  const id = Number(m[3]);
  if (!Number.isSafeInteger(id)) return null;
  const kind: GitLabKind =
    m[2] === 'merge_requests' ? 'mr' : m[2] === 'pipelines' ? 'pipeline' : m[2] === 'jobs' ? 'job' : 'issue';
  if (lower(m[1]) !== lower(origin.path)) return { kind, id, project: m[1] };
  const elsewhere = url.port && lower(url.host) !== lower(gitLabWebHost(origin));
  return { kind, id, ...(elsewhere && { url: href }) };
}

const URL_RE = /https?:\/\/[^\s<>"'`)\]*|]+/g;

function urlRefs(text: string, origin: GitLabOrigin): GitLabRef[] {
  const out: GitLabRef[] = [];
  for (const m of text.slice(0, OUTPUT_LIMIT).matchAll(URL_RE)) {
    const r = parseGitLabUrl(m[0].replace(/[.,;:!?]+$/, ''), origin);
    if (r && !r.project) out.push(r);
  }
  return out;
}

/** The words of one simple command, after an `rtk` or `rtk proxy` prefix. */
function commands(script: string): string[][] {
  return script
    .split(/\n|&&|\|\||[;|]/)
    .map((part) => {
      const words = part
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .map((w) => w.replace(/^(['"])(.*)\1$/, '$2'));
      let i = 0;
      if (words[i] === 'rtk') i++;
      if (words[i] === 'proxy') i++;
      return words.slice(i);
    })
    .filter((words) => words.length > 0);
}

interface Glab {
  sub: string;
  verb: string;
  args: string[];
}

/** A `glab` call on the Thread's own project; another `-R` project is not this Thread's. */
function glabCall(words: string[], origin: GitLabOrigin): Glab | null {
  if (words[0] !== 'glab') return null;
  const rest: string[] = [];
  let repo = '';
  for (let i = 1; i < words.length; i++) {
    const w = words[i];
    if (w === '-R' || w === '--repo') repo = words[++i] ?? '';
    else if (w.startsWith('--repo=')) repo = w.slice(7);
    else if (/^-R./.test(w)) repo = w.slice(2);
    else rest.push(w);
  }
  if (repo && lower(repo.replace(/^https?:\/\/[^/]+\//, '').replace(/\.git$/, '')) !== lower(origin.path)) return null;
  return rest.length ? { sub: rest[0], verb: rest[1] ?? '', args: rest.slice(2) } : null;
}

/** Flags whose next word is a value, not an item. */
const VALUE_FLAGS = new Set([
  '-P',
  '--per-page',
  '-p',
  '--page',
  '--pipeline-id',
  '-b',
  '--branch',
  '-t',
  '--type',
  '--state',
  '-F',
  '--output',
  '--after',
  '-g',
  '--group',
  '-m',
  '--message',
  '--title',
  '-d',
  '--description',
  '-l',
  '--label',
  '-a',
  '--assignee',
  '--jq',
]);

function firstNumber(args: string[]): number | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (VALUE_FLAGS.has(a)) {
      i++;
      continue;
    }
    if (a.startsWith('-')) continue;
    const m = /^[!#]?([1-9]\d*)$/.exec(a);
    return m ? Number(m[1]) : undefined;
  }
  return undefined;
}

function flagNumber(args: string[], names: string[]): number | undefined {
  for (let i = 0; i < args.length; i++) {
    for (const name of names) {
      const value =
        args[i] === name ? args[i + 1] : args[i].startsWith(`${name}=`) ? args[i].slice(name.length + 1) : undefined;
      if (value && /^[1-9]\d*$/.test(value)) return Number(value);
    }
  }
  return undefined;
}

function commandRefs(call: Glab): GitLabRef[] {
  const out: GitLabRef[] = [];
  const list = call.verb === 'list' || call.verb === 'ls';
  if ((call.sub === 'mr' || call.sub === 'issue' || call.sub === 'incident' || call.sub === 'work-items') && !list) {
    const id = firstNumber(call.args);
    // A group's work item (`-g`) is not one of this project's.
    const grouped = call.args.some((a) => a === '-g' || a === '--group' || a.startsWith('--group='));
    if (id && !(call.sub === 'work-items' && grouped)) out.push({ kind: call.sub === 'mr' ? 'mr' : 'issue', id });
  }
  if (call.sub === 'ci') {
    const pipeline = flagNumber(call.args, ['-p', '--pipeline-id']);
    if (pipeline) out.push({ kind: 'pipeline', id: pipeline });
    if (call.verb === 'trace' || call.verb === 'retry') {
      const job = firstNumber(call.args);
      if (job) out.push({ kind: 'job', id: job });
    }
  }
  return out;
}

function outputRefs(call: Glab, output: string, origin: GitLabOrigin): GitLabRef[] {
  const text = output.slice(0, OUTPUT_LIMIT);
  const out: GitLabRef[] = [];
  const project = `(?:${escape(origin.path)})?`;
  const short = (sigil: string) => new RegExp(`(?:^|[\\s(\\[,])${project}${escape(sigil)}([1-9]\\d*)\\b`, 'g');
  const numbered = (kind: GitLabKind) => {
    for (const m of text.matchAll(/^number:\s+([1-9]\d*)\s*$/gm)) out.push({ kind, id: Number(m[1]) });
  };
  if (call.sub === 'mr') {
    for (const m of text.matchAll(short('!'))) out.push({ kind: 'mr', id: Number(m[1]) });
    numbered('mr');
  } else if (call.sub === 'issue' || call.sub === 'incident' || call.sub === 'work-items') {
    for (const m of text.matchAll(short('#'))) out.push({ kind: 'issue', id: Number(m[1]) });
    for (const m of text.matchAll(short('&'))) out.push({ kind: 'epic', id: Number(m[1]) });
    numbered('issue');
  } else if (call.sub === 'ci') {
    // "#2936820380" is a pipeline; "(#6)" is its per-project IID, not an ID.
    for (const m of text.matchAll(/(?:^|[^(\w#])#([1-9]\d*)\b/gm)) out.push({ kind: 'pipeline', id: Number(m[1]) });
    if (/^# Pipeline:/m.test(text))
      for (const m of text.matchAll(/^id:\s+([1-9]\d*)\s*$/gm)) out.push({ kind: 'pipeline', id: Number(m[1]) });
  }
  return [...urlRefs(text, origin), ...out];
}

/** A short or full SHA the Thread's own commit starts with, in a `git commit` or `git push` result. */
function namesCommit(output: string, sha: string): boolean {
  for (const m of output.slice(0, OUTPUT_LIMIT).matchAll(/\b[0-9a-f]{7,64}\b/g)) if (sha.startsWith(m[0])) return true;
  return false;
}

/** A command call's script: its input, or in the compact view the argument it shows. */
function script(item: Item): string {
  const t = item.tool;
  if (item.kind !== 'tool' || !t || toolKind(t.name) !== 'command') return '';
  return t.input ? readableInput(t.name, t.input).text : (t.display_arg ?? '');
}

const gitWrite = (words: string[]) => words[0] === 'git' && (words[1] === 'push' || words[1] === 'commit');

/**
 * The main agent's items of a turn that can name GitLab items: `glab` calls on the project,
 * `git commit` and `git push` calls, and replies with a link to the GitLab host or a merge request or pipeline in their prose. A call among
 * them whose output the view holds back needs its body read (`needsBody`).
 */
export function gitLabCandidates(items: Item[], origin: GitLabOrigin): Item[] {
  const hosts = [lower(origin.host), lower(new URL(siteUrl(origin)).host)];
  return items.filter(
    (item) =>
      !item.agent_id &&
      ((item.kind === 'assistant' &&
        (hosts.some((host) => lower(item.text ?? '').includes(host)) ||
          proseItems(item.text ?? '', origin).length > 0)) ||
        commands(script(item)).some((words) => gitWrite(words) || !!glabCall(words, origin))),
  );
}

/** A call whose output (or whole input) the compact view holds back. */
export const needsBody = (item: Item) =>
  item.kind === 'tool' &&
  !!item.tool &&
  ((!!item.tool.has_output && item.tool.output === undefined) ||
    (!!item.tool.has_input && item.tool.input === undefined));

/**
 * Every GitLab item the turn touched, in the order it touched them, each once: its main agent's
 * calls first (what each command names, then what it printed), then its replies' links and the merge
 * requests and pipelines their prose names.
 */
export function turnGitLabRefs(items: Item[], origin: GitLabOrigin, own?: GitLabOwnPipeline): GitLabRef[] {
  const found: GitLabRef[] = [];
  const replies: string[] = [];
  for (const item of items) {
    if (item.agent_id) continue;
    if (item.kind === 'assistant' && item.text) replies.push(item.text);
    const t = item.tool;
    if (!t) continue;
    const output = t.output ?? '';
    for (const words of commands(script(item))) {
      const call = glabCall(words, origin);
      if (call) {
        found.push(...commandRefs(call), ...outputRefs(call, output, origin));
        continue;
      }
      if (!gitWrite(words)) continue;
      if (words[1] === 'push') found.push(...urlRefs(output, origin));
      if (own && t.status === 'completed' && namesCommit(output, own.sha))
        found.push({ kind: 'pipeline', id: own.pipelineId });
    }
  }
  // A reply's links first, then what its prose names.
  for (const text of replies) found.push(...urlRefs(text, origin), ...proseItems(text, origin));
  const seen = new Set<string>();
  return found
    .filter((r) => {
      const key = refKey(r);
      if (seen.has(key) || !Number.isSafeInteger(r.id)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, MAX_TURN_REFS);
}

/**
 * A GitLab Markdown body for the shared renderer. Project uploads (`/uploads/…`) are relative to
 * the project in GitLab: they become addresses there; an image from the GitLab host loads at once.
 */
export function gitLabMarkdown(text: string, origin?: GitLabOrigin): string {
  if (!origin) return text;
  return text.replace(/(\]\(\s*<?|^ {0,3}\[[^\]\n]+\]:\s*<?)\/uploads\//gm, `$1${gitLabProjectUrl(origin)}/uploads/`);
}

/** A GitLab item's address, in the Thread's project when it names no other (an epic in its parent group). */
export function gitLabUrl(r: GitLabRef, origin: GitLabOrigin): string {
  if (r.url) return r.url;
  if (r.kind === 'epic') return `${siteUrl(origin)}/groups/${r.group ?? parentGroup(origin.path)}/-/epics/${r.id}`;
  const path = { mr: 'merge_requests', issue: 'issues', pipeline: 'pipelines', job: 'jobs' }[r.kind];
  const project = r.project ? `${siteUrl(origin)}/${segments(r.project)}` : gitLabProjectUrl(origin);
  return `${project}/-/${path}/${r.id}`;
}

const segments = (s: string) => s.split('/').map(encodeURIComponent).join('/');
/** The Thread's GitLab project, and its places that are not items: a branch, a compare of two branches, a commit. */
export const gitLabProjectUrl = (origin: GitLabOrigin) => origin.web_url ?? `https://${origin.host}/${origin.path}`;
/** The host (and port) the project's web pages are on. */
export const gitLabWebHost = (origin: GitLabOrigin) => new URL(gitLabProjectUrl(origin)).host;
export const gitLabTreeUrl = (origin: GitLabOrigin, branch: string) =>
  `${gitLabProjectUrl(origin)}/-/tree/${segments(branch)}`;
export const gitLabCompareUrl = (origin: GitLabOrigin, target: string, source: string) =>
  `${gitLabProjectUrl(origin)}/-/compare/${segments(target)}...${segments(source)}`;
export const gitLabCommitUrl = (origin: GitLabOrigin, sha: string) =>
  `${gitLabProjectUrl(origin)}/-/commit/${encodeURIComponent(sha)}`;

/** How a reply names the item when it gave only its address: "MR !72", "Pipeline #2283401", "Issue group/other#14"; `inline`, inside a sentence, "pipeline #2283401". */
export function gitLabWords(r: GitLabRef, inline = false): string {
  const noun = { mr: 'MR', issue: 'Issue', epic: 'Epic', pipeline: 'Pipeline', job: 'Job' }[r.kind];
  return `${inline && r.kind !== 'mr' ? noun.toLowerCase() : noun} ${refText(r)}`;
}

/** A kind's noun closing the text before a bare address ("the job <address>"), and the kind each names. */
const NOUN = /\b(MR|merge request|pipeline|issue|job|epic) $/i;
const NOUN_KIND: Record<string, GitLabKind> = {
  mr: 'mr',
  'merge request': 'mr',
  pipeline: 'pipeline',
  issue: 'issue',
  job: 'job',
  epic: 'epic',
};

// "MR !72", "merge request !72", a bare "!72", "pipeline #2283401" or "pipeline 2283401", "issue #14" and
// "job #501" in prose. An issue and a job need their noun: a bare "#14" is Markdown's and GitHub's too.
const TEXT_REF =
  /\b(?:MR|merge request) ?!(\d+)\b|(?<![\w!&#/])!(\d+)\b|\bpipeline #?(\d+)\b|\bissue #(\d+)\b|\bjob #(\d+)\b/gi;
/** The kind each of TEXT_REF's groups names. */
const TEXT_KINDS: GitLabKind[] = ['mr', 'mr', 'pipeline', 'issue', 'job'];
/** A project's path, and an item's full name: "group/proj!72", "group/sub/proj#14". */
const PROJECT = '[\\w.-]+(?:\\/[\\w.-]+)+';
const FULL_REF = `(${PROJECT})([!#])([1-9]\\d*)\\b`;
const WHOLE_FULL_REF = new RegExp(`^${FULL_REF}$`);

interface MdNode {
  type: string;
  value?: string;
  url?: string;
  children?: MdNode[];
}

/** Marked text inside a sentence. */
const INLINE = new Set(['emphasis', 'strong', 'delete']);

const WHOLE_REF = new RegExp(`^(?:${TEXT_REF.source})$`, 'i');

function textRef(m: RegExpMatchArray): GitLabRef | null {
  const group = TEXT_KINDS.findIndex((_, i) => m[i + 1] !== undefined);
  if (group < 0) return null;
  const id = Number(m[group + 1]);
  return Number.isSafeInteger(id) && id > 0 ? { kind: TEXT_KINDS[group], id } : null;
}

/** The item a full name names. "group/other#14" can be GitHub's too: it is GitLab's when it has the first group of the Thread's project. */
function fullRef(path: string, sigil: string, number: string, origin: GitLabOrigin): GitLabRef | null {
  const id = Number(number);
  if (!Number.isSafeInteger(id)) return null;
  const kind = sigil === '!' ? 'mr' : 'issue';
  if (lower(path) === lower(origin.path)) return { kind, id };
  const top = (p: string) => lower(p.split('/')[0]);
  return kind === 'mr' || top(path) === top(origin.path) ? { kind, id, project: path } : null;
}

/**
 * TEXT_REF, then an item's full name, the Thread's project's exact path as a whole word ("group/proj", not
 * "group/proj2" or "x/group/proj"), a full commit SHA, and a short one after "commit".
 * Groups: 1-5 items (TEXT_KINDS), 6-8 a full name (FULL_REF), 9 the project, 10 and 11 a commit.
 */
function proseRefs(origin: GitLabOrigin) {
  const path = escape(origin.path);
  return new RegExp(
    `${TEXT_REF.source}|(?<![\\w./@-])${FULL_REF}|(?<![\\w./@-])(${path})(?![\\w/!-]|\\.\\w)|\\b([0-9a-f]{40})\\b|\\bcommit ([0-9a-f]{7,12})\\b`,
    'gi',
  );
}

/** Each full name in a text: its project, then its sigil and number. */
const FULL_NAME = new RegExp(`(?<![\\w./-])(${PROJECT})([!#]\\d+)\\b`, 'g');
/** How much of the text on each side of a number says whose it is. */
const CONTEXT = 300;
/** Where a list item, a table cell or a paragraph ends in Markdown source, and a sentence in text. */
const BLOCK_END = /\n\s*(?:\n|[-*+|#>]|\d+[.)]\s)|\|/;
const SENTENCE_END = /[.!?]\s/;
/** Paths that are a branch, a folder, a file or words ("feat/login", "src/app", "a/list.ts", "CI/CD") and no project. */
const NO_PROJECT =
  /^(?:feat|feature|fix|bugfix|hotfix|chore|refactor|release|origin|src|lib|app|web|cmd|pkg|internal|packages|docs|tests?|scripts)\/|\.[a-z]{1,4}$|^[A-Z]+(?:\/[A-Z]+)+$/;
/** Other items named with this one: "issue #56, issue #57 and" before it, "and issue #58" after it. */
const ITEM = '(?:(?:MRs?|merge requests?|pipelines?|issues?|jobs?) ?)?[!#]?\\d+';
const ITEMS_BEFORE = new RegExp(`(?:\\b${ITEM}(?:,| and| or| &)+ ?)+$`, 'i');
const ITEMS_AFTER = `^(?:(?:,| and| or| &)+ ?${ITEM}\\b)*`;
const OF_PROJECT = `(?:in|of) (?:the )?(?:(?:project|repo|repository) )?(${PROJECT})`;
/** Where a text says the project of a number: "group/other: issue #57", "issue #57 (group/other)", "issue #57 is open in group/other", "In group/other, issue #57". */
const PROJECT_BEFORE = [
  new RegExp(`(?:^|[\\s(])(${PROJECT})(?:['’]s)?[ :,(–—-]*(?:has )?$`),
  new RegExp(`^\\s*${OF_PROJECT}(?![\\w/#!])`, 'i'),
];
const PROJECT_AFTER = [
  new RegExp(`${ITEMS_AFTER} ?\\((${PROJECT})\\)`, 'i'),
  new RegExp(`${ITEMS_AFTER} \\(?(?:(?:is|was) \\w+ )?${OF_PROJECT}(?![\\w/#!])`, 'i'),
];

/** A web address as what it names: "group/other#57", "group/other"; `words` for any other. */
function addressWords(href: string, words: string, origin: GitLabOrigin): string {
  const ref = parseGitLabUrl(href, origin);
  if (ref) return refText(ref.project || ref.kind === 'epic' ? ref : { ...ref, project: origin.path });
  const url = webUrl(href);
  const path = url && (sitePath(url, origin) ?? (lower(url.hostname) === 'github.com' ? url.pathname : null));
  const m = path && /^\/([^/]+(?:\/[^/]+)+?)(?:(?:\/-)?\/(issues|pull|pulls)\/(\d+))?(?:\/-\/.*)?$/.exec(path);
  return m ? m[1] + (m[3] ? `#${m[3]}` : '') : words;
}

/**
 * Whether the text around a number (`before` and `after` it, in one block) says that it is of another project: it has
 * the same number with that project's name or address, or the number's own sentence names the project. Then the number
 * is no item of the Thread's project.
 */
function ofAnother(before: string, after: string, name: string, origin: GitLabOrigin): boolean {
  const own = (path: string) => lower(path) === lower(origin.path);
  before = before.slice(-CONTEXT);
  after = after.slice(0, CONTEXT);
  // "pipeline 5" is "#5"; the digits at the end of a commit's SHA are no number.
  const number = /(?<!\w)[!#]?\d+$/.exec(name)?.[0].replace(/^\d/, '#$&');
  const same = [...`${before} ${after}`.matchAll(FULL_NAME)].filter((m) => m[2] === number);
  if (same.length) return !same.some((m) => own(m[1]));
  before = before.split(SENTENCE_END).at(-1)!.replace(ITEMS_BEFORE, '');
  after = after.split(SENTENCE_END)[0];
  for (const [text, patterns] of [
    [before, PROJECT_BEFORE],
    [after, PROJECT_AFTER],
  ] as const)
    for (const pattern of patterns) {
      const path = pattern.exec(text)?.[1].replace(/\.$/, '');
      if (path && (own(path) || !NO_PROJECT.test(path))) return !own(path);
    }
  return false;
}

const CODE = /```[\s\S]*?(?:```|$)|`[^`\n]*`/g;
/** What Markdown source has around a name: a link or an address, or the marks of code and bold text. */
const MARKDOWN = /\[([^\]\n]*)\]\(([^)\s]+)\)|https?:\/\/[^\s<>"'`)\]*|]+|[*`]+/g;

/** The merge requests and pipelines of the Thread's project that a reply names in its prose, its code left out. */
function proseItems(text: string, origin: GitLabOrigin): GitLabRef[] {
  const out: GitLabRef[] = [];
  const source = text.slice(0, OUTPUT_LIMIT);
  const prose = source.replace(CODE, (code) => ' '.repeat(code.length));
  const words = (part: string) =>
    part.replace(MARKDOWN, (all, label?: string, href?: string) =>
      /^[*`]/.test(all) ? '' : addressWords(href ?? all, label ?? ' ', origin),
    );
  for (const m of prose.matchAll(proseRefs(origin))) {
    if (m[6]) {
      const r = fullRef(m[6], m[7], m[8], origin);
      if (r?.kind === 'mr' && !r.project) out.push(r);
      continue;
    }
    const r = textRef(m);
    if (!r || (r.kind !== 'mr' && r.kind !== 'pipeline')) continue;
    const end = m.index + m[0].length;
    const before = source
      .slice(Math.max(0, m.index - CONTEXT), m.index)
      .split(BLOCK_END)
      .at(-1)!;
    const after = source.slice(end, end + CONTEXT).split(BLOCK_END)[0];
    if (!ofAnother(words(before), words(after), m[0], origin)) out.push(r);
  }
  return out;
}

/**
 * A remark plugin: merge requests and pipelines a reply names in its text link to the Thread's
 * GitLab project, as do the issues and jobs it names with their noun, the project's exact path and its commits, unless the text says that they
 * are another project's (`ofAnother`). An item's full name leads to its own project. Text inside links stays as written, and so
 * does code, but for one that is an item's address or its full name. A name right before a link to the
 * same item that reads as its address or its name ("MR !36: <address>") is left out, so the item
 * shows once. A bare address is named in the reply's own words where it has them ("the job <address>" is
 * "the job #5", never "job Job #5"), else by its kind, capitalised only where a sentence starts.
 */
export function remarkGitLabRefs(origin: GitLabOrigin) {
  const prose = proseRefs(origin);
  const repeats = (link: MdNode | undefined, ref: GitLabRef) => {
    if (link?.type !== 'link' || !sameRef(parseGitLabUrl(link.url ?? '', origin), ref)) return false;
    const label = (link.children ?? [])
      .map((c) => c.value ?? '')
      .join('')
      .trim();
    const named = WHOLE_REF.exec(label);
    return /^https?:\/\//i.test(label) || (!!named && sameRef(textRef(named), ref));
  };
  /** The item a link names by its address alone. */
  const bareRef = (link: MdNode | undefined) =>
    link?.type === 'link' && /^https?:\/\//i.test(link.children?.map((c) => c.value ?? '').join('') ?? '')
      ? parseGitLabUrl(link.url ?? '', origin)
      : null;
  const rename = (link: MdNode, words: string) => {
    link.children = [{ type: 'text', value: words }];
  };
  /** The words of inline content, for `ofAnother`. */
  const wordsOf = (node: MdNode): string => {
    if (node.type === 'break') return '\n';
    const words = node.value ?? (node.children ?? []).map(wordsOf).join('');
    return node.type === 'link' ? addressWords(node.url ?? '', words, origin) : words;
  };
  /** `lead` and `tail` are the words around bold or slanted text. */
  const visit = (node: MdNode, lead = '', tail = '') => {
    if (!node.children || node.type === 'link' || node.type === 'linkReference') return;
    const children = node.children;
    let read: string[] | undefined;
    const around = (i: number): [string, string] => {
      read ??= children.map(wordsOf);
      let [before, after] = ['', ''];
      for (let at = i - 1; at >= 0 && before.length < CONTEXT; at--) before = read[at] + before;
      for (let at = i + 1; at < read.length && after.length < CONTEXT; at++) after += read[at];
      return [lead + before, after + tail];
    };
    node.children = children.flatMap((child, i): MdNode[] => {
      if (child.type === 'inlineCode' && child.value) {
        const named = WHOLE_FULL_REF.exec(child.value);
        const ref = named ? fullRef(named[1], named[2], named[3], origin) : parseGitLabUrl(child.value, origin);
        return ref ? [{ type: 'link', url: named ? gitLabUrl(ref, origin) : child.value, children: [child] }] : [child];
      }
      if (child.type !== 'text' || !child.value) {
        const bare = bareRef(child);
        const prev = children[i - 1];
        const starts = !prev || prev.type === 'break' || (prev.type === 'text' && /[.!?\n]\s*$/.test(prev.value ?? ''));
        if (bare) rename(child, gitLabWords(bare, !starts));
        if (INLINE.has(child.type)) visit(child, ...around(i));
        else visit(child);
        return [child];
      }
      const next = bareRef(children[i + 1]);
      const noun = next ? NOUN.exec(child.value) : null;
      if (next && noun && NOUN_KIND[noun[1].toLowerCase()] === next.kind) {
        rename(children[i + 1], `${noun[1]} ${refText(next)}`);
        child.value = child.value.slice(0, noun.index);
      }
      const value = child.value;
      const out: MdNode[] = [];
      let at = 0;
      for (const m of value.matchAll(prose)) {
        const end = m.index + m[0].length;
        const sha = m[10] ?? m[11];
        if (!m[6] && !m[9]) {
          const [before, after] = around(i);
          if (ofAnother(before + value.slice(0, m.index), value.slice(end) + after, m[0], origin)) continue;
        }
        const place = m[9] ? gitLabProjectUrl(origin) : sha ? gitLabCommitUrl(origin, sha.toLowerCase()) : undefined;
        if (place) {
          out.push(
            { type: 'text', value: value.slice(at, m.index) },
            { type: 'link', url: place, children: [{ type: 'text', value: m[0] }] },
          );
          at = end;
          continue;
        }
        const ref = m[6] ? fullRef(m[6], m[7], m[8], origin) : textRef(m);
        if (!ref) continue;
        if (/^[\s:\u2013\u2014-]*$/.test(value.slice(end)) && repeats(children[i + 1], ref)) {
          if (next) rename(children[i + 1], m[0]);
          out.push({ type: 'text', value: value.slice(at, m.index) });
          at = value.length;
          break;
        }
        out.push(
          { type: 'text', value: value.slice(at, m.index) },
          { type: 'link', url: gitLabUrl(ref, origin), children: [{ type: 'text', value: m[0] }] },
        );
        at = end;
      }
      if (!out.length) return value ? [child] : [];
      out.push({ type: 'text', value: value.slice(at) });
      return out.filter((n) => n.type !== 'text' || n.value);
    });
  };
  return () => (tree: MdNode) => visit(tree);
}
