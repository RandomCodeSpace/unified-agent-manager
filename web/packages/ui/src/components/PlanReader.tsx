import { CodeBlock, type CodeBlockProps } from '@nodaic/ui';
import { diffLines, type Change } from 'diff';
import { useMemo, useState } from 'react';
import type { PlanDraft, PlanReview } from '../api';
import { Markdown, Note } from './common';
import { Button } from './ui/button';
import { AnchoredReader } from './ui/reader';

/** A line diff as code: each line with its sign, so the colour is not the only one. */
function diffCode(diff: readonly Change[]): CodeBlockProps['code'] {
  return diff.flatMap((part) => {
    const sign = part.added ? '+' : part.removed ? '−' : ' ';
    const kind = part.added ? 'added' : part.removed ? 'removed' : undefined;
    return part.value
      .split('\n')
      .filter((line, i, all) => i < all.length - 1 || line)
      .map((line) => [{ text: `${sign} ${line}`, kind }]);
  });
}

export function PlanReader({
  id,
  open,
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
  const [changes, setChanges] = useState(false);
  const compares = !current && !!plan?.previous;
  return (
    <AnchoredReader
      id={id}
      open={open}
      anchor={anchor}
      title={!current && plan?.revision ? `Plan, revision ${plan.revision}` : 'Plan'}
      description={
        current ? 'The current draft. It does not replace the reviewed snapshot.' : 'The snapshot that you review.'
      }
      // Toggles with fixed names: pressed shows the draft or the changes, released goes back to the reviewed plan.
      actions={
        (onCurrent || compares) && (
          <>
            {onCurrent && (
              <Button aria-pressed={current} onClick={onCurrent}>
                Current draft
              </Button>
            )}
            {compares && (
              <Button aria-pressed={changes} onClick={() => setChanges((value) => !value)}>
                Show changes
              </Button>
            )}
          </>
        )
      }
      hints={[{ keys: 'Esc', label: 'close' }]}
      className="sm:w-[600px]"
      onClose={onClose}
      onClosed={onClosed}
    >
      <PlanBody
        plan={plan}
        error={error}
        current={current}
        draft={draft}
        draftError={draftError}
        changes={compares && changes}
      />
    </AnchoredReader>
  );
}

function PlanBody({
  plan,
  error,
  current,
  draft,
  draftError,
  changes,
}: Readonly<{
  plan: PlanReview | null;
  error: string;
  current: boolean;
  draft: PlanDraft | null;
  draftError: string;
  changes: boolean;
}>) {
  const diff = useMemo(
    () =>
      changes && plan?.previous !== undefined
        ? diffLines(plan.previous, plan.content ?? '', { timeout: 100 })
        : undefined,
    [changes, plan],
  );
  return (
    <>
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
            {draft.content ? <Markdown size="page" text={draft.content} /> : <Note>The current draft is empty.</Note>}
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
              <CodeBlock variant="quiet" copy="none" wrap="anywhere" code={diffCode(diff)} />
            ) : (
              <Note>The revision is too large to compare here.</Note>
            )
          ) : (
            <Markdown size="page" text={plan.content ?? ''} />
          )}
        </>
      )}
    </>
  );
}
