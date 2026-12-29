import { Row } from '@nodaic/ui';
import { AppWindow, CheckCircle2, CircleDashed, CircleDot, CircleX, GitPullRequest } from 'lucide-react';
import { memo, useContext, type ReactNode } from 'react';
import type { EvidenceCheck, IssueRef, Ship } from '../../api';
import { useApi } from '../../ApiContext';
import { cn } from '../../lib/cn';
import { issueHost, threadIssueName } from '../../lib/issues';
import { shipStuck, shipWords } from '../../lib/ship';
import { ArtifactsRevisionContext, usePreview } from '../../lib/previewContext';
import { useArtifacts, versionTarget } from '../../lib/useArtifacts';
import { clockTime } from '../common';
import { GitLabItemsContext, KindGlyph, PipelineNote, PipelineView, hasGitLab, pipelineNote } from '../GitLabStrip';
import { Popover } from '../ui/popover';
import { SECTION, ROW, RIGHT, GLYPH } from './parts';
import { statusLabel } from '../../lib/words';

/** The rows of the checks and links section, each only when the Thread has it. */
export interface WorkLinks {
  checks?: { outcome: EvidenceCheck['outcome']; words: string; at?: string };
  pages: number;
  issue?: IssueRef;
  ship?: Ship;
}

/** What opens from the column: Changes (on a file, or the first), the evidence, published pages. */
export interface WorkActions {
  openChanges: (path?: string) => void;
  openEvidence: () => void;
  toggleArtifacts: () => void;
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
        <Row
          size="small"
          className={ROW}
          level={1}
          end={
            <>
              <span className={RIGHT}>v{newest.version}</span>
              <span className="sr-only">. Open the page</span>
            </>
          }
          onClick={(e) => preview?.(versionTarget(api, sessionId, page, newest), e.currentTarget)}
        >
          {page.title}{' '}
        </Row>
      </li>
    );
  });
}

/** Whether the checks and links section has something of this Thread's own. */
export function hasLinks(links: WorkLinks, gitlab: boolean) {
  return !!(links.checks || links.pages || links.issue || links.ship || gitlab);
}

/**
 * The checks and links, without a head: the finished turn's checks with their time (they open Changes, where the
 * evidence is), the branch's merge requests and pipeline, the issue the Thread started from and published pages. Rows only for what exists.
 */
export const LinksSection = memo(function LinksSection({
  sessionId,
  links,
  actions,
}: Readonly<{
  sessionId: string;
  links: WorkLinks;
  actions: WorkActions;
}>) {
  const gl = useContext(GitLabItemsContext);
  const mrs = (gl?.state.merge_requests ?? [])
    .filter((mr) => mr.web_url !== links.ship?.url)
    .sort((a, b) => Number(b.state === 'opened') - Number(a.state === 'opened') || b.iid - a.iid);
  const pipeline = gl?.state.pipeline;
  if (!hasLinks(links, hasGitLab(gl?.state))) return null;
  const { checks, pages, issue, ship } = links;
  // The Ship's request leads, with its state in place of the host's word for it.
  const shipName = ship?.ref ? ship.ref.charAt(0).toUpperCase() + ship.ref.slice(1) : 'Ship';
  const shipState = ship ? shipWords(ship) : '';
  // A state too long for the line goes below the name.
  const shipRow = {
    size: 'small',
    className: ROW,
    mark: <GitPullRequest aria-hidden="true" className={cn(GLYPH, 'text-faint')} />,
    detail: shipState,
    detailPlace: 'beside',
    children: <>{shipName} </>,
  } as const;
  const linkRow = (
    key: string,
    href: string,
    glyph: ReactNode,
    text: ReactNode,
    right?: ReactNode,
    title?: string,
    more?: string,
  ) => (
    <li key={key}>
      <Row
        size="small"
        className={ROW}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        title={title}
        mark={glyph}
        end={
          right !== undefined || more ? (
            <>
              {right !== undefined && <span className={RIGHT}>{right}</span>}
              {more && <span className="sr-only">, {more}</span>}
            </>
          ) : undefined
        }
      >
        {text}{' '}
      </Row>
    </li>
  );
  const buttonRow = (key: string, glyph: ReactNode, text: string, onClick: () => void, right?: number) => (
    <li key={key}>
      <Row size="small" className={ROW} mark={glyph} end={right} onClick={onClick}>
        {text}{' '}
      </Row>
    </li>
  );
  return (
    <section data-work-section="links" aria-label="Checks and links" className={SECTION}>
      <ul className="flex flex-col">
        {checks && (
          <li>
            <Row
              size="small"
              className={ROW}
              mark={CHECK_MARK[checks.outcome]}
              end={
                <>
                  {checks.at && <span className={RIGHT}>{clockTime(checks.at)}</span>}
                  <span className="sr-only">. Show the evidence</span>
                </>
              }
              onClick={actions.openEvidence}
            >
              {checks.words}{' '}
            </Row>
          </li>
        )}
        {ship && (
          <li>
            {ship.url ? (
              <Row {...shipRow} href={ship.url} target="_blank" rel="noopener noreferrer" />
            ) : (
              <Row {...shipRow} />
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
              mr.title,
            ),
          )}
        {pipeline && gl && (
          <li>
            <Popover.Root>
              <Popover.Trigger
                id="branch-pipeline"
                render={
                  <Row
                    size="small"
                    className={ROW}
                    mark={
                      <KindGlyph
                        r={{ kind: 'pipeline', id: pipeline.id }}
                        state={pipeline.status}
                        className="size-3.5"
                      />
                    }
                    end={statusLabel(pipeline.status)}
                  >
                    {`Pipeline #${pipeline.id} `}
                  </Row>
                }
              />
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
            <PipelineNote className={ROW} />
          </li>
        )}
        {issue &&
          linkRow(
            'issue',
            issue.url,
            <CircleDot aria-hidden="true" />,
            `Issue ${threadIssueName(issue)}`,
            undefined,
            undefined,
            `where this thread started, opens on ${issueHost(issue.url)}`,
          )}
        {pages > 0 && buttonRow('pages', <AppWindow />, 'Published pages', actions.toggleArtifacts, pages)}
        {pages > 0 && <PageRows sessionId={sessionId} />}
      </ul>
    </section>
  );
});
