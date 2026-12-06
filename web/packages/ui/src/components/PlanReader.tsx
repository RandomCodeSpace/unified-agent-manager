import { diffLines } from 'diff';
import { FileText } from 'lucide-react';
import { useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { PlanDraft, PlanReview } from '../api';
import { cn } from '../lib/cn';
import { Markdown, Note } from './common';
import { Key } from './InlinePicker';
import { Button } from './ui/button';
import { PanelFoot, PanelHead, PanelSection } from './ui/panel';
import { AnchoredReader } from './ui/reader';

export function PlanReader({
  id,
  open,
  phone,
  anchor,
  plan,
  error,
  current,
  draft,
  draftError,
  onCurrent,
  onClose,
  onClosed,
}: Readonly<{
  id: string;
  open: boolean;
  phone: boolean;
  anchor: HTMLElement | null;
  plan: PlanReview | null;
  error: string;
  current: boolean;
  draft: PlanDraft | null;
  draftError: string;
  onCurrent?: () => void;
  onClose: () => void;
  onClosed: () => void;
}>) {
  const heading = useRef<HTMLHeadingElement>(null);
  const sheet = phone || !anchor;
  return (
    <AnchoredReader
      id={id}
      open={open}
      sheet={sheet}
      anchor={anchor}
      side="top"
      label="Plan"
      className="w-[600px]"
      sheetClassName="h-[85dvh]"
      initialFocus={heading}
      finalFocus={() => anchor}
      onClose={onClose}
      onClosed={onClosed}
    >
      {(close) => (
        <PlanBody
          plan={plan}
          error={error}
          current={current}
          draft={draft}
          draftError={draftError}
          onCurrent={onCurrent}
          heading={heading}
          close={close}
          sheet={sheet}
        />
      )}
    </AnchoredReader>
  );
}

function PlanBody({
  plan,
  error,
  current,
  draft,
  draftError,
  onCurrent,
  heading,
  close,
  sheet,
}: Readonly<{
  plan: PlanReview | null;
  error: string;
  current: boolean;
  draft: PlanDraft | null;
  draftError: string;
  onCurrent?: () => void;
  heading: RefObject<HTMLHeadingElement | null>;
  close: ReactNode;
  sheet: boolean;
}>) {
  const [changes, setChanges] = useState(false);
  const diff = useMemo(
    () =>
      changes && plan?.previous !== undefined
        ? diffLines(plan.previous, plan.content ?? '', { timeout: 100 })
        : undefined,
    [changes, plan],
  );
  const foot = current ? 'Current draft · This does not replace the reviewed snapshot' : 'Reviewed snapshot';
  return (
    <>
      <PanelHead className={cn('gap-1 pt-2 pb-2 pl-4', sheet ? 'pr-2' : 'pr-3')}>
        <div className="flex min-h-7 min-w-0 items-center gap-2">
          <FileText aria-hidden="true" className="size-4 shrink-0 text-muted" />
          <h2 ref={heading} tabIndex={-1} className="min-w-0 flex-1 truncate text-title text-ink outline-hidden">
            Plan
            {!current && plan?.revision ? (
              <span className="ml-2 text-caption text-muted">Revision {plan.revision}</span>
            ) : null}
          </h2>
          {/* Toggles with fixed names: pressed shows the draft or the changes, released goes back to the reviewed plan. */}
          {onCurrent && (
            <Button size="sm" aria-pressed={current} className="text-caption text-muted" onClick={onCurrent}>
              Current draft
            </Button>
          )}
          {!current && plan?.previous && (
            <Button
              size="sm"
              aria-pressed={changes}
              className="text-caption text-muted"
              onClick={() => setChanges((value) => !value)}
            >
              Show changes
            </Button>
          )}
          {close}
        </div>
      </PanelHead>
      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-4 pt-1 pb-3">
        <PanelSection label={current ? 'Draft' : changes ? 'Changes' : 'Reviewed plan'}>
          {current ? (
            draftError ? (
              <Note tone="warn" role="alert">
                {draftError}
              </Note>
            ) : !draft ? (
              <Note>Loading the current draft…</Note>
            ) : !draft.exists ? (
              <Note>The current draft is missing or was deleted. The reviewed snapshot is still available.</Note>
            ) : (
              <>
                {draft.truncated && <Note tone="warn">The current draft is shortened.</Note>}
                {draft.content ? <Markdown text={draft.content} /> : <Note>The current draft is empty.</Note>}
              </>
            )
          ) : error ? (
            <Note tone="warn" role="alert">
              {error}
            </Note>
          ) : !plan ? (
            <Note>Loading the reviewed plan…</Note>
          ) : (
            <>
              {plan.truncated && (
                <Note tone="warn">This recorded plan is shortened. Do not approve a shortened snapshot.</Note>
              )}
              {plan.previous_unavailable ? (
                <Note tone="warn">The previous reviewed revision is unavailable.</Note>
              ) : (
                plan.previous_truncated && (
                  <Note tone="warn">The previous revision is shortened. These changes are incomplete.</Note>
                )
              )}
              {changes ? (
                diff ? (
                  <pre className="whitespace-pre-wrap break-words font-mono text-code-sm">
                    {diff.map((part, index) => (
                      <span
                        key={index}
                        className={cn(
                          'block',
                          part.added && 'bg-success/10 text-success',
                          part.removed && 'bg-error/10 text-muted line-through',
                        )}
                      >
                        {part.value
                          .split('\n')
                          .filter((line, i, all) => i < all.length - 1 || line)
                          .map((line) => `${part.added ? '+' : part.removed ? '−' : ' '} ${line}`)
                          .join('\n')}
                      </span>
                    ))}
                  </pre>
                ) : (
                  <Note>The revision is too large to compare here.</Note>
                )
              ) : (
                <Markdown text={plan.content ?? ''} />
              )}
            </>
          )}
        </PanelSection>
      </div>
      {sheet ? (
        <p className="flex min-h-11 shrink-0 items-center px-4 pb-2 text-caption text-muted">{foot}</p>
      ) : (
        <PanelFoot>
          <span className="flex items-center gap-1.5">
            <Key>Esc</Key>close
          </span>
          <span className="flex-1" />
          <span className="min-w-0 truncate">{foot}</span>
        </PanelFoot>
      )}
    </>
  );
}
