// The buttons beside a row of the wide list, and what a press on one does: an answer to the request that the thread waits
// on, the next step after a failure, or Settle.
import type { RowButton, RowButtons, RowSection } from '@nodaic/ui';
import { CheckCheck } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, isStatus, newRequestId, type SessionSummary } from '../../api';
import { ARRIVAL_GUARD_MS } from '../../lib/arrivalGuard';
import type { askedRow } from '../../lib/askWords';
import { classifyFailure } from '../../lib/failure';
import { ANSWER, OPEN } from '../../lib/rowWide';
import { taskStatus } from '../../lib/tasks';
import { rowsIn } from '../sidebar/items';
import { useTaskActions } from '../taskActions';

const GO_ON = 'go-on';
const SETTLE = 'settle';

/** The message of Try again and Continue. */
const CONTINUE = 'Continue where you stopped.';

/** Another try can help: a sign-in, an allowance or a full context needs the owner first. */
const MAY_PASS = new Set(['rate_limit', 'query', 'other']);

/** What was given to a request: the words that take the place of its buttons, or null while it is on its way. */
interface Given {
  /** The request; none for another button than an answer. */
  ask?: string;
  words: string | null;
}

/** What the row of a thread had at last, and since when. */
interface Came {
  ask?: string;
  place: number;
  buttons: string;
  at: number;
}
const namesOf = (buttons: RowButtons) =>
  typeof buttons === 'string' ? buttons : (buttons?.map(({ value, label }) => `${value} ${label}`).join('\n') ?? '');

/** "Allow once" becomes "Allowed once". */
const past = (label: string) => label.replace(/^Allow\b/, 'Allowed').replace(/^Deny\b/, 'Denied');

/** What the row of a thread that needs the owner offers without a request of its own. */
function nextStep(s: SessionSummary): RowButton | undefined {
  switch (taskStatus(s, false).label) {
    case 'Needs answer':
      return { value: OPEN, label: 'Answer' };
    case 'Needs permission':
      return { value: OPEN, label: 'Review' };
    case 'Ship stuck':
      return { value: OPEN, label: 'Open' };
    case 'Interrupted':
      // Its next message is the first of its queue.
      return s.queue_paused ? { value: OPEN, label: 'Open' } : { value: GO_ON, label: 'Continue' };
    case 'Error':
      return MAY_PASS.has(classifyFailure(s) ?? 'other')
        ? { value: GO_ON, label: 'Try again' }
        : { value: OPEN, label: 'Open' };
  }
}

export function useAnswers({
  asked,
  fits,
  settles,
  settling,
  sessionOf,
  sections,
  order,
  view,
  onNotice,
}: {
  /** Reads a request, once its code is here. */
  asked: typeof askedRow | undefined;
  /** How many letters of a command one line of a row has room for. */
  fits: number;
  /** The list has only what can settle. */
  settles: boolean;
  /** The thread whose question about unsaved work is open in its row. */
  settling: string | null;
  sessionOf: ReadonlyMap<string, SessionSummary>;
  /** The rows of the list. */
  sections: readonly RowSection[];
  /** The threads of the list in their order. */
  order: readonly string[];
  /** Changes when the owner asks for other rows. */
  view: string;
  onNotice: (notice: string) => void;
}) {
  const api = useApi();
  const { select, settle, busy } = useTaskActions();
  const [given, setGiven] = useState<Readonly<Record<string, Given>>>({});

  /** The rows in a card: they show less of a request. */
  const inCard = useMemo(
    () => new Set(sections.flatMap(({ rows }) => rows.flatMap((row) => rowsIn(row.rows ?? []).map(({ id }) => id)))),
    [sections],
  );
  const read = useCallback((s: SessionSummary) => asked?.(s, fits, inCard.has(s.id)), [asked, fits, inCard]);

  const buttonsOf = useCallback(
    (id: string): RowButtons => {
      const s = sessionOf.get(id);
      if (!s || s.stage === 'settled' || s.stage === 'archived') return undefined;
      const done = given[id];
      // Another request of the same thread has its own buttons.
      if (done && (!s.ask?.id || s.ask.id === done.ask)) {
        if (done.words !== null) return done.words;
      }
      if (settles && s.settle_suggestion) {
        const off = settling === id ? 'Answer the question below first' : busy[id] ? 'Settling…' : undefined;
        return [{ value: SETTLE, label: 'Settle', icon: <CheckCheck />, off }];
      }
      let buttons: readonly RowButton[] | undefined;
      if (s.ask) buttons = read(s)?.buttons;
      const step = buttons ? undefined : nextStep(s);
      if (step) buttons = [step];
      if (done) return buttons?.map((button) => ({ ...button, primary: undefined, off: 'Your answer is on its way' }));
      return buttons;
    },
    [sessionOf, given, settles, settling, busy, read],
  );

  // A press that was on its way when a request came, when its row got another place or when other buttons came into it, was
  // meant for something else. The first rows have no such moment: nothing stood in their place.
  const came = useRef<{ view: string; rows: Map<string, Came> } | null>(null);
  useLayoutEffect(() => {
    const last = came.current;
    const now = performance.now();
    const rows = new Map(
      order.map((id, place): [string, Came] => {
        const ask = sessionOf.get(id)?.ask?.id;
        const buttons = namesOf(buttonsOf(id));
        const old = last?.rows.get(id);
        const moved = last?.view === view && (old ? old.ask !== ask || old.place !== place : last.rows.size > 0);
        const other = old && old.buttons !== buttons;
        return [id, { ask, place, buttons, at: moved || other ? now : (old?.at ?? -Infinity) }];
      }),
    );
    came.current = { view, rows };
  }, [order, sessionOf, view, buttonsOf]);

  const run = async (id: string, ask: string | undefined, words: string, request: () => Promise<unknown>) => {
    const put = (now: Given | null) => setGiven(({ [id]: _, ...others }) => (now ? { ...others, [id]: now } : others));
    put({ ask, words: null });
    try {
      await request();
      put({ ask, words });
    } catch (e) {
      put(null);
      if (ask && isStatus(e, 409)) onNotice('This request was already answered elsewhere.');
      else if (ask && isStatus(e, 410)) onNotice('This request expired before it was answered.');
      else onNotice(`Could not ${ask ? 'answer' : 'continue the thread'}: ${describeError(e)}`);
    }
  };

  const onButton = (value: string, id: string): boolean => {
    if (value === OPEN) {
      select(id);
      return true;
    }
    if (value === SETTLE) {
      settle(id);
      return true;
    }
    if (value !== GO_ON && !value.startsWith(ANSWER)) return false;
    const s = sessionOf.get(id);
    if (!s || performance.now() - (came.current?.rows.get(id)?.at ?? -Infinity) < ARRIVAL_GUARD_MS) return true;
    if (value === GO_ON) {
      void run(id, undefined, 'Message sent', () => api.prompt(id, CONTINUE, newRequestId()));
      return true;
    }
    const row = read(s);
    const button = row?.buttons.find((one) => one.value === value);
    // It is not the request that the button was for any more.
    if (!row?.request || !button) return true;
    const { request } = row;
    void run(id, request.id, past(button.label), () =>
      api.respond(id, request.id, { decision: value.slice(ANSWER.length) }),
    );
    return true;
  };

  /** Nobody uses the list any more: what was answered goes its way. */
  const forget = useCallback(
    () =>
      setGiven((all) => {
        const waiting = Object.entries(all).filter(([, { words }]) => words === null);
        return waiting.length === Object.keys(all).length ? all : Object.fromEntries(waiting);
      }),
    [],
  );
  // A finger leaves nothing, so what it answered goes its way after a while.
  useEffect(() => {
    if (!Object.keys(given).length || window.matchMedia('(hover: hover)').matches) return;
    const timer = setTimeout(forget, 4000);
    return () => clearTimeout(timer);
  }, [given, forget]);
  const stays = useMemo(() => new Set(Object.keys(given)), [given]);
  return { buttonsOf, onButton, stays, forget };
}
