// The budget of a Thread: in the menu of a new one, and on the page "Context and usage" of one that runs.
import { Meter } from '@nodaic/ui';
import { useId, useRef, useState, type FormEvent } from 'react';
import { flushSync } from 'react-dom';
import { useApi } from '../ApiContext';
import { describeError, type SessionDetail } from '../api';
import { formatCredits } from '../lib/cost';
import { Note } from './common';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { PanelSection } from './ui/panel';
import { HelpTip } from './ui/tooltip';
import { PageSection } from './workColumn/ColumnPage';

/** The budget's own figures as typed: a limit of 12.4 is not "12". */
const budgetNumber = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const AT_THE_LIMIT =
  'Near the limit the agent is told to wrap up. At it, UAM denies new tools and has the agent write a handoff, then holds the thread. Changing the budget counts AI credits from then.';

const isSet = (b: SessionDetail['budget']) => !!(b?.credits || b?.quota_percent);

/** A limit field's number: empty is no limit (0); anything else must be a finite number of at least 0. */
function limit(text: string): number {
  return text.trim() === '' ? 0 : Number(text);
}

interface Limits {
  credits: number;
  quota_percent: number;
}

/**
 * The two limits: AI credits that the Thread may still spend, and how much of the account quota may be used. At either
 * the Thread wraps up with a handoff; it then takes no messages until the budget changes.
 */
function BudgetForm({
  session,
  onBudget,
  onDone,
  onCancel,
}: Readonly<{
  session: SessionDetail;
  /** A draft's: the budget is held for the launch instead of saved on the service. */
  onBudget?: (budget: Limits) => void;
  onDone: () => void;
  onCancel?: () => void;
}>) {
  const api = useApi();
  const id = useId();
  const b = session.budget;
  const [credits, setCredits] = useState(b?.credits ? String(b.credits) : '');
  const [quota, setQuota] = useState(b?.quota_percent ? String(b.quota_percent) : '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const save = (budget: Limits) => {
    if (onBudget) {
      onBudget(budget);
      onDone();
      return;
    }
    setSaving(true);
    api
      .settings(session.id, { budget })
      .then(
        () => {
          setError('');
          onDone();
        },
        (e: unknown) => setError(describeError(e)),
      )
      .finally(() => setSaving(false));
  };
  const parsed = { credits: limit(credits), quota_percent: limit(quota) };
  const invalid = !(parsed.credits >= 0) || !(parsed.quota_percent >= 0 && parsed.quota_percent <= 100);
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    // In a menu of the composer this form sits inside the composer's form, and React passes a submit on through the portal.
    e.stopPropagation();
    if (!invalid && !saving) save(parsed);
  };
  return (
    <form className="flex flex-col gap-2" onSubmit={onSubmit}>
      {/* One grid, so both fields line up whatever their labels' widths. */}
      <div className="grid grid-cols-[auto_6rem_1fr] items-center gap-x-2 gap-y-2 text-ui text-body">
        <label htmlFor={`${id}-credits`}>Stop after</label>
        <Input
          id={`${id}-credits`}
          inputMode="decimal"
          className="tabular-nums"
          placeholder="No limit"
          value={credits}
          aria-invalid={!(parsed.credits >= 0)}
          onChange={(e) => setCredits(e.target.value)}
        />
        <span className="min-w-0">more AI credits</span>
        <label htmlFor={`${id}-quota`}>Stop at</label>
        <Input
          id={`${id}-quota`}
          inputMode="decimal"
          className="tabular-nums"
          placeholder="No limit"
          value={quota}
          aria-invalid={!(parsed.quota_percent >= 0 && parsed.quota_percent <= 100)}
          onChange={(e) => setQuota(e.target.value)}
        />
        <span className="min-w-0">{onBudget ? '% account quota used' : '% of the quota'}</span>
      </div>
      {onBudget && <p className="text-caption text-muted">{AT_THE_LIMIT}</p>}
      <div className="flex gap-2">
        <Button
          type="submit"
          size="sm"
          variant="primary"
          disabled={saving || invalid || (parsed.credits === 0 && parsed.quota_percent === 0)}
        >
          Set budget
        </Button>
        {isSet(b) && (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={saving}
            onClick={() => {
              setCredits('');
              setQuota('');
              save({ credits: 0, quota_percent: 0 });
            }}
          >
            Remove
          </Button>
        )}
        {onCancel && (
          <Button type="button" size="sm" disabled={saving} onClick={onCancel}>
            Cancel
          </Button>
        )}
        {!onBudget && <HelpTip label="the budget">{AT_THE_LIMIT}</HelpTip>}
      </div>
      {error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
    </form>
  );
}

/** What the Thread used of its budget, and what happened at the limit. */
function BudgetState({ session }: Readonly<{ session: SessionDetail }>) {
  const b = session.budget;
  return (
    <>
      {b?.credits ? (
        <>
          <Meter
            aria-hidden="true"
            label="AI credits spent"
            value={b.spent}
            max={b.credits}
            tone={b.spent >= b.credits ? 'danger' : b.spent >= b.credits * 0.8 ? 'warning' : 'success'}
            size="large"
          />
          <p className="flex justify-between gap-4 text-ui tabular-nums text-muted">
            <span>
              <span className="font-medium text-ink">{budgetNumber.format(b.spent)}</span> of{' '}
              {budgetNumber.format(b.credits)} AI credits since set · {Math.round((b.spent / b.credits) * 100)}%
            </span>
            <span className="shrink-0">stops at {budgetNumber.format(b.credits)}</span>
          </p>
        </>
      ) : null}
      {b?.quota_percent ? (
        <>
          <Meter
            aria-hidden="true"
            label="Account quota used"
            value={b.quota_used ?? 0}
            max={b.quota_percent}
            tone="neutral"
            size="small"
          />
          <p className="flex justify-between gap-4 text-caption tabular-nums text-muted">
            <span>
              Account quota {b.quota_used === undefined ? 'not read yet' : `${formatCredits(b.quota_used)}% used`}
            </span>
            <span className="shrink-0">stops at {b.quota_percent}%</span>
          </p>
        </>
      ) : null}
      {b?.wrapping_up ? (
        <Note tone="warn" role="status">
          Budget reached: the thread is wrapping up. A tool already running finishes; UAM denies new ones and has the
          agent write a handoff.
        </Note>
      ) : (
        b?.reached && (
          <Note tone="warn" role="status">
            Budget reached:{' '}
            {session.handoff ? 'the handoff is at the end of the conversation.' : 'UAM stopped this thread.'} Raise or
            remove the budget to send more.
          </Note>
        )
      )}
    </>
  );
}

/** The budget of a new Thread, held for its launch: the form opens under the head and closes once it is set. */
export function NewBudget({
  session,
  onBudget,
}: Readonly<{ session: SessionDetail; onBudget: (budget: Limits) => void }>) {
  const [editing, setEditing] = useState(false);
  const set = isSet(session.budget);
  return (
    <PanelSection
      label="Budget"
      meta="Starts with the first message"
      action={
        <Button
          type="button"
          size="sm"
          variant="secondary"
          aria-expanded={editing}
          onClick={() => setEditing((o) => !o)}
        >
          {set ? 'Change' : 'Set a budget'}
        </Button>
      }
    >
      <BudgetState session={session} />
      {!set && (
        <p className="text-ui text-muted">
          No limit. Set how many AI credits this thread may still spend, or at what account quota it stops.
        </p>
      )}
      {editing && (
        <div className="mt-2">
          <BudgetForm session={session} onBudget={onBudget} onDone={() => setEditing(false)} />
        </div>
      )}
    </PanelSection>
  );
}

/** The budget of a Thread that runs, set or changed at any time. */
export function BudgetPart({ session }: Readonly<{ session: SessionDetail }>) {
  const [editing, setEditing] = useState(false);
  const set = isSet(session.budget);
  const button = useRef<HTMLButtonElement>(null);
  const form = useRef<HTMLDivElement>(null);
  const edit = (on: boolean) => {
    flushSync(() => setEditing(on));
    (on ? form.current?.querySelector('input') : button.current)?.focus();
  };
  return (
    <PageSection
      label="Budget"
      end={set ? undefined : 'No limit'}
      action={
        !editing && (
          <Button ref={button} size="sm" variant="secondary" onClick={() => edit(true)}>
            {set ? 'Change' : 'Set a budget'}
          </Button>
        )
      }
    >
      <BudgetState session={session} />
      {editing && (
        <div ref={form}>
          <BudgetForm session={session} onDone={() => edit(false)} onCancel={() => edit(false)} />
        </div>
      )}
    </PageSection>
  );
}
