import { createContext, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, routeMissing, type SpecState, type SpecTool } from '../../api';
import type { DraftChoice } from '../../lib/spec';
import { useApp } from '../common';
import { saveRestartReceipt } from '../UamService';

/**
 * A Thread's (or a new Thread's draft's) spec tool, for the composer's row, the Feature panel and the header: the state
 * the service read from disk and what the owner can do with it. `run` sends a step through the composer.
 */
export interface SpecControl {
  /** null while unread, and when the service has no spec routes. */
  state: SpecState | null;
  draft: boolean;
  projectName: string;
  /** The draft's answer to the offer, sent with its first message. */
  choice: DraftChoice;
  /** A setup in flight, or the reason the last one failed. */
  setup?: { tool: SpecTool; error?: string };
  busy: boolean;
  error: string;
  answer: (action: 'accept' | 'decline') => Promise<void>;
  skip: (step: string) => Promise<void>;
  check: () => Promise<void>;
  dismissSetup: () => Promise<void>;
  runSetup: (tool: SpecTool, mode: 'init' | 'add_copilot') => Promise<boolean>;
  restart: () => Promise<void>;
  /** Sends `command` and the composer's text as the turn, through the composer that registered with `onRun`. */
  run: (command: string) => void;
  /** The composer gives the way it sends a step; null as it leaves. */
  onRun: (send: ((command: string) => void) | null) => void;
  /** A Thread's Feature panel, its Changes and the next feature's draft; absent on a draft. */
  panelOpen?: boolean;
  togglePanel?: () => void;
  reviewChanges?: () => void;
  startNext?: () => void;
}

export const SpecContext = createContext<SpecControl | null>(null);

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

/**
 * Reads the spec state of a Thread (`sessionId`) or of a draft's Project, again each time `refresh` changes (the
 * Changes badge's events) or the Settings switch does. A 404 means a service without the routes: nothing shows.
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
  const { settings, refreshMeta } = useApp();
  const switchOn = settings.spec_tools;
  const draft = !sessionId;
  const [state, setState] = useState<SpecState | null>(null);
  const [choice, setChoice] = useState<DraftChoice>(() => (draft ? takeNextFeature(projectId) : undefined));
  const [setup, setSetup] = useState<{ tool: SpecTool; error?: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  const sender = useRef<((command: string) => void) | null>(null);
  const run = useCallback((command: string) => sender.current?.(command), []);
  const onRun = useCallback((send: ((command: string) => void) | null) => {
    sender.current = send;
  }, []);

  const read = useCallback(
    (signal?: AbortSignal) => (sessionId ? api.spec(sessionId, signal) : api.projectSpec(projectId, signal)),
    [api, sessionId, projectId],
  );
  useEffect(() => {
    const controller = new AbortController();
    read(controller.signal).then(
      (s) => {
        setState(s);
        setError('');
      },
      (e: unknown) => {
        if (controller.signal.aborted) return;
        // An older service has no spec routes; any other failure keeps what was read last.
        if (routeMissing(e)) setState(null);
      },
    );
    return () => controller.abort();
  }, [read, refresh, switchOn, tick]);

  const act = useCallback(async (op: () => Promise<SpecState | void>) => {
    setBusy(true);
    setError('');
    try {
      const next = await op();
      if (next) setState(next);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }, []);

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
  const check = useCallback(async () => {
    setSetup(undefined);
    if (sessionId) await act(() => api.specCheck(sessionId));
    else setTick((t) => t + 1);
  }, [act, api, sessionId]);
  const dismissSetup = useCallback(async () => {
    await act(async () => {
      await api.dismissSpecSetup(projectId);
      setTick((t) => t + 1);
    });
  }, [act, api, projectId]);
  const runSetup = useCallback(
    async (tool: SpecTool, mode: 'init' | 'add_copilot') => {
      setSetup({ tool });
      setError('');
      try {
        const r = await api.setupSpec(projectId, tool, mode);
        if (!r.ok) {
          const last = r.stderr_tail.trim().split('\n').at(-1) ?? '';
          setSetup({ tool, error: last || `It ended with exit code ${r.exit_code}.` });
          return false;
        }
        setSetup(undefined);
        // The setup's own answer has no Thread in it: a Thread reads its state again.
        if (sessionId) setTick((t) => t + 1);
        else setState(r.state);
        return true;
      } catch (e) {
        setSetup({ tool, error: describeError(e) });
        return false;
      }
    },
    [api, projectId, sessionId],
  );
  const restart = useCallback(async () => {
    await act(async () => {
      const status = await api.service();
      saveRestartReceipt(status, false);
      // Not now: UAM restarts once no Thread is working, as the menu's Restart UAM does.
      await api.restartService({ now: false });
      refreshMeta();
    });
  }, [act, api, refreshMeta]);

  // One value per change: the composer reads it from context and is memoized against everything else.
  return useMemo(
    () => ({
      state,
      draft,
      projectName,
      choice,
      setup,
      busy,
      error,
      answer,
      skip,
      check,
      dismissSetup,
      runSetup,
      restart,
      run,
      onRun,
    }),
    [
      state,
      draft,
      projectName,
      choice,
      setup,
      busy,
      error,
      answer,
      skip,
      check,
      dismissSetup,
      runSetup,
      restart,
      run,
      onRun,
    ],
  );
}
