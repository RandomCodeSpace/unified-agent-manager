import {
  AppWindow,
  ChartLine,
  CheckCircle2,
  CircleDashed,
  CircleDot,
  CircleX,
  FileText,
  GitPullRequest,
  MessagesSquare,
} from 'lucide-react';
import { memo, useContext, useId, useState, type ReactNode } from 'react';
import type { EvidenceCheck, SessionDetail, Ship, SpecFeature, SpecIssueRef, SpecTool } from '../../api';
import { useApi } from '../../ApiContext';
import { cn } from '../../lib/cn';
import { issueHost } from '../../lib/issues';
import { shipStuck, shipWords } from '../../lib/ship';
import { ArtifactsRevisionContext, usePreview } from '../../lib/previewContext';
import { SPEC_TOOL_LABEL, headerWords } from '../../lib/spec';
import { useArtifacts, versionTarget } from '../../lib/useArtifacts';
import { clockTime } from '../common';
import { GitLabItemsContext, KindGlyph, PipelineNote, PipelineView, hasGitLab, pipelineNote } from '../GitLabStrip';
import { LinkedReader, useLinks } from '../Messages';
import { PHONE } from '../ui/dialog';
import { Popover } from '../ui/popover';
import { SECTION, ROW, RIGHT, GLYPH } from './parts';
import { statusLabel } from '../../lib/words';

/** The rows of the checks and links section, each only when the Thread has it. */
export interface WorkLinks {
  checks?: { outcome: EvidenceCheck['outcome']; words: string; at?: string };
  pages: number;
  charts: number;
  spec?: { tool: SpecTool; feature: SpecFeature } | null;
  issue?: SpecIssueRef;
  ship?: Ship;
}

/** What opens from the column: Changes (on a file, or the first), the evidence, published pages, pinned charts, the spec feature. */
export interface WorkActions {
  openChanges: (path?: string) => void;
  openEvidence: () => void;
  toggleArtifacts: () => void;
  toggleCharts: () => void;
  toggleSpec: () => void;
}

const CHECK_MARK = {
  pass: <CheckCircle2 aria-hidden="true" className={cn(GLYPH, 'text-success')} />,
  fail: <CircleX aria-hidden="true" className={cn(GLYPH, 'text-error')} />,
  unclear: <CircleDashed aria-hidden="true" className={cn(GLYPH, 'text-warning')} />,
  running: <CircleDashed aria-hidden="true" className={cn(GLYPH, 'text-muted')} />,
};

/** The rows under Published pages, newest first; the panel behind that row has the rest and the older versions. */
const PAGE_ROWS = 5;

/** The Thread's published pages by title and newest version; a press opens the page. */
function PageRows({ sessionId }: Readonly<{ sessionId: string }>) {
  const api = useApi();
  const preview = usePreview();
  const { list } = useArtifacts(sessionId, useContext(ArtifactsRevisionContext));
  return list?.slice(0, PAGE_ROWS).map((page) => {
    const newest = page.versions.at(-1)!;
    return (
      <li key={page.id}>
        <button
          type="button"
          aria-label={`Open ${page.title}, version ${newest.version}`}
          className={cn(ROW, 'items-center pl-5.5')}
          onClick={(e) => preview?.(versionTarget(api, sessionId, page, newest), e.currentTarget)}
        >
          <span className="min-w-0 flex-1 truncate text-body">{page.title}</span>
          <span className={RIGHT}>v{newest.version}</span>
        </button>
      </li>
    );
  });
}

/** Whether the checks and links section has something of this Thread's own: the Project's pinned charts alone open no column. */
export function hasLinks(links: WorkLinks, gitlab: boolean, linked: boolean) {
  return !!(links.checks || links.pages || links.spec || links.issue || links.ship || gitlab || linked);
}

/**
 * The checks and links, without a head: the finished turn's checks with their time (they open Changes, where the
 * evidence is), the branch's merge requests and pipeline, the issue the Thread started from, published pages, pinned charts, the spec feature, and the linked threads. Rows only for what exists.
 */
export const LinksSection = memo(function LinksSection({
  session,
  links,
  actions,
}: Readonly<{
  /** The Thread, kept while what the linked threads read of it is unchanged. */
  session: SessionDetail;
  links: WorkLinks;
  actions: WorkActions;
}>) {
  const gl = useContext(GitLabItemsContext);
  const linked = useLinks(session.id);
  const [linkedReader, setLinkedReader] = useState<{ open: boolean; phone: boolean; anchor: HTMLElement } | null>(null);
  if (linkedReader && !linked.available) setLinkedReader(null);
  const readerId = useId();
  const mrs = (gl?.state.merge_requests ?? [])
    .filter((mr) => mr.web_url !== links.ship?.url)
    .sort((a, b) => Number(b.state === 'opened') - Number(a.state === 'opened') || b.iid - a.iid);
  const pipeline = gl?.state.pipeline;
  if (!links.charts && !hasLinks(links, hasGitLab(gl?.state), linked.available)) return null;
  const { checks, pages, charts, spec, issue, ship } = links;
  // The Ship's request leads, with its state in place of the host's word for it.
  const shipName = ship?.ref ? ship.ref.charAt(0).toUpperCase() + ship.ref.slice(1) : 'Ship';
  const shipState = ship ? shipWords(ship) : '';
  // A state too long for the line goes below the name.
  const shipRow = (
    <>
      <GitPullRequest aria-hidden="true" className={cn(GLYPH, 'text-faint')} />
      <span className="flex min-w-0 flex-1 flex-wrap items-baseline">
        <span className="max-w-full truncate text-body">{shipName}</span>
        <span className={RIGHT}>{shipState}</span>
      </span>
    </>
  );
  const linkRow = (
    key: string,
    href: string,
    glyph: ReactNode,
    text: ReactNode,
    right?: ReactNode,
    label?: string,
    title?: string,
  ) => (
    <li key={key}>
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={label}
        title={title}
        className={cn(ROW, 'items-center')}
      >
        <span
          aria-hidden="true"
          className="flex size-3.5 shrink-0 items-center justify-center text-faint [&_svg]:size-3.5"
        >
          {glyph}
        </span>
        <span className="min-w-0 flex-1 truncate text-body">{text}</span>
        {right !== undefined && <span className={RIGHT}>{right}</span>}
      </a>
    </li>
  );
  const buttonRow = (key: string, glyph: ReactNode, text: string, onClick: () => void, right?: number) => (
    <li key={key}>
      <button
        type="button"
        aria-label={right === undefined ? text : `${text}, ${right}`}
        className={cn(ROW, 'items-center')}
        onClick={onClick}
      >
        <span
          aria-hidden="true"
          className="flex size-3.5 shrink-0 items-center justify-center text-faint [&_svg]:size-3.5"
        >
          {glyph}
        </span>
        <span className="min-w-0 flex-1 truncate text-body">{text}</span>
        {right !== undefined && <span className={RIGHT}>{right}</span>}
      </button>
    </li>
  );
  return (
    <section data-work-section="links" aria-label="Checks and links" className={SECTION}>
      <ul className="flex flex-col">
        {checks && (
          <li>
            <button
              type="button"
              className={cn(ROW, 'items-center')}
              aria-label={`${checks.words}. Show the evidence`}
              onClick={actions.openEvidence}
            >
              {CHECK_MARK[checks.outcome]}
              <span className="min-w-0 flex-1 truncate text-body">{checks.words}</span>
              {checks.at && <span className={RIGHT}>{clockTime(checks.at)}</span>}
            </button>
          </li>
        )}
        {ship && (
          <li>
            {ship.url ? (
              <a
                href={ship.url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`${shipName}: ${shipState.toLowerCase()}`}
                className={ROW}
              >
                {shipRow}
              </a>
            ) : (
              <div className="flex items-start gap-2 py-1 text-ui pointer-coarse:py-3">{shipRow}</div>
            )}
          </li>
        )}
        {ship && shipStuck({ ship }) && (
          <li className="py-1 pl-5.5 text-caption text-attention first-letter:uppercase [overflow-wrap:anywhere]">
            {ship.reason}
          </li>
        )}
        {mrs
          .slice(0, 3)
          .map((mr) =>
            linkRow(
              `mr:${mr.iid}`,
              mr.web_url,
              <KindGlyph r={{ kind: 'mr', id: mr.iid }} draft={mr.draft} className="size-3.5" />,
              `Merge request !${mr.iid}`,
              mr.draft && mr.state === 'opened' ? 'Draft' : statusLabel(mr.state),
              `Merge request !${mr.iid}: ${mr.draft && mr.state === 'opened' ? 'draft' : statusLabel(mr.state).toLowerCase()}`,
              mr.title,
            ),
          )}
        {pipeline && gl && (
          <li>
            <Popover.Root>
              <Popover.Trigger
                render={
                  <button
                    id="branch-pipeline"
                    type="button"
                    className={cn(ROW, 'items-center')}
                    aria-label={`Pipeline #${pipeline.id}: ${statusLabel(pipeline.status).toLowerCase()}`}
                  />
                }
              >
                <span className="flex size-3.5 shrink-0 items-center justify-center">
                  <KindGlyph r={{ kind: 'pipeline', id: pipeline.id }} state={pipeline.status} className="size-3.5" />
                </span>
                <span className="min-w-0 flex-1 truncate text-body">{`Pipeline #${pipeline.id}`}</span>
                <span className={RIGHT}>{statusLabel(pipeline.status)}</span>
              </Popover.Trigger>
              <Popover.Content
                aria-label={`Pipeline #${pipeline.id}`}
                side="left"
                align="start"
                sideOffset={8}
                className="max-h-(--available-height) w-md gap-3 overflow-y-auto p-3"
              >
                <PipelineView gl={gl} />
              </Popover.Content>
            </Popover.Root>
          </li>
        )}
        {pipelineNote(gl?.state) && (
          <li>
            <PipelineNote className={cn(ROW, 'items-center')} />
          </li>
        )}
        {issue &&
          linkRow(
            'issue',
            issue.url,
            <CircleDot aria-hidden="true" />,
            `Issue #${issue.iid}`,
            undefined,
            `From ${issueHost(issue.url)} issue #${issue.iid}, opens on ${issueHost(issue.url)}`,
          )}
        {pages > 0 && buttonRow('pages', <AppWindow />, 'Published pages', actions.toggleArtifacts, pages)}
        {pages > 0 && <PageRows sessionId={session.id} />}
        {charts > 0 && buttonRow('charts', <ChartLine />, 'Pinned charts', actions.toggleCharts, charts)}
        {spec &&
          buttonRow(
            'spec',
            <FileText />,
            `${SPEC_TOOL_LABEL[spec.tool]}: ${headerWords(spec.feature)}`,
            actions.toggleSpec,
          )}
        {linked.available && (
          <li>
            <button
              type="button"
              aria-haspopup="dialog"
              aria-expanded={linkedReader?.open === true}
              aria-label={`Linked threads, ${linked.count}${linked.waiting ? `, ${linked.waiting} waiting` : ''}`}
              className={cn(ROW, 'items-center')}
              onClick={(e) =>
                setLinkedReader({ open: true, phone: window.matchMedia(PHONE).matches, anchor: e.currentTarget })
              }
            >
              <MessagesSquare
                aria-hidden="true"
                className={cn('size-3.5 shrink-0', linked.waiting ? 'text-attention' : 'text-faint')}
              />
              <span className="min-w-0 flex-1 truncate text-body">Linked threads</span>
              <span className={cn(RIGHT, linked.waiting > 0 && 'text-attention')}>
                {linked.count}
                {linked.waiting > 0 && ` · ${linked.waiting} waiting`}
              </span>
            </button>
          </li>
        )}
      </ul>
      {linkedReader && (
        <LinkedReader
          id={readerId}
          open={linkedReader.open}
          phone={linkedReader.phone}
          anchor={linkedReader.anchor}
          session={session}
          onClose={() => setLinkedReader((r) => r && { ...r, open: false })}
          onClosed={() => setLinkedReader(null)}
        />
      )}
    </section>
  );
});
