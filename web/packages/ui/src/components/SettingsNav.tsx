import { ChevronDown, ChevronRight, Search, SlidersHorizontal } from 'lucide-react';
import { Fragment, useId, useState, type KeyboardEvent } from 'react';
import { cn } from '../lib/cn';
import { Dot, Note, useScrolled } from './common';
import { onListKeyDown } from './sidebar/keys';
import { rowClass } from './ui/button';
import { Input } from './ui/input';

/** Where a group's settings are kept: the server's after its rail heading, the others' under each of its pages. */
export type SettingsScope = 'service' | 'browser';

/**
 * The Settings pages, in groups (DESIGN.md Settings view). `keywords` are words a page holds that its label does not
 * say, for Find a setting.
 */
export const SETTINGS_GROUPS = [
  {
    // One page of its own, first in the rail without a heading: the switch of each major feature.
    label: 'Features',
    scope: 'service',
    pages: [
      {
        id: 'features',
        label: 'Features',
        blurb: 'Turn major features on or off. Off hides their settings and keeps your choices.',
        keywords:
          'feature features switch on off enable disable spec-driven development sdd spec kit speckit openspec workflow workflows check gate command messaging message messages threads each other uam_send autopilot unattended event events trigger triggers routines issue label pipeline terminal shell access backup backups export import restore',
      },
    ],
  },
  {
    label: 'Threads',
    scope: 'service',
    pages: [
      {
        id: 'new-tasks',
        label: 'New threads',
        blurb: 'The model, effort, mode and compaction a new thread starts with.',
        keywords: 'model effort reasoning context size long mode safe compact compaction threshold default start',
      },
      {
        id: 'composer',
        label: 'Conversation',
        blurb: 'What Enter does while a thread runs, suggested replies, retries, and direct Thread requests.',
        keywords:
          'composer enter send now after this turn queue steer suggest suggested replies provider icons brand sidebar keyboard high risk launch goal retry failed turns rate limit context full child children handoff hand-off evidence checks merge conflict conflicts',
      },
      {
        id: 'worktrees',
        label: 'Projects & worktrees',
        blurb: 'Where projects and worktrees go, and the disk worktrees use.',
        keywords:
          'default project location folder folders directory home path worktree worktrees disk space free size branch branches prefix name remove clean settle',
      },
      {
        id: 'sdd',
        label: 'SDD',
        blurb: 'The org files UAM adds when it sets up Spec Kit or OpenSpec in a Project.',
        keywords:
          'spec-driven development spec kit speckit specify openspec constitution extension catalogs config yaml org organization defaults setup file path address https download',
      },
      {
        id: 'archived',
        label: 'Archived',
        blurb: 'Archived threads, read-only until you unarchive them.',
        keywords: 'archive archived read-only delete export run again old threads',
      },
      {
        id: 'git',
        label: 'Commits & pull requests',
        blurb: 'Rules agents follow when they commit and open pull or merge requests.',
        keywords:
          'git commit commits message conventional pull request pr merge request mr title description co-author coauthor co-authored-by trailer attribution rules',
      },
    ],
  },
  {
    label: 'Models & AI',
    scope: 'service',
    pages: [
      {
        id: 'models',
        label: 'Models',
        blurb: 'The models the menus offer, the ones subagents may use, and token prices.',
        keywords:
          'hide show hidden visible menu subagent subagents fallback allow list token costs price prices usd dollars tokens cost cache input output estimate',
      },
      {
        id: 'background-ai',
        label: 'Background AI',
        blurb: "UAM's own AI calls: titles, suggested replies and drafts.",
        keywords: 'utility model cheapest none titles title daily limit calls budget paused credits log',
      },
      {
        id: 'providers',
        label: 'Custom providers',
        blurb: 'Your own OpenAI-compatible endpoints and keys.',
        keywords:
          'byom api key keys endpoint openai compatible base url provider ollama environment variable custom models',
      },
    ],
  },
  {
    label: 'Accounts',
    scope: 'service',
    pages: [
      {
        id: 'copilot',
        label: 'GitHub Copilot',
        blurb: 'Sign-in and the Copilot CLI on the server.',
        keywords:
          'sign in sign out login token account link unlink cli update version pipeline pipelines ci actions failed fix loop gh review reviews comments merge green squash pull request',
      },
      {
        id: 'gitlab',
        label: 'GitLab',
        blurb: 'Pipeline investigation and GitLab sign-in.',
        keywords:
          'glab gitlab pipeline commit investigate automatic utility account host instance token personal access pat credential manager gcm environment scopes permissions expiry expires access authentication',
      },
    ],
  },
  {
    label: 'Replies',
    scope: 'service',
    pages: [
      {
        id: 'output-styles',
        label: 'Output styles',
        blurb: 'How agents write their replies: tone, length and formatting.',
        keywords:
          'output style styles tone concise brief verbose length formatting writing simplified technical english ste asd-ste100 default library',
      },
    ],
  },
  {
    label: 'Server',
    scope: 'service',
    pages: [
      {
        id: 'uam',
        label: 'UAM and access',
        blurb: 'The version, restarting UAM, signing out browsers, the access token and trusted domains.',
        keywords:
          'version restart update binary access log out logout sign out session browsers lost device token domain domains trusted allow list csp intranet',
      },
      {
        id: 'health',
        label: 'Health',
        blurb: 'What works on this server, what needs a look, and a report for someone who helps.',
        keywords:
          'doctor diagnose diagnostic diagnosis problem trouble broken status check version node git gh glab proxy certificate boot systemd disk log error report support',
      },
      {
        id: 'backups',
        label: 'Backups',
        blurb: 'Back up Projects, Threads and settings, and import them on another machine.',
        keywords: 'backup backups export import restore move machine migrate upload download archive passphrase',
      },
      {
        id: 'session-stats',
        label: 'Session stats',
        blurb: 'Counts from every Copilot session, to screenshot and share.',
        keywords:
          'stats statistics usage counts sessions history prompts turns tools failures errors permissions stops screenshot feedback',
      },
    ],
  },
  {
    label: 'This browser',
    scope: 'browser',
    pages: [
      {
        id: 'browser',
        label: 'Appearance & alerts',
        blurb: 'Notifications, theme and motion.',
        keywords: 'theme dark light system motion animation reduced notifications notify push alerts',
      },
    ],
  },
] as const satisfies readonly {
  label: string;
  scope: SettingsScope;
  pages: readonly { id: string; label: string; blurb: string; keywords: string }[];
}[];

export type SettingsPage = (typeof SETTINGS_GROUPS)[number]['pages'][number]['id'];
type Group = (typeof SETTINGS_GROUPS)[number];
type Page = Group['pages'][number];

export const SETTINGS_PAGES: readonly (Page & { group: Group })[] = SETTINGS_GROUPS.flatMap((group) =>
  group.pages.map((page) => ({ ...page, group })),
);

export function isSettingsPage(id: unknown): id is SettingsPage {
  return SETTINGS_PAGES.some((page) => page.id === id);
}

/** Where a page is: its group and label, or its label alone for a page that is its own group (Features). */
export function pagePath(page: Page & { group: Group }): string {
  return page.group.label === page.label ? page.label : `${page.group.label} › ${page.label}`;
}

/** Every word of the query is in the page's group, label, blurb, keywords or current values. */
export function pageMatches(page: Page & { group: Group }, query: string, summary = ''): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const text = [page.group.label, page.label, page.blurb, page.keywords, summary].join(' ').toLowerCase();
  return words.every((word) => text.includes(word));
}

export interface SettingResult {
  page: SettingsPage;
  path: string;
  id: string;
  label: string;
  option?: string;
  current?: string;
}

/** A page name can qualify a setting, but words from unrelated controls must never combine into a hit. */
export function settingSearch(query: string, pages: typeof SETTINGS_PAGES) {
  const words = query
    .toLowerCase()
    .split(/[\s/]+/)
    .filter(Boolean);
  const results: SettingResult[] = [];
  function add(
    page: SettingsPage,
    id: string,
    label: string,
    aliases = '',
    current?: string | boolean,
    options: string[] = [],
  ) {
    const owner = pages.find((p) => p.id === page);
    if (!owner) return;
    const value = typeof current === 'boolean' ? (current ? 'On' : 'Off') : current;
    const path = pagePath(owner);
    const text = [label, aliases, value, ...options].join(' ').toLowerCase();
    if (!words.some((w) => text.includes(w)) || !words.every((w) => text.includes(w) || path.toLowerCase().includes(w)))
      return;
    const terms = words.filter((w) => ![path, label, aliases].join(' ').toLowerCase().includes(w));
    const option = terms.length ? options.find((o) => terms.every((w) => o.toLowerCase().includes(w))) : undefined;
    results.push({ page, path, id, label, option, current: value });
  }
  return { add, results };
}

/** Something on a page needs the user (the rail's dot); `text` is what it says to a screen reader. */
export interface PageAttention {
  tone: 'warning' | 'error';
  text: string;
}

/**
 * The Settings rail: Find a setting, then the pages by group. On a phone (`list`) it is the whole view, each page with
 * its current values under its name and a chevron to open it.
 */
export function SettingsRail({
  pages,
  current,
  results,
  query,
  onQuery,
  onOpen,
  attention,
  summary,
  list,
}: Readonly<{
  pages: readonly (Page & { group: Group })[];
  /** The open page or first matching page. */
  current: SettingsPage | null;
  results: SettingResult[];
  query: string;
  onQuery: (query: string) => void;
  onOpen: (page: SettingsPage, target?: string) => void;
  attention: Partial<Record<SettingsPage, PageAttention>>;
  summary: Partial<Record<SettingsPage, string>>;
  list: boolean;
}>) {
  const id = useId();
  const [index, setIndex] = useState(0);
  const active = results[index] ? index : 0;
  const resultId = (i: number) => `${id}-result-${i}`;
  const groups = SETTINGS_GROUPS.map((group) => ({
    group,
    pages: pages.filter((page) => page.group === group),
  })).filter((g) => g.pages.length);
  // The pages are one tab stop, as the sidebar's list: the page last focused, else the open one, else the first.
  const shownPage = results[active]?.page ?? current;
  const [focused, setFocused] = useState<SettingsPage | null>(null);
  const [more, end] = useScrolled();
  const tabStop = [focused, shownPage].find((key) => key && pages.some((page) => page.id === key)) ?? pages[0]?.id;
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    // Escape clears the search first; an empty field lets it through (it closes Settings).
    if (event.key === 'Escape' && query) {
      event.preventDefault();
      event.stopPropagation();
      onQuery('');
    }
    if (results.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      const next = (active + (event.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length;
      setIndex(next);
      document.getElementById(resultId(next))?.scrollIntoView({ block: 'nearest' });
    }
    if (event.key === 'Enter' && query.trim() && pages.length) {
      event.preventDefault();
      const result = results[active];
      if (result) onOpen(result.page, result.id);
      else onOpen(pages[0].id);
    }
  }
  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Arrow keys, Home and End move focus between the pages, as in the sidebar's list.
    <nav
      aria-label="Settings sections"
      onKeyDown={onListKeyDown}
      className={cn(
        'flex min-h-0 shrink-0 flex-col gap-2 overflow-y-auto overflow-x-hidden overscroll-contain px-3 pb-6',
        list ? 'w-full' : 'w-64',
      )}
    >
      {/* Stays at the top while the pages scroll; its padding paints over them in place of the gap below it. */}
      <div className="sticky top-0 z-10 -mb-2 bg-canvas pt-2 pb-3">
        <div className="relative">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-faint"
          />
          <Input
            type="search"
            size="md"
            aria-label="Find a setting"
            placeholder="Find a setting"
            spellCheck={false}
            autoComplete="off"
            className="w-full pl-8"
            value={query}
            aria-autocomplete={results.length ? 'list' : undefined}
            aria-controls={results.length ? `${id}-results` : undefined}
            aria-activedescendant={results.length ? resultId(active) : undefined}
            onChange={(e) => {
              setIndex(0);
              e.currentTarget.closest('nav')?.scrollTo({ top: 0 });
              onQuery(e.target.value);
            }}
            onKeyDown={onKeyDown}
          />
        </div>
      </div>
      {results.length > 0 && (
        <div className="flex flex-col gap-1">
          <span role="status" className="px-2 text-caption text-muted">
            {results.length} {results.length === 1 ? 'result' : 'results'} · ↑↓ select · ↵ jump
          </span>
          <div id={`${id}-results`} role="listbox" aria-label="Matching settings" className="flex flex-col gap-1">
            {results.map((result, i) => (
              <button
                key={result.id}
                type="button"
                role="option"
                id={resultId(i)}
                tabIndex={-1}
                aria-selected={i === active}
                className={cn(rowClass, 'scroll-mt-20 flex-col items-start gap-0.5 py-2')}
                onClick={() => onOpen(result.page, result.id)}
              >
                <span className="text-caption text-muted">{result.path}</span>
                <span className="font-medium text-ink">{result.label}</span>
                {result.option && result.option !== result.current && (
                  <span className="text-caption text-muted">
                    <span className="text-ink underline underline-offset-2">{result.option}</span> is an option
                  </span>
                )}
                {result.current && <span className="text-caption text-muted">Now · {result.current}</span>}
              </button>
            ))}
          </div>
        </div>
      )}
      {groups.length === 0 && (
        <Note role="status" className="px-2">
          No setting matches “{query.trim()}”.
        </Note>
      )}
      {groups.map(({ group, pages: items }, index) => {
        // A page that is its own group (Features) stands first with its icon and no heading.
        const lead = items.length === 1 && items[0].label === group.label;
        return (
          // The index, not the label, in the id: a label with spaces would split `aria-labelledby` into ids that do not exist.
          <div
            key={group.label}
            role={lead ? undefined : 'group'}
            aria-labelledby={lead ? undefined : `${id}-group-${index}`}
            className="flex flex-col gap-0.5"
          >
            {!lead && (
              <div id={`${id}-group-${index}`} className="truncate px-2 pb-0.5 text-eyebrow uppercase text-muted">
                {group.label}
              </div>
            )}
            {items.map((page) => {
              const mark = attention[page.id];
              const on = page.id === shownPage;
              // The current values describe the row on a phone; the button's name stays the page's.
              const describedBy =
                [list && `${id}-${page.id}-values`, mark && `${id}-${page.id}-mark`].filter(Boolean).join(' ') ||
                undefined;
              return (
                <Fragment key={page.id}>
                  <button
                    type="button"
                    data-settings-page={page.id}
                    data-nav=""
                    tabIndex={page.id === tabStop ? 0 : -1}
                    aria-current={on ? 'page' : undefined}
                    aria-describedby={describedBy}
                    onFocus={() => setFocused(page.id)}
                    onClick={() => onOpen(page.id)}
                    className={cn(
                      rowClass,
                      'min-h-8 rounded-xs py-0 pointer-coarse:min-h-11',
                      on && 'bg-tint-selected font-semibold text-ink hover:bg-tint-selected',
                    )}
                  >
                    {lead && <SlidersHorizontal aria-hidden="true" className="size-4 shrink-0" />}
                    <span className={cn('flex min-w-0 flex-1 flex-col py-1', lead && 'font-medium text-ink')}>
                      <span className="truncate">{page.label}</span>
                      {list && (
                        <span
                          id={`${id}-${page.id}-values`}
                          aria-hidden="true"
                          className="line-clamp-2 text-caption text-muted"
                        >
                          {summary[page.id] ?? page.blurb}
                        </span>
                      )}
                    </span>
                    {mark && <Dot tone={mark.tone} />}
                    {list && <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-faint" />}
                  </button>
                  {mark && (
                    <span id={`${id}-${page.id}-mark`} className="sr-only">
                      {mark.text}
                    </span>
                  )}
                </Fragment>
              );
            })}
          </div>
        );
      })}
      {/* The rail's end: `more` while it is below the foot. */}
      <div ref={end} aria-hidden="true" className="-mt-2 -mb-px h-px shrink-0" />
      {/* A scroll cue: while pages are below, this fade stays on the rail's foot over them (past the bottom padding, where sticky stops) and says so; at the end it rests in that padding, over nothing. */}
      <div
        aria-hidden="true"
        className="pointer-events-none sticky -bottom-6 -mt-2 -mb-6 flex h-6 shrink-0 items-end justify-end bg-linear-to-t from-canvas text-caption text-muted"
      >
        {more && (
          <span className="flex items-center gap-0.5 bg-canvas pl-1">
            More below
            <ChevronDown className="size-3.5" />
          </span>
        )}
      </div>
    </nav>
  );
}
