import {
  ArchiveIcon,
  BellIcon,
  ChartIcon,
  ChecklistIcon,
  ChoiceList,
  DatabaseIcon,
  GaugeIcon,
  GitBranchIcon,
  KeyIcon,
  LaptopIcon,
  MessageIcon,
  PlusIcon,
  ProcessorIcon,
  PullRequestIcon,
  Row,
  RowList,
  SearchInput,
  SparkIcon,
  SunIcon,
  Text,
  UserIcon,
} from '@nodaic/ui';
import { useMemo, useRef, type KeyboardEvent, type ReactElement, type ReactNode } from 'react';
import type { Settings } from '../api';
import type { SettingsPlace } from '../lib/useViewState';
import { Note, useMedia } from './common';

/**
 * The pages of Settings in their fixed order (DESIGN.md Settings view); `first` starts a group. `keywords` are words a
 * page holds that its label does not say, for Find a setting, with the names that the page had before.
 */
export const SETTINGS_PAGES = [
  {
    id: 'features',
    label: 'Features',
    icon: <ChecklistIcon />,
    keywords:
      'feature features switch on off enable disable high risk check gate command messaging message messages threads each other uam_send autopilot unattended my browser edge chrome my computer powershell windows event events trigger triggers routines issue label pipeline backup backups export import restore major spec kit merge green launch confirmation',
  },
  {
    id: 'new-threads',
    label: 'New threads',
    icon: <PlusIcon />,
    keywords:
      'model effort reasoning context size long mode safe compact compaction threshold default start open issue issues github gitlab gh glab output style styles tone concise brief verbose length formatting writing simplified technical english ste asd-ste100 library agents write',
  },
  {
    id: 'conversation',
    label: 'Conversation',
    icon: <MessageIcon />,
    keywords:
      'composer enter send now after this turn queue steer suggest suggested replies keyboard goal retry failed turns rate limit context full thread direct requests settle fusion resume interrupted',
  },
  {
    id: 'worktrees',
    label: 'Projects and worktrees',
    icon: <GitBranchIcon />,
    keywords:
      'default project location folder folders directory home path worktree disk space free size branch branches prefix name remove clean settle setup check command',
  },
  {
    id: 'archived',
    label: 'Archived threads',
    icon: <ArchiveIcon />,
    keywords: 'archive read-only delete export run again old unarchive',
  },
  {
    id: 'git',
    label: 'Git and pipelines',
    icon: <PullRequestIcon />,
    first: true,
    keywords:
      'commit commits message conventional pull request requests pr merge mr title description co-author coauthor co-authored-by trailer attribution rules agents pipeline ci checks actions failed fix loop back investigate investigation automatic utility gh glab github gitlab review reviews comments feedback ship',
  },
  {
    id: 'models',
    label: 'Models',
    icon: <ProcessorIcon />,
    keywords:
      'hide show hidden visible menu subagent subagents fallback allow list token costs cost price prices usd dollars tokens cache input output estimate offer menus custom providers provider byom api key keys endpoint openai compatible base url ollama environment variable openai-compatible endpoints',
  },
  {
    id: 'background',
    label: 'Background AI',
    icon: <SparkIcon />,
    keywords:
      'utility model cheapest none titles title daily limit calls budget paused credits log suggested replies drafts decision settle check classification icon retitle',
  },
  {
    id: 'accounts',
    label: 'Accounts',
    icon: <UserIcon />,
    first: true,
    keywords:
      'github copilot sign in sign out login token account change link unlink cli update version gh sign-in server glab gitlab host instance personal access pat credential manager gcm environment scopes permissions expiry expires access authentication runtime restart',
  },
  {
    id: 'computer',
    label: 'Browser and computer',
    icon: <LaptopIcon />,
    keywords:
      'my edge chrome remote debugging port 9222 forward forwarding ssh tunnel allow connect disconnect web page mail outlook teams server headless chromium playwright windows powershell commands command script key allowed list rule history 9223',
  },
  {
    id: 'health',
    label: 'Health',
    icon: <GaugeIcon />,
    first: true,
    keywords:
      'doctor diagnose diagnostic diagnosis problem trouble broken status check version node git gh glab proxy certificate boot systemd disk log error report support works needs look restart restarting update binary uam',
  },
  {
    id: 'access',
    label: 'Access',
    icon: <KeyIcon />,
    keywords:
      'log out logout sign out session browsers lost device token domain domains trusted allow list csp intranet uam',
  },
  {
    id: 'alerts',
    label: 'Alerts',
    icon: <BellIcon />,
    keywords:
      'alert webhook web hook url address ntfy slack teams script send notify notification notifications notice message push test phone',
  },
  {
    id: 'backups',
    label: 'Backups',
    icon: <DatabaseIcon />,
    keywords:
      'backup export import restore move machine migrate upload download archive passphrase projects settings another',
  },
  {
    id: 'stats',
    label: 'Session stats',
    icon: <ChartIcon />,
    keywords:
      'statistics usage counts sessions history prompts turns tools failures errors permissions stops screenshot feedback copilot share',
  },
  {
    id: 'look',
    label: 'Appearance',
    icon: <SunIcon />,
    first: true,
    keywords: 'look paper transit theme dark light system motion animation reduced this browser',
  },
] as const satisfies readonly { id: string; label: string; icon: ReactElement; first?: true; keywords: string }[];

export type SettingsPage = (typeof SETTINGS_PAGES)[number]['id'];
type Page = (typeof SETTINGS_PAGES)[number];

/** What turns a page on, where it belongs to features that can be off. A page of no other feature has nothing to show then. */
const FEATURES: Partial<Record<SettingsPage, (s: Settings) => unknown>> = {
  computer: (s) => s.my_browser || s.my_computer,
  backups: (s) => s.backups,
};
/** The pages that there are now: a feature that is off shows no page. Features has its switch. */
export const shownPages = (settings: Settings) =>
  SETTINGS_PAGES.filter(({ id }) => FEATURES[id]?.(settings) ?? !(id in FEATURES));

/** Where the content of the pages from before is now: for addresses that were kept, and for the pages that the service names. */
const FORMER: Record<string, SettingsPage> = {
  'new-tasks': 'new-threads',
  composer: 'conversation',
  'output-styles': 'new-threads',
  pipelines: 'git',
  providers: 'models',
  'background-ai': 'background',
  copilot: 'accounts',
  gitlab: 'accounts',
  uam: 'health',
  'my-browser': 'computer',
  'my-computer': 'computer',
  'session-stats': 'stats',
  browser: 'look',
};

/** The page that `name` means, a present or a former one; with `settings`, only one that there is now. */
export function settingsPage(name: string, settings?: Settings): SettingsPage | undefined {
  const page = SETTINGS_PAGES.find(({ id }) => id === name)?.id ?? FORMER[name];
  return settings && !shownPages(settings).some(({ id }) => id === page) ? undefined : page;
}

/** Every word of the query is in the page's label, keywords or current values. */
export function pageMatches(page: Page, query: string, summary = ''): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const text = [page.label, page.keywords, summary].join(' ').toLowerCase();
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

/** The pages a setting was on before, by the setting's id: their words still qualify it, as those of its page do. */
const FORMER_PLACES: Record<string, string> = {
  'allow-all-launch': 'threads conversation',
  'ci-fix-loop': 'accounts github copilot pipelines and reviews',
  'review-feedback': 'accounts github copilot pipelines and reviews',
  'merge-when-green': 'accounts github copilot pipelines and reviews',
  'gitlab-auto': 'accounts gitlab pipelines and reviews',
  'decision-model': 'models',
  'trusted-domains': 'uam server',
  'logout-others': 'uam server',
  'access-token': 'uam server',
  notify: 'appearance & this browser',
};

/** What can be found of a setting. */
interface SettingEntry extends Omit<SettingResult, 'option'> {
  aliases: string;
  options: readonly string[];
  /** All of it in small letters, and where it stands. */
  text: string;
  place: string;
}

/** Collects the settings that a search can find. */
export function settingEntries() {
  const entries: SettingEntry[] = [];
  function add(
    page: SettingsPage,
    id: string,
    label: string,
    aliases = '',
    current?: string | boolean,
    options: readonly string[] = [],
  ) {
    const path = SETTINGS_PAGES.find((p) => p.id === page)!.label;
    const value = typeof current === 'boolean' ? (current ? 'On' : 'Off') : current;
    const text = [label, aliases, value, ...options].join(' ').toLowerCase();
    const place = `${path} ${FORMER_PLACES[id] ?? ''}`.toLowerCase();
    entries.push({ page, path, id, label, aliases, current: value, options, text, place });
  }
  return { add, entries };
}

/** A page name can qualify a setting, but words from unrelated controls must never combine into a hit. */
export function matchSettings(entries: readonly SettingEntry[], query: string): SettingResult[] {
  const words = query
    .toLowerCase()
    .split(/[\s/]+/)
    .filter(Boolean);
  return entries
    .filter(
      ({ text, place }) =>
        words.some((w) => text.includes(w)) && words.every((w) => text.includes(w) || place.includes(w)),
    )
    .map(({ page, path, id, label, aliases, current, options, place }) => {
      const terms = words.filter((w) => ![place, label, aliases].join(' ').toLowerCase().includes(w));
      const option = terms.length ? options.find((o) => terms.every((w) => o.toLowerCase().includes(w))) : undefined;
      return { page, path, id, label, option, current };
    });
}

/** What a page says at the end of its row: that it needs the owner. */
export interface PageWord {
  /** One or two words. */
  text: string;
  tone: 'attention' | 'danger';
  /** The complete sentence. */
  title: string;
}

/** Below this height the rows of the list are lower, so that all pages are in view. */
const LOW = '(height < 720px)';

/**
 * The list of the pages: Find a setting, then all `pages`, which never change their order. On a phone (`list`) it is the
 * first view, each page with its state under its name.
 */
export function SettingsList({
  pages,
  current,
  results,
  matches,
  query,
  onQuery,
  onOpen,
  onClose,
  words,
  states,
  list,
}: Readonly<{
  pages: readonly Page[];
  /** The open page. */
  current: SettingsPage | null;
  /** What the search found: settings, then the pages that match by their own words. */
  results: SettingResult[];
  matches: readonly Page[];
  query: string;
  onQuery: (query: string) => void;
  onOpen: (at: SettingsPlace) => void;
  onClose: () => void;
  words: Partial<Record<SettingsPage, PageWord>>;
  states: Partial<Record<SettingsPage, string>>;
  list: boolean;
}>) {
  const field = useRef<HTMLInputElement>(null);
  const low = useMedia(LOW);
  const searching = !!query.trim();
  const options = useMemo(
    () => [
      ...results.map((result) => ({
        value: `${result.page}/${result.id}`,
        // What a screen reader says: all that the row shows.
        label: [result.path, result.label, result.current && `Now: ${result.current}`].filter(Boolean).join(' '),
        content: <Result result={result} />,
      })),
      ...matches.map((page) => ({
        value: page.id,
        label: `${page.label}, page`,
        content: <Found title={page.label} place="Page" />,
      })),
    ],
    [results, matches],
  );
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    // Escape clears the search first; in an empty field it closes Settings.
    if (event.nativeEvent.isComposing || event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    if (query) onQuery('');
    else onClose();
  }
  return (
    <nav aria-label="Settings pages" className="flex min-h-0 flex-1 flex-col">
      <div className={list ? 'shrink-0 px-4 pt-2.5 pb-1' : 'flex h-11 shrink-0 items-center px-2'}>
        <SearchInput
          ref={field}
          label="Find a setting"
          placeholder="Find a setting"
          spellCheck={false}
          autoComplete="off"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          onKeyDown={onKeyDown}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-2">
        {!searching && (
          <RowList label="All pages">
            {pages.map((page) => {
              const word = words[page.id];
              return (
                <Row
                  key={page.id}
                  href={`#settings/${page.id}`}
                  data-settings-page={page.id}
                  size={low && !list ? 'small' : 'medium'}
                  className={'first' in page ? (low || list ? 'mt-2' : 'mt-3') : undefined}
                  chosen={page.id === current}
                  chosenAs="page"
                  mark={page.icon}
                  center={list}
                  detail={list && states[page.id] !== word?.text ? states[page.id] : undefined}
                  end={
                    word && (
                      <Text as="span" size="xs" tone={word.tone} title={word.title}>
                        {word.text}
                      </Text>
                    )
                  }
                  arrow={list}
                  onClick={(e) => {
                    // A press with a key or the middle button opens the address in a tab, as any link.
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                    e.preventDefault();
                    onOpen({ page: page.id });
                  }}
                >
                  {page.label}
                </Row>
              );
            })}
          </RowList>
        )}
        {searching && options.length > 0 && (
          <ChoiceList
            label="Matching settings"
            field={field}
            title={`${options.length} ${options.length === 1 ? 'result' : 'results'}`}
            options={options}
            onClear={() => onQuery('')}
            onTake={(target) => {
              const [page, setting] = target.split('/', 2);
              onOpen({ page, setting });
            }}
          />
        )}
        {searching && !options.length && (
          <Note role="status" className="mx-2 pt-2">
            No setting matches “{query.trim()}”.
          </Note>
        )}
      </div>
    </nav>
  );
}

function Found({ title, place, children }: Readonly<{ title: string; place: string; children?: ReactNode }>) {
  return (
    <span className="flex flex-col py-1 whitespace-normal">
      <span className="font-medium">{title} </span>
      <Text as="span" size="s" tone="neutral">
        {place}{' '}
      </Text>
      {children}
    </span>
  );
}

/** A setting that the search found: its name, its page, and what it is set to. */
function Result({ result }: Readonly<{ result: SettingResult }>) {
  return (
    <Found title={result.label} place={result.path}>
      {result.option && result.option !== result.current && (
        <Text as="span" size="s" tone="neutral">
          <span className="font-medium text-ink">{result.option}</span> is an option{' '}
        </Text>
      )}
      {result.current && (
        <Text as="span" size="s" tone="neutral">
          Now: {result.current}
        </Text>
      )}
    </Found>
  );
}
