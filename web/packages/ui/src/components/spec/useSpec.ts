import {
  createContext,
  createElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { useApi } from '../../ApiContext';
import {
  describeError,
  routeMissing,
  type SpecIssue,
  type PermissionMode,
  type SpecOrgChoices,
  type SpecSetupResult,
  type SpecState,
  type SpecHook,
  type SpecTool,
} from '../../api';
import { enabledSpecState, type DraftChoice } from '../../lib/spec';
import { hookCommands, type SpecHookCommands } from '../../lib/specHooks';
import { useApp } from '../common';

/**
 * A Thread's (or a new Thread's draft's) spec tool, for the composer's row, the Feature panel and the header: the state
 * the service read from disk and what the owner can do with it. `run` sends a step through the composer.
 */
export interface SpecControl {
  /** null while unread, when the service has no spec routes, and with the switch off. */
  state: SpecState | null;
  draft: boolean;
  projectId: string;
  projectName: string;
  /** The draft's answer to the offer, sent with its first message. */
  choice: DraftChoice;
  /** A setup in flight, or the reason the last one failed. */
  setup?: { tool: SpecTool; error?: string };
  busy: boolean;
  error: string;
  /** Why the last Check again did not reload the Thread's skills and agents; '' when it did. It blocks nothing. */
  note: string;
  /**
   * Whether a step's Run and Skip can go now: the composer can send a step (no question or edit waiting, no turn,
   * upload or card first), and no step it sent waits to show as working.
   */
  canRun: boolean;
  answer: (action: 'accept' | 'decline') => Promise<void>;
  skip: (step: string) => Promise<void>;
  /** Hold keeps the next step from starting by itself until Resume (`false`). */
  hold: (on: boolean) => Promise<void>;
  check: () => Promise<void>;
  dismissSetup: () => Promise<void>;
  /** Offer again: undoes this Thread's (draft's) Not now. */
  reoffer: () => Promise<void>;
  /** Offer again: undoes the Project's Not in this Project. */
  offerSetup: () => Promise<void>;
  /**
   * Whether the setup ran, or the org file that stopped it before anything was written (the row stays the offer, and the
   * dialog shows the reason).
   */
  runSetup: (
    tool: SpecTool,
    mode: 'init' | 'add_copilot',
    orgFiles?: SpecOrgChoices,
  ) => Promise<boolean | NonNullable<SpecSetupResult['org_error']>>;
  /** Sends `command` and the composer's text as the turn, through the composer that registered with `onRun`. */
  run: (command: string) => void;
  /** Sends an offered hook as the turn, once the service knows the step and phase it runs for. */
  runHook: (hook: SpecHook) => Promise<void>;
  /** The composer gives the way it sends a step, which answers whether the step went; null as it leaves. */
  onRun: (send: ((command: string) => Promise<boolean>) | null) => void;
  /** The composer says when it cannot send a step now. */
  blockRun: (blocked: boolean) => void;
  /**
   * From issue: whether the Project offers it (the SDD switch is on, its origin is GitLab and glab is signed in for it),
   * the issue read for the first step, the read's error, and whether a read runs.
   */
  issues: boolean;
  issue: SpecIssue | null;
  issueError: string;
  issueBusy: boolean;
  /** Reads `ref` (`#128`, `128` or the issue's address) with one glab call; true once it is the step's issue. */
  readIssue: (ref: string) => Promise<boolean>;
  /**
   * Takes the issue off the step (and clears its error). A Thread that recorded it before its Specify (Propose) drops the
   * record too, so a reload neither shows it nor sends it; its reason shows when the service refuses.
   */
  dropIssue: () => void;
  /**
   * Records the issue on Thread `id`. After its step went (`keep` false) the issue leaves the composer; a setup whose
   * first step comes before Specify (Propose) keeps it there for that step. A draft's goes with its first message.
   */
  recordIssue: (id: string, issue: SpecIssue, keep?: boolean) => Promise<void>;
  /** Records the issue on this Thread and keeps it for Specify (Propose); a draft's goes with its first message. */
  keepIssue: () => Promise<void>;
  /** The step row's More steps menu (Settings → SDD, extension hooks and commands): a hook's "Run it from More steps" opens it. */
  moreOpen: boolean;
  setMoreOpen: (open: boolean) => void;
  /** The Thread's permission mode, which decides whether the next step starts by itself; absent on a draft. */
  permission?: PermissionMode;
  /** Brings the reply that left a question into view; absent on a draft. */
  goToQuestion?: (e: MouseEvent<HTMLButtonElement>) => void;
  /** A Thread's Feature panel, its Changes and the next feature's draft; absent on a draft. */
  panelOpen?: boolean;
  togglePanel?: () => void;
  reviewChanges?: () => void;
  startNext?: () => void;
}

export const SpecContext = createContext<SpecControl | null>(null);

/**
 * The issues read in this page, by address: a Thread whose record names an issue its Specify (Propose) has not taken
 * yet shows it again from here, a new Thread included, with no second glab call.
 */
const readIssues = new Map<string, SpecIssue>();

/** Whether the Thread ran the step an issue goes with. */
const ranFirst = (state: SpecState | null) => !!state?.thread?.ran?.some((s) => s === 'specify' || s === 'propose');

/**
 * The hooks the Thread's Project registers, while its turns take hook blocks out of their replies: a Thread on Spec Kit
 * with the spec tools switch and Settings → SDD's extension steps on (`extensionStepsOn`); null otherwise.
 */
export const SpecHookCommandsContext = createContext<SpecHookCommands | null>(null);

/** A Thread's spec control, and its registered hooks with `on`, for everything under it. */
export function SpecProvider({
  value,
  on,
  children,
}: Readonly<{ value: SpecControl; on: boolean; children: ReactNode }>) {
  const st = value.state;
  // The Thread's own tool wins, as in the service: a folder with both tools may have a Spec Kit Thread.
  const spec = on && st?.thread?.tool === 'speckit' && st.thread.mode === 'accepted';
  const key = (spec && hookCommands(st.hooks)?.key) || '';
  // One value while the commands stay the same: the turns compare it.
  const hooks = useMemo<SpecHookCommands | null>(
    () => (key ? { commands: new Set(key.split('|')), key } : null),
    [key],
  );
  return createElement(SpecContext, { value }, createElement(SpecHookCommandsContext, { value: hooks }, children));
}

/** A draft opened by Start next feature has the offer accepted already. */
const NEXT_KEY = (projectId: string) => `uam.spec.next:${projectId}`;

export function markNextFeature(projectId: string): void {
  try {
    sessionStorage.setItem(NEXT_KEY(projectId), 'accept');
  } catch {
    // Without storage the next draft offers the tool again.
  }
}

function takeNextFeature(projectId: string): DraftChoice {
  try {
    const v = sessionStorage.getItem(NEXT_KEY(projectId));
    sessionStorage.removeItem(NEXT_KEY(projectId));
    return v === 'accept' ? 'accept' : undefined;
  } catch {
    return undefined;
  }
}

/** The check's `reload_error` as a sentence: the service names what was not reloaded for a busy Thread only. */
function reloadNote(reason?: string): string {
  const r = reason?.trim();
  if (!r) return '';
  return /^skills and agents/i.test(r)
    ? r.charAt(0).toUpperCase() + r.slice(1)
    : `Skills and agents were not reloaded: ${r}`;
}

/**
 * Reads the spec state of a Thread (`sessionId`) or of a draft's Project, again each time `refresh` changes (the
 * Changes badge's events, the workdir, the history), the Settings switch or org file defaults do, or an extension is
 * installed or removed in Settings; with the switch off it reads nothing.
 * A 404 means a service without the routes: nothing shows, and that Thread (Project) is not asked again.
 */
export function useSpec({
  sessionId,
  projectId,
  projectName,
  refresh = '',
}: {
  sessionId?: string;
  projectId: string;
  projectName: string;
  refresh?: string;
}): SpecControl {
  const api = useApi();
  const { settings, specChanges = 0 } = useApp();
  const switchOn = settings.spec_tools !== false;
  // Extension steps add hooks and command sets to the state: turning them on or off reads it again.
  const extensionSteps = settings.sdd_extension_steps === true;
  // The org files' Settings defaults are in a setup's preview: a change reads the state again.
  const orgDefaults = [
    settings.sdd_speckit_constitution,
    settings.sdd_speckit_catalogs,
    settings.sdd_openspec_config,
  ].join('\n');
  const draft = !sessionId;
  const key = sessionId ? `thread:${sessionId}` : `project:${projectId}`;
  const [stored, setState] = useState<SpecState | null>(null);
  const policy = `${switchOn}:${settings.speckit_enabled !== false}:${settings.openspec_enabled !== false}`;
  const [previousPolicy, setPreviousPolicy] = useState(policy);
  const state = useMemo(() => enabledSpecState(stored, settings), [stored, settings]);
  const [choice, setChoice] = useState<DraftChoice>(() => (draft ? takeNextFeature(projectId) : undefined));
  const [setup, setSetup] = useState<{ tool: SpecTool; error?: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [tick, setTick] = useState(0);
  const [locked, setLocked] = useState(false);
  const [runBlocked, blockRun] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  /** The Threads and Projects the service answered 404 for. */
  const missing = useRef(new Set<string>());
  /** Each read takes the next number as it starts, and an action's answer one as it lands: an older read's answer is dropped. */
  const seq = useRef(0);
  const shown = useRef(0);
  /** The number before a step's send: a read that started after it ends the wait. */
  const lockedAt = useRef<number | null>(null);
  const unlock = useCallback(() => {
    lockedAt.current = null;
    setLocked(false);
  }, []);
  const put = useCallback((n: number, next: SpecState | null) => {
    if (n < shown.current) return;
    shown.current = n;
    setState(next);
  }, []);

  const sender = useRef<((command: string) => Promise<boolean>) | null>(null);
  const run = useCallback(
    (command: string) => {
      const send = sender.current;
      if (!send || lockedAt.current !== null) return;
      // Held until the turn shows (its read) so a second press cannot send the step twice.
      lockedAt.current = seq.current;
      setLocked(true);
      send(command).then(
        (sent) => !sent && unlock(),
        () => unlock(),
      );
    },
    [unlock],
  );
  const onRun = useCallback((send: ((command: string) => Promise<boolean>) | null) => {
    sender.current = send;
  }, []);

  const read = useCallback(
    (signal?: AbortSignal) => (sessionId ? api.spec(sessionId, signal) : api.projectSpec(projectId, signal)),
    [api, sessionId, projectId],
  );
  useEffect(() => {
    if (!switchOn || missing.current.has(key)) return;
    const controller = new AbortController();
    const n = ++seq.current;
    const done = () => {
      if (lockedAt.current !== null && n > lockedAt.current) unlock();
    };
    read(controller.signal).then(
      (s) => {
        if (controller.signal.aborted) return;
        put(n, s);
        setError('');
        done();
      },
      (e: unknown) => {
        if (controller.signal.aborted) return;
        done();
        // An older service has no spec routes; any other failure keeps what was read last.
        if (!routeMissing(e)) return;
        missing.current.add(key);
        put(n, null);
      },
    );
    return () => controller.abort();
  }, [read, key, refresh, switchOn, policy, extensionSteps, orgDefaults, specChanges, tick, put, unlock]);

  const act = useCallback(
    async (op: () => Promise<SpecState | void>) => {
      setBusy(true);
      setError('');
      try {
        const next = await op();
        if (next) put(++seq.current, next);
      } catch (e) {
        setError(describeError(e));
      } finally {
        setBusy(false);
      }
    },
    [put],
  );

  const answer = useCallback(
    async (action: 'accept' | 'decline') => {
      if (!sessionId) {
        setChoice(action);
        return;
      }
      await act(() => api.specAction(sessionId, { action }));
    },
    [act, api, sessionId],
  );
  const skip = useCallback(
    async (step: string) => {
      if (sessionId) await act(() => api.specAction(sessionId, { action: 'skip', step }));
    },
    [act, api, sessionId],
  );
  const hold = useCallback(
    async (on: boolean) => {
      if (sessionId) await act(() => api.specAction(sessionId, { action: on ? 'hold' : 'resume' }));
    },
    [act, api, sessionId],
  );
  const check = useCallback(async () => {
    setSetup(undefined);
    setNote('');
    await act(async () => {
      if (!sessionId) return read();
      const { reload_error: reloadError, ...next } = await api.specCheck(sessionId);
      setNote(reloadNote(reloadError));
      return next;
    });
  }, [act, api, read, sessionId]);
  const dismissSetup = useCallback(async () => {
    await act(async () => {
      await api.dismissSpecSetup(projectId);
      setTick((t) => t + 1);
    });
  }, [act, api, projectId]);
  const reoffer = useCallback(async () => {
    if (!sessionId) {
      setChoice(undefined);
      return;
    }
    await act(() => api.specAction(sessionId, { action: 'reoffer' }));
  }, [act, api, sessionId]);
  const offerSetup = useCallback(async () => {
    await act(async () => {
      const next = await api.offerSpecSetup(projectId);
      // The answer is the Project's state, which a draft shows; a Thread reads its own again.
      if (!sessionId) return next;
      setTick((t) => t + 1);
    });
  }, [act, api, projectId, sessionId]);
  const runSetup = useCallback(
    async (tool: SpecTool, mode: 'init' | 'add_copilot', orgFiles?: SpecOrgChoices) => {
      setSetup({ tool });
      setError('');
      try {
        const r = await (orgFiles
          ? api.setupSpec(projectId, tool, mode, orgFiles)
          : api.setupSpec(projectId, tool, mode));
        if (r.org_error) {
          setSetup(undefined);
          return r.org_error;
        }
        if (!r.ok) {
          const last = r.stderr_tail.trim().split('\n').at(-1) ?? '';
          setSetup({ tool, error: last || `It ended with exit code ${r.exit_code}.` });
          return false;
        }
        setSetup(undefined);
        // The setup's own answer has no Thread in it: a Thread reads its state again.
        if (sessionId) setTick((t) => t + 1);
        else put(++seq.current, r.state);
        return true;
      } catch (e) {
        setSetup({ tool, error: describeError(e) });
        return false;
      }
    },
    [api, projectId, sessionId, put],
  );
  const runHook = useCallback(
    async (h: SpecHook) => {
      // As a step's Run: nothing while a step's send waits, the composer cannot send, or an action runs.
      if (!sessionId || lockedAt.current !== null || runBlocked || busy) return;
      setError('');
      try {
        await api.specAction(sessionId, { action: 'hook', step: h.step, when: h.when, skill: h.skill });
      } catch (e) {
        setError(describeError(e));
        return;
      }
      run(`/${h.skill}`);
    },
    [api, sessionId, run, runBlocked, busy],
  );
  const canRun = !locked && !runBlocked && !busy;

  // From issue: the service checks glab once per host and keeps the answer; this reads it once per Project and switch.
  const issuesOn = switchOn && !!settings.sdd_gitlab_issues && !!state?.enabled;
  const [issuesFor, setIssuesFor] = useState<string | null>(null);
  const [issue, setIssue] = useState<SpecIssue | null>(null);
  const [issueError, setIssueError] = useState('');
  const [issueBusy, setIssueBusy] = useState(false);
  // An accepted draft or an issue for one workflow must never carry over to a different one.
  if (policy !== previousPolicy) {
    setPreviousPolicy(policy);
    setState(null);
    setChoice(undefined);
    setSetup(undefined);
    setIssue(null);
    setIssueError('');
    setMoreOpen(false);
  }
  useEffect(() => {
    if (!issuesOn) return;
    const controller = new AbortController();
    api.specIssueStatus(projectId, controller.signal).then(
      (s) => setIssuesFor(s.available ? projectId : null),
      () => !controller.signal.aborted && setIssuesFor(null),
    );
    return () => controller.abort();
  }, [api, projectId, issuesOn]);
  const issues = issuesOn && issuesFor === projectId;
  const readIssue = useCallback(
    async (ref: string) => {
      setIssueBusy(true);
      setIssueError('');
      try {
        const read = await api.readSpecIssue(projectId, ref.trim());
        readIssues.set(read.url, read);
        setIssue(read);
        return true;
      } catch (e) {
        setIssueError(describeError(e));
        return false;
      } finally {
        setIssueBusy(false);
      }
    },
    [api, projectId],
  );
  // The Thread's recorded issue waits for its Specify (Propose) until that step went or the owner took it off here.
  const recorded = state?.thread?.issue;
  const [doneWith, setDoneWith] = useState<string | null>(null);
  const waiting = issues && recorded && recorded.url !== doneWith && !ranFirst(state) ? recorded.url : null;
  const [reread, setReread] = useState<SpecIssue | null>(null);
  useEffect(() => {
    // A page opened after the setup has not read it: one read, as the owner's own.
    if (!waiting || readIssues.has(waiting)) return;
    let live = true;
    api.readSpecIssue(projectId, waiting).then(
      (read) => {
        readIssues.set(read.url, read);
        if (live) setReread(read);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [api, projectId, waiting]);
  const carried = waiting ? (readIssues.get(waiting) ?? (reread?.url === waiting ? reread : null)) : null;
  const shownIssue = issue ?? carried;
  const dropIssue = useCallback(() => {
    setIssue(null);
    setIssueError('');
    if (!recorded || !sessionId) return;
    setDoneWith(recorded.url);
    api.specAction(sessionId, { action: 'clear_issue' }).then(
      (next) => put(++seq.current, next),
      (e: unknown) => {
        setDoneWith(null);
        setIssueError(describeError(e));
      },
    );
  }, [api, put, recorded, sessionId]);
  const recordIssue = useCallback(
    async (id: string, read: SpecIssue, keep = false) => {
      if (!keep) {
        setIssue(null);
        setDoneWith(read.url);
      }
      // The step went already: a refused record only leaves the Thread without its "From issue".
      const next = await api
        .specAction(id, { action: 'issue', issue: { iid: read.iid, url: read.url } })
        .catch(() => null);
      if (next && id === sessionId) put(++seq.current, next);
    },
    [api, put, sessionId],
  );

  const keepIssue = useCallback(async () => {
    if (sessionId && issue) await recordIssue(sessionId, issue, true);
  }, [issue, recordIssue, sessionId]);

  // One value per change: the composer reads it from context and is memoized against everything else.
  return useMemo(
    () => ({
      state,
      draft,
      projectId,
      projectName,
      choice,
      setup,
      busy,
      error,
      note,
      canRun,
      answer,
      skip,
      hold,
      check,
      dismissSetup,
      reoffer,
      offerSetup,
      runSetup,
      run,
      runHook,
      onRun,
      blockRun,
      issues,
      issue: issues ? shownIssue : null,
      issueError,
      issueBusy,
      readIssue,
      dropIssue,
      recordIssue,
      keepIssue,
      moreOpen,
      setMoreOpen,
    }),
    [
      state,
      draft,
      projectId,
      projectName,
      choice,
      setup,
      busy,
      error,
      note,
      canRun,
      answer,
      skip,
      hold,
      check,
      dismissSetup,
      reoffer,
      offerSetup,
      runSetup,
      run,
      runHook,
      onRun,
      issues,
      shownIssue,
      issueError,
      issueBusy,
      readIssue,
      dropIssue,
      recordIssue,
      keepIssue,
      moreOpen,
    ],
  );
}
