// What UAM knows about the words of a text, as the rules of Nodaic's Markdown: files, items of GitLab, its own name, the
// pictures that may load, and the blocks and tables that it draws itself.
import {
  MarkdownProvider,
  type LinkSource,
  type MarkdownLink,
  type MarkdownPicture,
  type MarkdownRules,
  type MarkdownWord,
} from '@nodaic/chat/markdown';
import { useContext, useEffect, useMemo, type ReactNode } from 'react';
import { useApi } from '../../ApiContext';
import type { ApiClient } from '../../api';
import { boundedMap } from '../../lib/kept';
import type { FileAnswer, FileReferences } from '../../lib/fileReferences';
import {
  codeFile,
  decodePath,
  hintPath,
  localPath,
  outsideFile,
  tailOf,
  taskFile,
  type FileTails,
} from '../../lib/filePaths';
import {
  addressLabel,
  codePlace,
  gitLabWebHost,
  isGitLabUrl,
  namedPlace,
  parseGitLabUrl,
  proseRefs,
  type GitLabOrigin,
  type GitLabPlace,
} from '../../lib/gitlabRefs';
import { PLAIN_PATH, isPlainPath, replyTails } from '../../lib/plainPaths';
import { certainFile, fileLabel, tempCode, tempFile } from '../../lib/preview';
import { TempRootContext, usePreview, type OpenPreview } from '../../lib/previewContext';
import { citedNumbers, citedSpans, citesReferences, referenceWords } from '../../lib/references';
import { pickReference, referencesOf, watchReferences } from '../../lib/replyReferences';
import { namedSubagent } from '../../lib/subagents';
import { THREAD_ADDRESS } from '../../lib/threadTags';
import { UAM_NAME } from '../../lib/words';
import type { ReplyEntry } from '../../state/entries';
import { useTaskFiles } from '../FileReferences';
import { FileIcon } from '../FileIcon';
import { GitLabItemTip, GitLabItemsContext } from '../GitLabStrip';
import { ReplyTable } from '../DataTable';
import { PlaceMark, useActions } from '../Subagents';
import { UamMark } from '../ui/uam';
import { MdBaseContext, SessionContext, WorkdirContext } from './codeBlock';
import { IMAGE_FILE } from './fileLink';
import { GitLabMark } from './status';
import { textBlocks } from './textBlocks';

/** What the rules of one Thread read. */
interface Facts {
  api: ApiClient;
  sessionId: string;
  workdir?: string;
  /** The folder that relative addresses start from. */
  base: string;
  tempRoots: { temp_root?: string; temp_root_aliases?: readonly string[] } | null;
  origin?: GitLabOrigin;
  files: FileReferences | null;
  /** How a press opens something: the newest one, as a rule stays for the life of the page. */
  now: { preview: OpenPreview | null; show?: (agentId: string) => void };
}
/** A file that the text names. */
interface Named {
  path: string;
  hash: string;
}

/** The words lead nowhere, also when the address could be opened. */
const WORDS: MarkdownLink = { kind: 'link' };
/** A picture that is not there: its name and its path show in its place. */
const MISSING: MarkdownPicture = {};

/** The Markdown that a word stands in: of an entry of the conversation, or of a text alone. */
const sourceOf = (about: unknown): string => {
  const text = about && typeof about === 'object' && 'text' in about ? about.text : about;
  return typeof text === 'string' ? text : '';
};
/** What a file or a plan is about: its words stay as they are, also the name of UAM. */
export const DOCUMENT = { kind: 'document' };
/** Text that a person wrote shows as written: its code and its paths are no links. */
const isOwn = (about: unknown) => !!about && typeof about === 'object' && 'kind' in about && about.kind === 'user';

const replyOf = (about: unknown) =>
  !!about && typeof about === 'object' && 'kind' in about && about.kind === 'answer'
    ? (about as ReplyEntry)
    : undefined;

/** A subagent of the reply's turn that a whole name in bold or in code means: a press shows it. */
function agentLink(words: string, about: unknown, code: boolean, now: Facts['now']): MarkdownLink | undefined {
  const agent = namedSubagent(words, replyOf(about)?.agents ?? [], code);
  return (
    agent && {
      kind: 'link',
      icon: <PlaceMark id={agent.id} />,
      tip: `Open the subagent ${agent.name}`,
      onOpen: () => now.show?.(agent.id),
    }
  );
}

/** The numbers of items that a reply cites, once the service said what they are: a press shows the item under the reply's turn. */
function citedNumber(sessionId: string) {
  const known = new WeakMap<object, Map<string, LinkSource>>();
  return (match: RegExpExecArray, about: unknown): LinkSource | undefined => {
    const reply = replyOf(about);
    if (!reply || !citesReferences(sourceOf(reply))) return undefined;
    const { input, index: at } = match;
    const key = `${at}\n${input}`;
    const of = known.get(reply) ?? new Map<string, LinkSource>();
    known.set(reply, of);
    let said: readonly unknown[] | undefined;
    let link: MarkdownLink | null = null;
    const source: LinkSource = of.get(key) ?? {
      read: () => {
        const refs = referencesOf(sessionId, reply.id)?.refs ?? [];
        if (refs === said) return link;
        said = refs;
        const index = citedSpans(input, citedNumbers(refs)).find((span) => span.start === at)?.index;
        const tip = index === undefined ? '' : referenceWords(refs[index]) || refs[index].state || '';
        link =
          index === undefined
            ? null
            : // As a function it is a tip that also the keyboard gets.
              {
                kind: 'link',
                tip: tip ? () => tip : undefined,
                onOpen: () => pickReference(sessionId, reply.id, index),
              };
        return link;
      },
      watch: watchReferences,
    };
    of.set(key, source);
    return source;
  };
}

const tailsOf = new WeakMap<object, FileTails>();
/** The tails that tell apart the files that a complete text names under one name. */
function fileTails(about: unknown): FileTails | null {
  const text = sourceOf(about);
  if (!text) return null;
  if (typeof about !== 'object' || !about) return replyTails(text);
  const known = tailsOf.get(about) ?? replyTails(text);
  tailsOf.set(about, known);
  return known;
}

const linesOf = (hash: string) => {
  const [, line, end] = /#L(\d+)(?:-L?(\d+))?$/.exec(hash) ?? [];
  return line ? `:${line}${end ? `-${end}` : ''}` : '';
};

/** A link's words when they say more than its path does: not the path, its name, or the target as written. */
function ownWords(words: string, href: string, path: string): string | undefined {
  const name = path.split('/').pop() ?? path;
  const plain = words.trim().replace(/:\d+(?::\d+)?$/, '');
  if (!plain || [href, name, decodePath(href, decodeURI)].includes(words.trim())) return undefined;
  return plain === name || plain.endsWith(path) ? undefined : words.trim();
}

/** The links of a Thread to its files. A source stays the same object, so a text that comes back is drawn as it was. */
function fileLinks({ api, sessionId, files, now }: Facts) {
  const sources = boundedMap<LinkSource>(512);
  const open = (path: string, hash: string, project?: { id: string; name: string }) => {
    const url = api.viewFileUrl(sessionId, path, { project: project?.id }) + hash;
    const target = {
      url,
      name: fileLabel(path).name,
      description: path,
      frameable: true,
      image: IMAGE_FILE.test(path),
      file: true,
      ...(project ? { badge: project.name, alone: true } : { path }),
    };
    return {
      href: url,
      onOpen: (from: HTMLElement) =>
        now.preview ? now.preview(target, from) : void window.open(url, '_blank', 'noopener'),
    };
  };
  const folder = (path: string) => ({
    onOpen: (from: HTMLElement) => now.preview?.({ folder: path, name: fileLabel(path).name, description: path }, from),
  });
  /** What a file looks like in the text. */
  const lookOf = (
    { path, hash }: Named,
    tail: string | undefined,
    label: string | undefined,
    { project, kind }: FileAnswer,
  ) => {
    const isFolder = kind === 'directory';
    const lines = linesOf(hash);
    const shown = tail && tail.length <= path.length ? tail : fileLabel(path).name;
    return {
      kind: 'file' as const,
      icon: <FileIcon path={path} folder={isFolder} className="" />,
      label: label ?? (project ? `${project.name}/` : '') + shown + (isFolder ? '/' : '') + lines,
      tip: path + lines,
    };
  };
  const linkOf = (written: Named, tail: string | undefined, label: string | undefined, answer: FileAnswer) => {
    const { project, matches, more, kind } = answer;
    const path = answer.target ?? written.path;
    const look = lookOf({ ...written, path }, tail, label, answer);
    if (matches)
      return {
        ...look,
        tip: `${more ? 'More than ' : ''}${matches.length} files have this name`,
        choicesLabel: more ? `The first ${matches.length} files with this name` : 'Files with this name',
        choices: matches.map((one) => ({
          label: one,
          icon: <FileIcon path={one} />,
          ...open(one, written.hash),
        })),
      };
    const tip =
      look.tip +
      (answer.from_project ? "\nIn the project's folder" : '') +
      (project ? `\nIn the project ${project.name}` : '');
    return {
      ...look,
      name:
        (label ? label + ', open ' : 'Open ') +
        (kind === 'directory' ? 'folder ' : '') +
        path +
        (written.hash ? ' at line ' + linesOf(written.hash).slice(1).split('-')[0] : '') +
        (project ? ' of the project ' + project.name : '') +
        (answer.from_project ? ", from the project's folder" : ''),
      tip,
      ...(kind === 'directory' ? folder(path) : open(path, written.hash, project)),
    };
  };

  return {
    /**
     * `about`: what the text belongs to. `exact`: only the file at the path itself is linked. `plain`: what the words are
     * while they lead nowhere.
     */
    source(
      file: Named,
      text: string,
      {
        about,
        label,
        exact = false,
        plain = null,
      }: { about: unknown; label?: string; exact?: boolean; plain?: MarkdownLink | null },
    ): MarkdownLink | LinkSource | undefined {
      if (!files) return undefined;
      const { path } = file;
      const reply = replyOf(about);
      const tail = tailOf(fileTails(about), path);
      const isCertain = !exact && certainFile(text, path);
      const waiting = () => lookOf(file, tail, label, { kind: text.endsWith('/') ? 'directory' : 'file' });
      // The agent can still make the files that a growing reply names: they are asked for once it is complete.
      if (reply && typeof reply.text !== 'string') return isCertain ? waiting() : (plain ?? undefined);
      // Each reply asks for itself: a name that was no file in one can be one in the next.
      const key = JSON.stringify([reply?.id, path, file.hash, text, tail, label, exact, !!plain]);
      const held = sources.get(key);
      if (held) return held;
      let answered: FileAnswer | undefined;
      let link: MarkdownLink | undefined;
      let watching = 0;
      /** What was answered as no file stays code while it shows, whatever a later answer says. */
      let missing = false;
      const read = () => {
        if (missing || !files.eligible(text, path)) return plain;
        const known = exact ? files.cache.exact(path) : files.cache.get(path);
        // Certain enough to have the box of its link while the answer comes.
        if (known === undefined) return isCertain ? (link ??= waiting()) : plain;
        const answer = files.cache.answer(path);
        if (!known || !answer) {
          missing = watching > 0;
          return plain;
        }
        if (answer !== answered) {
          answered = answer;
          link = linkOf(file, tail, label, answer);
        }
        return link;
      };
      const source: LinkSource = {
        kind: isCertain && files.eligible(text, path) ? 'file' : undefined,
        read,
        watch: (change) => {
          if (!watching++) missing = false;
          let said = read();
          const stop = files.want(
            path,
            () => {
              const next = read();
              if (next === said) return;
              said = next;
              change();
            },
            exact,
          );
          return () => {
            watching--;
            stop();
          };
        },
      };
      sources.set(key, source);
      return source;
    },
    /** A file of the temporary folder: only a press on it asks for its access. */
    temporary({ path, hash }: Named, label?: string): MarkdownLink {
      const { name } = fileLabel(path);
      return {
        kind: 'file',
        label: label ?? name + linesOf(hash),
        icon: <FileIcon path={path} className="" />,
        detail: 'temporary',
        tip: path,
        onOpen: (from: HTMLElement) => now.preview?.({ tempPath: path, hash, name, description: path }, from),
      };
    },
  };
}

const gitLabLink = ({ href, ref }: GitLabPlace, label?: string): MarkdownLink => ({
  kind: 'link',
  href,
  label,
  icon: <GitLabMark />,
  tip: ref ? () => <GitLabItemTip item={ref} /> : href,
});

const CITED_NUMBER = /[#!]?\d+/;

/** The product's mark in place of its name. */
const uamWord: MarkdownWord = {
  find: UAM_NAME,
  link: (_, { entry }) => (entry === DOCUMENT ? undefined : { kind: 'link', iconOnly: true, icon: <UamMark mono /> }),
};

/** A picture from another place loads when the reader asks for it, except from this server and the project's GitLab. */
function pictureOf(address: string, gitlabHost?: string): MarkdownPicture | undefined {
  if (/^(?:data:image\/|blob:)/i.test(address)) return { src: address };
  if (!URL.canParse(address)) return MISSING;
  const url = new URL(address);
  if (url.protocol !== 'https:') return undefined;
  const isTrusted = url.origin === window.location.origin || url.host === gitlabHost;
  return { src: address, original: address, asks: !isTrusted };
}

/** The rules of texts outside a Thread. */
const plainRules: MarkdownRules = {
  blocks: textBlocks,
  table: ReplyTable,
  words: [uamWord],
  image: (address) => pictureOf(address),
};

function threadRules(facts: Facts): MarkdownRules {
  const { api, sessionId, workdir, base, tempRoots, origin, files, now } = facts;
  const links = fileLinks(facts);
  const gitlabHost = origin && gitLabWebHost(origin).toLowerCase();
  const cited = citedNumber(sessionId);
  return {
    ...plainRules,
    bold: (words, { entry }) => agentLink(words, entry, false, now),
    code: (words, place) => {
      const { entry } = place;
      if (isOwn(entry)) return undefined;
      const agent = agentLink(words, entry, true, now);
      if (agent) return agent;
      const item = origin && codePlace(words, origin);
      if (item)
        return gitLabLink(
          item,
          item.ref && item.href === words ? addressLabel(words, item.ref, place.before + words) : undefined,
        );
      const temporary = tempCode(words, workdir, tempRoots);
      if (temporary) return links.temporary(temporary);
      const hinted = words.includes('/') ? undefined : hintPath(words, workdir ?? '');
      const file = codeFile(words, workdir, true) ?? (hinted ? { path: hinted, hash: '' } : null);
      return file ? links.source(file, words, { about: entry }) : undefined;
    },
    link: (address, words, place) => {
      const { entry } = place;
      // A Thread that the owner named in a message. The page follows its address (lib/useHashRoute).
      if (THREAD_ADDRESS.test(address))
        return { kind: 'link', tip: 'Open the thread', onOpen: () => void (window.location.hash = address) };
      const temporary = tempFile(address, workdir, tempRoots);
      if (temporary) return links.temporary(temporary, ownWords(words, address, temporary.path));
      if (origin && isGitLabUrl(address, origin)) {
        const ref = parseGitLabUrl(address, origin) ?? undefined;
        const isBare = !words.trim() || /^https?:\/\//i.test(words);
        return gitLabLink(
          { href: address, ref },
          ref && isBare ? addressLabel(address, ref, place.before + address) : undefined,
        );
      }
      const local = localPath(address);
      if (!local) return undefined;
      const file = taskFile(address, workdir, base) ?? outsideFile(address, workdir);
      if (!file) return WORDS;
      return (
        links.source(file, local, {
          about: entry,
          label: ownWords(words, address, file.path),
          plain: WORDS,
        }) ?? WORDS
      );
    },
    words: [
      ...(origin
        ? [
            {
              find: proseRefs(origin),
              link: (match: RegExpExecArray, { entry }: { entry: unknown }) => {
                const place = namedPlace(match, sourceOf(entry), origin);
                return place ? gitLabLink(place) : undefined;
              },
            },
          ]
        : []),
      { find: CITED_NUMBER, link: (match, { entry }) => cited(match, entry) },
      {
        find: PLAIN_PATH,
        link: ([path], { entry }) => {
          if (isOwn(entry) || !isPlainPath(path)) return undefined;
          const temporary = tempCode(path, workdir, tempRoots);
          if (temporary) return links.temporary(temporary);
          const file = codeFile(path, workdir, true);
          return file ? links.source(file, path, { about: entry, exact: true }) : undefined;
        },
      },
      uamWord,
    ],
    image: (address, alt) => {
      const temporary = tempFile(address, workdir, tempRoots);
      if (temporary) return links.temporary(temporary, alt || undefined);
      const local = localPath(address);
      if (local) {
        const file = files && taskFile(address, workdir, base);
        if (!file) return { ...MISSING, path: local };
        const url = api.rawFileUrl(sessionId, file.path);
        const name = alt || file.path.split('/').pop() || file.path;
        return {
          src: url,
          path: file.path,
          original: url,
          onOpen: (from: HTMLElement) =>
            now.preview?.({ url, name, description: file.path, image: true, file: true }, from),
        };
      }
      return pictureOf(address, gitlabHost);
    },
  };
}

// A temporary image opens a file access request. Inside another link that button would be lost.
// Keep it beside the link, and leave code, ordinary images and the original text for Copy alone.
const WITH_PICTURE = /(`+)[^]*?\1|\[((?:[^[\]\n]|!\[[^\]\n]*\]\([^)\s]+\))*)\]\(([^)\s]+)\)/g;
const TEMP_IMAGE = /!\[[^\]\n]*\]\((\/[^)\s]+)\)/g;
export function separatePictures(text: string, workdir: string | undefined, roots: Facts['tempRoots']): string {
  if (!text.includes('![') || !text.includes('](/')) return text;
  return text.replace(WITH_PICTURE, (all, code: string | undefined, words: string, link: string) => {
    if (code || !words.includes('![')) return all;
    const files: string[] = [];
    const rest = words.replace(TEMP_IMAGE, (picture, address: string) => {
      if (!tempFile(address, workdir, roots)) return picture;
      files.push(picture);
      return '';
    });
    return files.length ? `${files.join(' ')} [${rest.trim() || link}](${link})` : all;
  });
}

/** The rules of each Thread stay for the life of the page: with new ones, all of its texts are drawn again. */
const made = new WeakMap<object, Map<string, { rules: MarkdownRules; now: Facts['now'] }>>();

function rulesOf(facts: Omit<Facts, 'now'>) {
  const { api, sessionId, workdir, base, tempRoots, origin, files } = facts;
  const of = files ?? api;
  let held = made.get(of);
  if (!held) made.set(of, (held = boundedMap(64)));
  const key = JSON.stringify([sessionId, workdir, base, tempRoots, origin]);
  let one = held.get(key);
  if (!one) {
    const now: Facts['now'] = { preview: null };
    held.set(key, (one = { now, rules: threadRules({ ...facts, now }) }));
  }
  return one;
}

/** Gives the texts below it the rules of the Thread around it. */
export function TextRules({ children }: Readonly<{ children: ReactNode }>) {
  const api = useApi();
  const files = useTaskFiles();
  const sessionId = useContext(SessionContext);
  const workdir = useContext(WorkdirContext);
  const base = useContext(MdBaseContext);
  const tempRoots = useContext(TempRootContext);
  const origin = useContext(GitLabItemsContext)?.origin;
  const preview = usePreview();
  const show = useActions()?.show;
  const held = useMemo(
    () => (sessionId ? rulesOf({ api, sessionId, workdir, base, tempRoots, origin, files }) : null),
    [api, sessionId, workdir, base, tempRoots, origin, files],
  );
  useEffect(() => {
    if (held) Object.assign(held.now, { preview, show });
  }, [held, preview, show]);
  return <MarkdownProvider rules={held?.rules ?? plainRules}>{children}</MarkdownProvider>;
}
