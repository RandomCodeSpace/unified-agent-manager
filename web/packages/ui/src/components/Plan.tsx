import { FileText } from 'lucide-react';
import { Suspense, useEffect, useId, useRef, useState } from 'react';
import { useApi } from '../ApiContext';
import { describeError, type Item, type PlanAction, type PlanReview, type PlanDraft } from '../api';
import { cn } from '../lib/cn';
import { Button } from './ui/button';
import { PHONE } from './ui/dialog';
import { lazyAgain } from '../lib/lazyAgain';

const PlanReader = lazyAgain(() => import('./PlanReader').then((m) => ({ default: m.PlanReader })));

export const PLAN_ACTION_LABEL: Record<PlanAction, string> = {
  autopilot: 'Implement in autopilot',
  autopilot_fleet: 'Implement with subagents',
  interactive: 'Implement interactively',
  exit_only: 'Leave planning',
};

/** Bodies live only while this reader is open; historical reads use the exact native review. */
export function ReadPlan({
  plan,
  sessionId,
  planVersion = 0,
  draftAvailable = true,
}: Readonly<{ plan: PlanReview; sessionId?: string; planVersion?: number; draftAvailable?: boolean }>) {
  const api = useApi();
  const id = useId();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [reader, setReader] = useState<{ open: boolean; phone: boolean } | null>(null);
  const [snapshot, setSnapshot] = useState<PlanReview | null>(null);
  const [error, setError] = useState('');
  const [current, setCurrent] = useState(false);
  const [draft, setDraft] = useState<{ version: number; value?: PlanDraft; error?: string } | null>(null);
  const reading = useRef<AbortController | null>(null);
  useEffect(() => () => reading.current?.abort(), []);
  useEffect(() => {
    if (!reader?.open || !current || !sessionId || !draftAvailable) return;
    const controller = new AbortController();
    api.planDraft(sessionId, controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) setDraft({ version: planVersion, value });
      },
      (err: unknown) => {
        if (!controller.signal.aborted) setDraft({ version: planVersion, error: describeError(err) });
      },
    );
    return () => controller.abort();
  }, [api, current, sessionId, reader?.open, planVersion, draftAvailable]);
  function show() {
    setReader({ open: true, phone: window.matchMedia(PHONE).matches });
    setError('');
    setCurrent(false);
    setDraft(null);
    reading.current?.abort();
    if (plan.content !== undefined || plan.actions?.length) {
      setSnapshot(plan);
      return;
    }
    setSnapshot(null);
    if (!sessionId) {
      setError('This reviewed plan is unavailable.');
      return;
    }
    const controller = new AbortController();
    reading.current = controller;
    api.planReview(sessionId, plan.request_id, controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) setSnapshot(value);
      },
      (err: unknown) => {
        if (!controller.signal.aborted) setError(describeError(err));
      },
    );
  }
  function close() {
    reading.current?.abort();
    setReader((r) => r && { ...r, open: false });
  }
  return (
    <>
      <Button
        ref={setAnchor}
        size="sm"
        variant="subtle"
        aria-haspopup="dialog"
        aria-expanded={!!reader?.open}
        aria-controls={reader?.open ? id : undefined}
        onClick={show}
        className="gap-1 px-1.5 text-caption text-muted [&_svg]:size-3.5"
      >
        <FileText aria-hidden="true" />
        Read plan
      </Button>
      {reader && (
        <Suspense fallback={null}>
          <PlanReader
            id={id}
            open={reader.open}
            phone={reader.phone}
            anchor={anchor}
            plan={snapshot}
            error={error}
            current={current}
            draft={draft?.version === planVersion ? (draft.value ?? null) : null}
            draftError={
              !draftAvailable
                ? 'The current draft is unavailable while this thread is closed.'
                : draft?.version === planVersion
                  ? (draft.error ?? '')
                  : ''
            }
            onCurrent={
              sessionId
                ? () => {
                    setCurrent((value) => !value);
                    setDraft(null);
                  }
                : undefined
            }
            onClose={close}
            onClosed={() => {
              setReader(null);
              setSnapshot(null);
              setDraft(null);
            }}
          />
        </Suspense>
      )}
    </>
  );
}

/** Native decisions are literal two-line receipts; Markdown cannot collapse their boundary. */
export function PlanNotice({
  item,
  sessionId,
  planVersion,
  draftAvailable,
  className,
}: Readonly<{ item: Item; sessionId?: string; planVersion?: number; draftAvailable?: boolean; className?: string }>) {
  return (
    <div className={cn('flex items-start gap-2 rounded-sm px-1 py-1 text-caption text-muted', className)}>
      <FileText aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
      <div className="min-w-0 flex-1 whitespace-pre-wrap break-words">{item.text}</div>
      {item.plan && (
        <ReadPlan plan={item.plan} sessionId={sessionId} planVersion={planVersion} draftAvailable={draftAvailable} />
      )}
    </div>
  );
}
