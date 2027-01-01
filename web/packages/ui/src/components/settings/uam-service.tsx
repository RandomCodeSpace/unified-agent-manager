import { CheckIcon, Heading, List, ListItem, RefreshIcon, Text } from '@nodaic/ui';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type BusyThread, type ServiceStatus } from '../../api';
import {
  clearRestartReceipt,
  readRestartReceipt,
  restartBusyCount,
  restartNewerVersion,
  restartStopLabel,
  restartTargetVersion,
  saveRestartReceipt,
  serviceRestarted,
} from '../../lib/restart';
import { Loading, Note, useApp, useSettings } from '../common';
import { BusyThreads, busyStateInfo, restartQuestion } from '../UamService';
import { Button } from '../ui/button';
import { Fault } from './parts';

interface RestartDone {
  version: string;
  interrupted?: string[];
  interrupted_more?: number;
}

const threads = (n: number) => `${n} ${n === 1 ? 'thread' : 'threads'}`;

/** "A, B and 2 more". */
function listed(names: readonly string[], more = 0): string {
  const all = [...names, ...(more > 0 ? [names.length ? `${more} more` : threads(more)] : [])];
  return all.length > 1 ? `${all.slice(0, -1).join(', ')} and ${all.at(-1)}` : (all[0] ?? '');
}

/**
 * The UAM that runs and its restart (the same version, or an installed update). When no Thread is busy, a press restarts
 * at once; else the row names the busy ones and asks. While the restart waits or runs, the state is read every 2 s; a
 * changed `started_at` or version says that it is done, and which Threads it stopped.
 */
export function UamService() {
  const api = useApi();
  const { meta, refreshMeta } = useApp();
  const { resume_turns } = useSettings();
  const [status, setStatus] = useState<ServiceStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reads, setReads] = useState(0);
  const [action, setAction] = useState<'start' | 'now' | 'idle' | 'cancel' | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [done, setDone] = useState<RestartDone | null>(null);
  /** The busy Threads as they were when Restart was pressed. */
  const [asked, setAsked] = useState<{ busy: BusyThread[]; count: number } | null>(null);
  const refresh = useRef(refreshMeta);
  useEffect(() => {
    refresh.current = refreshMeta;
  });

  function follow(next: ServiceStatus) {
    const receipt = readRestartReceipt();
    const fromReceipt =
      receipt !== null &&
      serviceRestarted({ running: receipt.from_version, started_at: receipt.from_started_at }, next);
    const fromPrev = status !== null && serviceRestarted(status, next);
    if (fromReceipt || fromPrev) {
      clearRestartReceipt();
      setDone({
        version: next.running,
        ...(fromReceipt && receipt.forced && receipt.interrupted?.length
          ? { interrupted: receipt.interrupted, interrupted_more: receipt.interrupted_more }
          : {}),
      });
      refresh.current();
    } else if (receipt && next.restart !== 'pending' && next.restart !== 'restarting') {
      clearRestartReceipt();
    }
    setStatus(next);
  }
  const applyRead = useEffectEvent(follow);

  const metaStarted = meta?.started;
  useEffect(() => {
    let current = true;
    api
      .service()
      .then((s) => {
        if (!current) return;
        applyRead(s);
        setError(null);
      })
      .catch((e: unknown) => current && setError(describeError(e)));
    return () => {
      current = false;
    };
  }, [api, reads, metaStarted]);

  // Keep meta.service in step with status so the word in the list and the logo's menu stay current.
  const listedRestart = meta?.service?.restart;
  const listedInstalled = meta?.service?.installed;
  useEffect(() => {
    if (!status || status.restart === 'restarting') return;
    if (status.restart !== listedRestart || status.installed !== listedInstalled) refresh.current();
  }, [status, listedRestart, listedInstalled]);

  // Poll while the restart waits or runs; a hidden page skips its turns, and a service on its way down is not an error.
  const waiting = status?.restart === 'pending' || status?.restart === 'restarting';
  useEffect(() => {
    if (!waiting) return;
    let current = true;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      api
        .service()
        .then((s) => current && applyRead(s))
        .catch(() => {});
    }, 2000);
    return () => {
      current = false;
      window.clearInterval(timer);
    };
  }, [api, waiting]);

  async function runRestart(now: boolean, kind: 'start' | 'now' | 'idle') {
    if (!status) return false;
    setAction(kind);
    setFailed(null);
    setDone(null);
    saveRestartReceipt(status, now);
    try {
      const next = await api.restartService({ now });
      setAsked(null);
      follow(next);
      return true;
    } catch (e) {
      clearRestartReceipt();
      setFailed(`Could not restart: ${describeError(e)}`);
      // The installed binary may have changed since the status was read.
      setReads((n) => n + 1);
      return false;
    } finally {
      setAction(null);
    }
  }

  async function runCancel() {
    if (!status) return;
    setAction('cancel');
    setFailed(null);
    try {
      const next = await api.cancelRestartService();
      clearRestartReceipt();
      follow(next);
    } catch (e) {
      setFailed(`Could not cancel restart: ${describeError(e)}`);
      setReads((n) => n + 1);
    } finally {
      setAction(null);
    }
  }

  if (!status)
    return error ? (
      <Fault
        tone="warning"
        role="alert"
        title="The UAM version could not be read"
        action={
          <Button size="sm" variant="secondary" onClick={() => setReads((n) => n + 1)}>
            Try again
          </Button>
        }
      >
        {error}
      </Fault>
    ) : (
      <Loading label="Reading the UAM version…" />
    );

  const newer = restartNewerVersion(status);
  const busy = status.busy ?? [];
  const count = restartBusyCount(status);
  const target = restartTargetVersion(status);
  const pending = status.restart === 'pending';
  const restarting = status.restart === 'restarting';
  const doneText =
    done &&
    `UAM restarted on ${done.version}.${done.interrupted?.length ? ` Interrupted: ${listed(done.interrupted, done.interrupted_more)}.` : ''}`;
  // What a restart keeps is behind the info icon of the heading: here stand only the facts of now.
  let text = '';
  if (status.error) text = `Could not read the installed UAM: ${status.error}`;
  else if (restarting) text = `Restarting UAM ${target}…`;
  else if (pending)
    text = [
      'Restarts when no thread is working or waiting.',
      count > 0 &&
        `Waiting for ${listed(
          busy.map((t) => `${t.title} (${busyStateInfo(t.state).label})`),
          count - busy.length,
        )}.`,
      status.backup && 'Waiting for the backup to end. Restart now stops it.',
    ]
      .filter(Boolean)
      .join(' ');
  else if (newer) text = `UAM ${newer} is installed. A restart runs it.`;
  else if (doneText) text = doneText;
  const question = asked && restartQuestion(asked.count, resume_turns);
  return (
    <List aria-label="UAM">
      <ListItem
        data-setting="uam-restart"
        mark={
          <Text as="span" tone={newer || pending ? 'attention' : 'success'}>
            <CheckIcon />
          </Text>
        }
        title={
          <Heading level={2} size="s" info="A restart keeps the flags and the environment.">
            UAM {status.running} is running
          </Heading>
        }
        actions={
          pending ? (
            <>
              {/* It stops the busy Threads at once: this button is the confirm step. */}
              <Button
                size="sm"
                variant="danger"
                loading={action === 'now'}
                disabled={!!action}
                onClick={() => void runRestart(true, 'now')}
              >
                {restartStopLabel(count)}
              </Button>
              <Button size="sm" loading={action === 'cancel'} disabled={!!action} onClick={() => void runCancel()}>
                Cancel restart
              </Button>
            </>
          ) : (
            !status.error && (
              <Button
                size="sm"
                variant={newer ? 'warning' : 'secondary'}
                loading={action === 'start' || restarting}
                disabled={!!action && action !== 'start'}
                onClick={() => (count > 0 ? setAsked({ busy, count }) : void runRestart(false, 'start'))}
              >
                <RefreshIcon />
                {newer ? `Restart onto ${newer}` : `Restart UAM${count > 0 ? '…' : ''}`}
              </Button>
            )
          )
        }
        question={
          question && {
            title: question.title,
            text: (
              <>
                <BusyThreads busy={asked.busy} count={asked.count} />
                <p>{question.text}</p>
              </>
            ),
            onCancel: () => setAsked(null),
            actions: (
              <>
                <Button
                  size="sm"
                  variant="destructive"
                  loading={action === 'now'}
                  disabled={!!action}
                  onClick={() => void runRestart(true, 'now')}
                >
                  {restartStopLabel(asked.count)}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  loading={action === 'idle'}
                  disabled={!!action}
                  onClick={() => void runRestart(false, 'idle')}
                >
                  Restart when idle
                </Button>
              </>
            ),
          }
        }
      >
        <span role="status">{text}</span>
        {doneText && text !== doneText && <Note role="status">{doneText}</Note>}
        {failed && (
          <Note tone="error" role="alert">
            {failed}
          </Note>
        )}
      </ListItem>
    </List>
  );
}
