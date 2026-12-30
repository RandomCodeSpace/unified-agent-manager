import { ChoiceList, Dot, Row, RowGroup, RowList, ScrollArea, SearchInput, Text } from '@nodaic/ui';
import { SlidersHorizontal } from 'lucide-react';
import { useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { cn } from '../lib/cn';
import { Note } from './common';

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
        keywords:
          'look paper transit theme dark light system motion animation reduced notifications notify push alert alerts',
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
  const field = useRef<HTMLInputElement>(null);
  const [active, setActive] = useState<string | null>(null);
  const area = useRef<HTMLElement>(null);
  const groups = SETTINGS_GROUPS.map((group) => ({
    group,
    pages: pages.filter((page) => page.group === group),
  })).filter((g) => g.pages.length);
  const shownPage = results.find((result) => result.id === active)?.page ?? current;
  const options = useMemo(
    () =>
      results.map((result) => ({
        value: result.id,
        // What a screen reader says: all that the row shows.
        label: [result.path, result.label, result.current && `Now · ${result.current}`].filter(Boolean).join(' '),
        content: <Result result={result} />,
      })),
    [results],
  );
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    // The list of results has its own keys. Escape clears the search first; an empty field lets it through (it closes Settings).
    if (event.key === 'Escape' && query) {
      event.preventDefault();
      event.stopPropagation();
      onQuery('');
    }
    if (event.key === 'Enter' && query.trim() && pages.length) {
      event.preventDefault();
      onOpen(pages[0].id);
    }
  }
  return (
    <nav
      aria-label="Settings sections"
      className={cn('flex min-h-0 shrink-0 flex-col gap-2 px-3', list ? 'w-full' : 'w-64')}
    >
      <div className="shrink-0 pt-2">
        <SearchInput
          ref={field}
          label="Find a setting"
          placeholder="Find a setting"
          spellCheck={false}
          autoComplete="off"
          value={query}
          onChange={(e) => {
            area.current?.scrollTo({ top: 0 });
            onQuery(e.target.value);
          }}
          onKeyDown={onKeyDown}
        />
      </div>
      {/* Its rows take the focus, so it is no stop of the Tab key itself. */}
      <ScrollArea
        ref={area}
        label="All pages"
        fade
        more
        tabIndex={-1}
        className="max-h-none min-h-0 flex-1 overscroll-contain"
      >
        {results.length > 0 && (
          <ChoiceList
            label="Matching settings"
            className="mb-2"
            field={field}
            title={`${results.length} ${results.length === 1 ? 'result' : 'results'} · ↑↓ select · ↵ jump`}
            options={options}
            onHighlight={setActive}
            onClear={() => onQuery('')}
            onTake={(target) => onOpen(results.find((result) => result.id === target)!.page, target)}
          />
        )}
        {groups.length === 0 && (
          <Note role="status" className="mx-2">
            No setting matches “{query.trim()}”.
          </Note>
        )}
        <RowList label="Settings pages">
          {groups.map(({ group, pages: items }, at) => {
            // A page that is its own group (Features) stands first with its icon and no heading.
            const lead = items.length === 1 && items[0].label === group.label;
            const rows = items.map((page) => (
              <PageRow
                key={page.id}
                id={`${id}-${page.id}`}
                page={page}
                lead={lead}
                chosen={page.id === shownPage}
                list={list}
                summary={list ? summary[page.id] : undefined}
                mark={attention[page.id]}
                onOpen={onOpen}
              />
            ));
            return lead ? (
              rows
            ) : (
              // The first group follows a page of its own, not a group, which keeps the distance itself.
              <RowGroup key={group.label} fixed title={group.label} className={at === 1 ? 'mt-2' : undefined}>
                {rows}
              </RowGroup>
            );
          })}
        </RowList>
      </ScrollArea>
    </nav>
  );
}

/** A setting that the search found: its page, its name, and what it is set to. */
function Result({ result }: Readonly<{ result: SettingResult }>) {
  return (
    <span className="-mr-1 flex flex-col py-1.5 whitespace-normal">
      <Text as="span" size="s" tone="neutral">
        {result.path}{' '}
      </Text>
      <span className="font-medium">{result.label} </span>
      {result.option && result.option !== result.current && (
        <Text as="span" size="s" tone="neutral">
          <span className="font-medium text-ink">{result.option}</span> is an option{' '}
        </Text>
      )}
      {result.current && (
        <Text as="span" size="s" tone="neutral">
          Now · {result.current}
        </Text>
      )}
    </span>
  );
}

function PageRow({
  id,
  page,
  lead,
  chosen,
  list,
  summary,
  mark,
  onOpen,
}: Readonly<{
  id: string;
  page: Page;
  lead: boolean;
  chosen: boolean;
  list: boolean;
  summary?: string;
  mark?: PageAttention;
  onOpen: (page: SettingsPage) => void;
}>) {
  // The current values and the mark describe the row; the button's name stays the page's.
  const describedBy = [summary && `${id}-values`, mark && `${id}-mark`].filter(Boolean).join(' ') || undefined;
  return (
    <Row
      data-settings-page={page.id}
      chosen={chosen}
      chosenAs="page"
      wrap={list}
      aria-describedby={describedBy}
      onClick={() => onOpen(page.id)}
      mark={lead ? <SlidersHorizontal aria-hidden="true" className="size-4" /> : undefined}
      detail={
        summary ? (
          <span id={`${id}-values`} aria-hidden="true" className="line-clamp-2">
            {summary}
          </span>
        ) : undefined
      }
      end={
        mark && (
          <>
            <Dot tone={mark.tone === 'error' ? 'danger' : 'warning'} />
            <span id={`${id}-mark`} hidden>
              {mark.text}
            </span>
          </>
        )
      }
      arrow={list}
    >
      {page.label}
    </Row>
  );
}
