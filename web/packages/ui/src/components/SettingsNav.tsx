import { ChevronDown, ChevronRight, Search, SlidersHorizontal } from 'lucide-react';
import { Fragment, useId, useState, type KeyboardEvent } from 'react';
import { cn } from '../lib/cn';
import { Dot, Note, useScrolled } from './common';
import { onListKeyDown } from './sidebar/keys';
import { rowClass } from './ui/button';
import { Input } from './ui/input';

/**
 * The Settings pages, in groups (DESIGN.md Settings view). `keywords` are words a page holds that its label does not
 * say, for Find a setting.
 */
export const SETTINGS_GROUPS = [
  {
    // One page of its own, first in the rail without a heading: the switch of each major feature.
    label: 'Features',
    pages: [
      {
        id: 'features',
        label: 'Features',
        keywords:
          'feature features switch on off enable disable check gate command messaging message messages threads each other uam_send autopilot unattended my browser on the server edge chrome my computer powershell windows event events trigger triggers routines issue label pipeline terminal shell access backup backups export import restore major spec kit',
      },
    ],
  },
  {
    label: 'Threads',
    pages: [
      {
        id: 'new-tasks',
        label: 'New threads',
        keywords:
          'model effort reasoning context size long mode safe compact compaction threshold default start open issue issues github gitlab gh glab',
      },
      {
        id: 'composer',
        label: 'Conversation',
        keywords:
          'composer enter send now after this turn queue steer suggest suggested replies provider icons brand sidebar keyboard high risk launch goal retry failed turns rate limit context full child children handoff hand-off evidence checks merge conflict conflicts thread direct requests',
      },
      {
        id: 'output-styles',
        label: 'Output styles',
        keywords:
          'output style styles tone concise brief verbose length formatting writing simplified technical english ste asd-ste100 default library agents write',
      },
      {
        id: 'worktrees',
        label: 'Projects & worktrees',
        keywords:
          'default project location folder folders directory home path worktree worktrees disk space free size branch branches prefix name remove clean settle',
      },
      {
        id: 'archived',
        label: 'Archived',
        keywords: 'archive archived read-only delete export run again old threads unarchive',
      },
      {
        id: 'git',
        label: 'Commits & pull requests',
        keywords:
          'git commit commits message conventional pull request pr merge request mr title description co-author coauthor co-authored-by trailer attribution rules agents',
      },
      {
        id: 'pipelines',
        label: 'Pipelines & reviews',
        keywords:
          'pipeline ci checks actions failed fix loop back investigate investigation automatic utility gh glab github gitlab review comments feedback merge green squash pull request pr merge request mr',
      },
    ],
  },
  {
    label: 'Models & AI',
    pages: [
      {
        id: 'models',
        label: 'Models',
        keywords:
          'hide show hidden visible menu subagent subagents fallback allow list token costs price prices usd dollars tokens cost cache input output estimate offer menus',
      },
      {
        id: 'background-ai',
        label: 'Background AI',
        keywords:
          'utility model cheapest none titles title daily limit calls budget paused credits log suggested replies drafts decision settle check classification icon retitle',
      },
      {
        id: 'providers',
        label: 'Custom providers',
        keywords:
          'byom api key keys endpoint openai compatible base url provider ollama environment variable custom models openai-compatible endpoints',
      },
    ],
  },
  {
    label: 'Accounts',
    pages: [
      {
        id: 'copilot',
        label: 'GitHub Copilot',
        keywords: 'sign in sign out login token account change link unlink cli update version gh sign-in server',
      },
      {
        id: 'gitlab',
        label: 'GitLab',
        keywords:
          'glab gitlab account host instance token personal access pat credential manager gcm environment scopes permissions expiry expires access authentication sign-in',
      },
    ],
  },
  {
    label: 'Server',
    pages: [
      {
        id: 'uam',
        label: 'UAM and access',
        keywords:
          'version restart update binary access log out logout sign out session browsers lost device token domain domains trusted allow list csp intranet restarting signing',
      },
      {
        id: 'health',
        label: 'Health',
        keywords:
          'doctor diagnose diagnostic diagnosis problem trouble broken status check version node git gh glab proxy certificate boot systemd disk log error report support works needs look',
      },
      {
        id: 'alerts',
        label: 'Alerts to a web address',
        keywords:
          'alert webhook web hook url address ntfy slack teams script send notify notification notice message test phone',
      },
      {
        id: 'my-browser',
        label: 'My browser',
        keywords:
          'edge chrome browser computer remote debugging port 9222 forward forwarding ssh tunnel allow connect disconnect web page mail outlook teams server headless chromium playwright',
      },
      {
        id: 'my-computer',
        label: 'My computer',
        keywords:
          'windows powershell computer command commands script key allow allowed list rule history port 9223 forward forwarding ssh tunnel',
      },
      {
        id: 'backups',
        label: 'Backups',
        keywords:
          'backup backups export import restore move machine migrate upload download archive passphrase projects settings another',
      },
      {
        id: 'session-stats',
        label: 'Session stats',
        keywords:
          'stats statistics usage counts sessions history prompts turns tools failures errors permissions stops screenshot feedback copilot share',
      },
    ],
  },
  {
    label: 'This browser',
    pages: [
      {
        id: 'browser',
        label: 'Appearance & notifications',
        keywords: 'theme dark light system motion animation reduced notifications notify push alert alerts',
      },
    ],
  },
] as const satisfies readonly {
  label: string;
  pages: readonly { id: string; label: string; keywords: string }[];
}[];

export type SettingsPage = (typeof SETTINGS_GROUPS)[number]['pages'][number]['id'];
type Group = (typeof SETTINGS_GROUPS)[number];
type Page = Group['pages'][number];

export const SETTINGS_PAGES: readonly (Page & { group: Group })[] = SETTINGS_GROUPS.flatMap((group) =>
  group.pages.map((page) => ({ ...page, group })),
);

/** Where a page is: its group and label, or its label alone for a page that is its own group (Features). */
export function pagePath(page: Page & { group: Group }): string {
  return page.group.label === page.label ? page.label : `${page.group.label} › ${page.label}`;
}

/** Every word of the query is in the page's group, label, keywords or current values. */
export function pageMatches(page: Page & { group: Group }, query: string, summary = ''): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const text = [page.group.label, page.label, page.keywords, summary].join(' ').toLowerCase();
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

/** The page a setting was on before, by the setting's id: its words still qualify it, as those of its page do. */
const FORMER_PLACES: Record<string, string> = {
  'ci-fix-loop': 'accounts github copilot pipelines and reviews',
  'review-feedback': 'accounts github copilot pipelines and reviews',
  'merge-when-green': 'accounts github copilot pipelines and reviews',
  'gitlab-auto': 'accounts gitlab',
  'decision-model': 'models',
};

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
    const place = `${path} ${FORMER_PLACES[id] ?? ''}`.toLowerCase();
    if (!words.some((w) => text.includes(w)) || !words.every((w) => text.includes(w) || place.includes(w))) return;
    const terms = words.filter((w) => ![place, label, aliases].join(' ').toLowerCase().includes(w));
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
        'flex min-h-0 shrink-0 flex-col gap-2 overflow-y-auto overflow-x-hidden overscroll-contain px-3',
        list ? 'w-full pb-6' : 'w-64 pb-4',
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
                [list && summary[page.id] && `${id}-${page.id}-values`, mark && `${id}-${page.id}-mark`]
                  .filter(Boolean)
                  .join(' ') || undefined;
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
                      on && 'bg-tint-selected font-semibold text-ink hover:bg-tint-selected forced-chosen',
                    )}
                  >
                    {lead && <SlidersHorizontal aria-hidden="true" className="size-4 shrink-0" />}
                    <span className={cn('flex min-w-0 flex-1 flex-col py-1', lead && 'font-medium text-ink')}>
                      <span className="truncate">{page.label}</span>
                      {list && summary[page.id] && (
                        <span
                          id={`${id}-${page.id}-values`}
                          aria-hidden="true"
                          className="line-clamp-2 text-caption text-muted"
                        >
                          {summary[page.id]}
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
        className={cn(
          'pointer-events-none sticky -mt-2 flex shrink-0 items-end justify-end bg-linear-to-t from-canvas text-caption text-muted forced-colors:bg-[Canvas]',
          list ? '-bottom-6 -mb-6 h-6' : '-bottom-4 -mb-4 h-4',
        )}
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
