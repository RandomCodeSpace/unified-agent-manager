import type { Item } from '../api';
import { decodePath } from './filePaths.ts';
import { readableInput, toolKind } from './transcript.ts';

// GitLab items a turn touched (DESIGN.md GitLab from the conversation): GitLab
// links on the Thread's own project, the merge requests, issues, epics,
// pipelines and jobs its `glab` commands name or print, the merge request a
// `git push` announces, and the pipeline of the Thread's own commit. Text in,
// references out; the service reads their state.

export type GitLabKind = 'mr' | 'issue' | 'epic' | 'pipeline' | 'job';
/** `group` is an epic's group when it is not the project's parent group. */
export interface GitLabRef {
  kind: GitLabKind;
  id: number;
  group?: string;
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
export const refKey = (r: GitLabRef) => `${r.kind}:${r.id}${r.group ? `:${r.group}` : ''}`;
export const sameRef = (a?: GitLabRef | null, b?: GitLabRef | null) => !!a && !!b && refKey(a) === refKey(b);

/** A service reference back to a ref; undefined for anything else. */
export function parseRefKey(key: string): GitLabRef | undefined {
  const m = /^(mr|issue|epic|pipeline|job):([1-9]\d*)(?::(.+))?$/.exec(key);
  if (!m || (m[3] && m[1] !== 'epic')) return undefined;
  return { kind: m[1] as GitLabKind, id: Number(m[2]), ...(m[3] ? { group: m[3] } : {}) };
}

/** How GitLab writes the item: !2, #14, &3; a pipeline or job by its ID. */
export function refText(r: GitLabRef): string {
  if (r.kind === 'mr') return `!${r.id}`;
  if (r.kind === 'epic') return `&${r.id}`;
  return `#${r.id}`;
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

/** An address's path on the project's GitLab site (its web address' host and sub-path, or the remote's host), its trailing slashes dropped; null for any other site. */
function sitePath(url: URL, origin: GitLabOrigin): string | null {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const path = decodePath(url.pathname).replace(/\/+$/, '');
  const site = new URL(siteUrl(origin));
  if (url.protocol === site.protocol && lower(url.host) === lower(site.host)) {
    const prefix = decodePath(site.pathname).replace(/\/+$/, '');
    return !prefix || lower(path).startsWith(`${lower(prefix)}/`) ? path.slice(prefix.length) : null;
  }
  return lower(url.hostname) === lower(origin.host) ? path : null;
}

/** A GitLab URL of an item of the Thread's project (or, for an epic, one of its groups). */
export function parseGitLabUrl(href: string, origin: GitLabOrigin): GitLabRef | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  const path = sitePath(url, origin);
  if (path === null) return null;
  const group = /^\/groups\/(.+?)\/-\/(?:epics|work_items)\/(\d+)$/.exec(path);
  if (group) return epic(Number(group[2]), group[1], origin);
  const prefix = `/${origin.path}/-/`;
  if (!lower(path).startsWith(lower(prefix))) return null;
  const m = /^(merge_requests|issues|work_items|pipelines|jobs)\/(?:incident\/)?(\d+)$/.exec(path.slice(prefix.length));
  if (!m) return null;
  const id = Number(m[2]);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const kind: GitLabKind =
    m[1] === 'merge_requests' ? 'mr' : m[1] === 'pipelines' ? 'pipeline' : m[1] === 'jobs' ? 'job' : 'issue';
  return { kind, id };
}

const URL_RE = /https?:\/\/[^\s<>"'`)\]]+/g;

function urlRefs(text: string, origin: GitLabOrigin): GitLabRef[] {
  const out: GitLabRef[] = [];
  for (const m of text.slice(0, OUTPUT_LIMIT).matchAll(URL_RE)) {
    const r = parseGitLabUrl(m[0].replace(/[.,;:]+$/, ''), origin);
    if (r) out.push(r);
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

/** A GitLab item's address in the Thread's project (an epic in its parent group). */
export function gitLabUrl(r: GitLabRef, origin: GitLabOrigin): string {
  if (r.kind === 'epic') return `${siteUrl(origin)}/groups/${r.group ?? parentGroup(origin.path)}/-/epics/${r.id}`;
  const path = { mr: 'merge_requests', issue: 'issues', pipeline: 'pipelines', job: 'jobs' }[r.kind];
  return `${gitLabProjectUrl(origin)}/-/${path}/${r.id}`;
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

/** What an address on the Thread's project has after the project's path ('' for the project itself); null for any other address. */
function projectRest(href: string, origin: GitLabOrigin): string | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if ((url.protocol !== 'https:' && url.protocol !== new URL(siteUrl(origin)).protocol) || url.search || url.hash)
    return null;
  const path = sitePath(url, origin);
  if (path === null) return null;
  const base = `/${origin.path}`;
  if (lower(path) === lower(base)) return '';
  return lower(path).startsWith(`${lower(base)}/`) ? path.slice(base.length) : null;
}
/** Whether an address is the Thread's GitLab project itself. */
export const isGitLabProjectUrl = (href: string, origin: GitLabOrigin) => projectRest(href, origin) === '';
/** Whether an address is a commit of the Thread's GitLab project. */
export const isGitLabCommitUrl = (href: string, origin: GitLabOrigin) =>
  /^\/-\/commit\/[0-9a-f]{7,64}$/i.test(projectRest(href, origin) ?? '');

/** How a reply names the item when it gave only its address: "MR !72", "Pipeline #2283401"; `inline`, inside a sentence, "pipeline #2283401". */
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
/** The kind each of TEXT_REF's groups names, then proseRefs' "group/proj!72". */
const TEXT_KINDS: GitLabKind[] = ['mr', 'mr', 'pipeline', 'issue', 'job', 'mr'];

interface MdNode {
  type: string;
  value?: string;
  url?: string;
  children?: MdNode[];
}

const WHOLE_REF = new RegExp(`^(?:${TEXT_REF.source})$`, 'i');

function textRef(m: RegExpMatchArray): GitLabRef | null {
  const group = TEXT_KINDS.findIndex((_, i) => m[i + 1] !== undefined);
  if (group < 0) return null;
  const id = Number(m[group + 1]);
  return Number.isSafeInteger(id) && id > 0 ? { kind: TEXT_KINDS[group], id } : null;
}

/**
 * TEXT_REF, then on the Thread's project: "group/proj!72", the project's exact path as a whole word
 * ("group/proj", not "group/proj2" or "x/group/proj"), a full commit SHA, and a short one after "commit".
 * Groups: 1-6 items (TEXT_KINDS), 7 the project, 8 and 9 a commit.
 */
function proseRefs(origin: GitLabOrigin) {
  const path = escape(origin.path);
  return new RegExp(
    `${TEXT_REF.source}|(?<![\\w./@-])${path}!(\\d+)\\b|(?<![\\w./@-])(${path})(?![\\w/!-]|\\.\\w)|\\b([0-9a-f]{40})\\b|\\bcommit ([0-9a-f]{7,12})\\b`,
    'gi',
  );
}

const CODE = /```[\s\S]*?(?:```|$)|`[^`\n]*`/g;

/** The merge requests and pipelines a reply names in its prose, its code left out. */
function proseItems(text: string, origin: GitLabOrigin): GitLabRef[] {
  const out: GitLabRef[] = [];
  for (const m of text.slice(0, OUTPUT_LIMIT).replace(CODE, ' ').matchAll(proseRefs(origin))) {
    const r = textRef(m);
    if (r && (r.kind === 'mr' || r.kind === 'pipeline')) out.push(r);
  }
  return out;
}

/**
 * A remark plugin: merge requests and pipelines a reply names in its text link to the Thread's
 * GitLab project, as do the issues and jobs it names with their noun, the project's exact path and its commits. Text inside links and code stays as written. A name right before a link to the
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
  const visit = (node: MdNode) => {
    if (!node.children || node.type === 'link' || node.type === 'linkReference') return;
    const children = node.children;
    node.children = children.flatMap((child, i): MdNode[] => {
      if (child.type !== 'text' || !child.value) {
        const bare = bareRef(child);
        const prev = children[i - 1];
        const starts = !prev || prev.type === 'break' || (prev.type === 'text' && /[.!?\n]\s*$/.test(prev.value ?? ''));
        if (bare) rename(child, gitLabWords(bare, !starts));
        visit(child);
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
        const sha = m[8] ?? m[9];
        const place = m[7] ? gitLabProjectUrl(origin) : sha ? gitLabCommitUrl(origin, sha.toLowerCase()) : undefined;
        if (place) {
          out.push(
            { type: 'text', value: value.slice(at, m.index) },
            { type: 'link', url: place, children: [{ type: 'text', value: m[0] }] },
          );
          at = end;
          continue;
        }
        const ref = textRef(m);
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
