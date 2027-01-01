// The one form of each page of the work column (DESIGN.md Pages of the work column): Nodaic's page of a narrow column,
// with a search in its head, the counts that filter, and the line between what the page is and what it lists.

import { CountFilter, IconButton, PanePage, SearchInput, Separator, Text, type CountOption } from '@nodaic/ui';
import { Search } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { keysTaken } from '../../lib/overlays';
import { focusLost } from '../ui/side-panel';

/** What the column gives to each page. */
export interface PageFrame {
  onBack: () => void;
  /** What opened the page: it gets the focus back. */
  opener: RefObject<HTMLElement | null>;
}

/** Runs `close` for Escape, once: a part inside that is open takes the key first, and what is around stays. */
const closes = (e: KeyboardEvent, close: () => void) => {
  // React also gives the keys of a window that opened from here.
  if (e.key !== 'Escape' || e.defaultPrevented || !e.currentTarget.contains(e.target as Node)) return;
  e.preventDefault();
  close();
};

export function ColumnPage<Filter extends string = string>({
  title,
  onBack,
  opener,
  search,
  tools,
  counts,
  children,
}: Readonly<
  PageFrame & {
    title: string;
    /** `query` is null while the search is closed. */
    search?: { label: string; query: string | null; onQuery: (query: string | null) => void };
    /** What the head has at its end, in place of a search. */
    tools?: ReactNode;
    /** The counts of the list. A press shows only these. */
    counts?: { options: CountOption<Filter>[]; value: Filter | null; onValue: (value: Filter | null) => void };
    children: ReactNode;
  }
>) {
  const page = useRef<HTMLElement>(null);
  const goBack = useEffectEvent(onBack);
  // A control that went away, or a press on plain text, leaves the focus nowhere: Escape still goes back from the page.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || keysTaken()) return;
      if (e.target !== document.body || focusLost(page.current)) return;
      e.preventDefault();
      goBack();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  const field = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const seek = (open: boolean) => {
    flushSync(() => search?.onQuery(open ? '' : null));
    (open ? field : button).current?.focus();
  };
  const searching = !!search && search.query !== null;
  return (
    <PanePage
      ref={page}
      title={title}
      onBack={onBack}
      opener={opener}
      onKeyDown={(e) => closes(e, onBack)}
      tools={
        search ? (
          <IconButton
            ref={button}
            label={search.label}
            size="small"
            tone="neutral"
            aria-expanded={searching}
            onClick={() => seek(!searching)}
          >
            <Search />
          </IconButton>
        ) : (
          tools
        )
      }
    >
      {searching && (
        <div className="px-3 pb-2">
          <SearchInput
            ref={field}
            label={search.label}
            placeholder={search.label}
            value={search.query!}
            onChange={(e) => search.onQuery(e.target.value)}
            onKeyDown={(e) => closes(e, () => seek(false))}
          />
        </div>
      )}
      {counts && counts.options.length > 0 && (
        <CountFilter
          label="Show only"
          options={counts.options}
          value={counts.value}
          onValueChange={counts.onValue}
          // The head takes the first 4px that a finger needs of them.
          className="pointer-coarse:mt-1"
        />
      )}
      {(searching || !!counts?.options.length) && <PageLine className="mt-2" />}
      <div className="flex flex-col px-4.5 pb-4">{children}</div>
    </PanePage>
  );
}

/** The line between two parts of a page. */
export const PageLine = ({ className }: Readonly<{ className?: string }>) => (
  <div className={className}>
    <Separator className="mx-2" />
  </div>
);

/** A part of a page that is no list of messages: the line above it, its name with what it says in short, and what it does. */
export function PageSection({
  label,
  end,
  action,
  children,
}: Readonly<{ label: string; end?: ReactNode; action?: ReactNode; children?: ReactNode }>) {
  return (
    <section aria-label={label} className="flex min-w-0 flex-col pb-3">
      <PageLine className="-mx-4.5 mb-1.5" />
      <div className="flex min-h-8 items-center gap-2.5 py-1">
        <h3 className="shrink-0">
          <Text as="span" size="m" strong>
            {label}
          </Text>
        </h3>
        {end !== undefined && (
          <Text size="s" tone="neutral" numeric className={action ? 'min-w-0 flex-1' : 'min-w-0 flex-1 text-right'}>
            {end}
          </Text>
        )}
        {action}
      </div>
      <div className="flex flex-col gap-2">{children}</div>
    </section>
  );
}
