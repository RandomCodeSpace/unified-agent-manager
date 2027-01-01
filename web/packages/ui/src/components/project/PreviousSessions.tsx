import { Row } from '@nodaic/ui';
import { History } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { describeError, providerLabel, type Meta, type PreviousSession, type Project } from '../../api';
import { useApi } from '../../ApiContext';
import type { Mark } from '../../lib/modelMarks';
import { MORE_MARKS } from '../../lib/moreModelMarks';
import { dateTime, Note, Skeleton, useApp } from '../common';
import { useTaskActions } from '../taskActions';
import { Button } from '../ui/button';
import { ColumnPart } from './ProjectFrame';

/** An available provider can import its recorded conversations; Edit project offers Previous sessions only then. */
export const canImport = (meta: Meta | null): boolean =>
  !!meta?.providers.some((p) => p.available && p.capabilities.import);

/** So many rows show at first: what stands below them in the column stays near. */
const FEW = 3;

/** The recorded conversations in the folder of a project that are no threads yet, a row each with Import. */
export function PreviousSessions({ project }: Readonly<{ project: Project }>) {
  const api = useApi();
  const { meta, dispatch } = useApp();
  const actions = useTaskActions();
  const [sessions, setSessions] = useState<PreviousSession[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [all, setAll] = useState(false);
  /** "Import all" progress: how many are done of how many, while it runs. */
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [stopping, setStopping] = useState(false);
  const stop = useRef(false);
  const pending = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    let current = true;
    api
      .previous(project.id)
      .then((list) => {
        if (current) setSessions(list);
      })
      .catch((e: unknown) => {
        if (current) setError(describeError(e));
      });
    return () => {
      current = false;
    };
  }, [api, project.id, refresh]);

  async function importSession(s: PreviousSession) {
    if (pending.current) return;
    pending.current = true;
    setBusy(s.conversation_id);
    setError('');
    try {
      const task = await api.importPrevious(project.id, s.conversation_id);
      dispatch({ type: 'upsert_session', session: task });
      if (alive.current) actions.select(task.id);
    } catch (e) {
      if (alive.current) setError(describeError(e));
    } finally {
      pending.current = false;
      setBusy(null);
    }
  }

  // The rows Import is enabled for, one after another (the host checks each conversation's holder); a failure
  // is noted and the rest go on, Cancel stops after the current one. Nothing opens; the list reloads at the end.
  const importable = (sessions ?? []).filter((s) => !s.in_use);
  async function importAll() {
    if (pending.current || !importable.length) return;
    pending.current = true;
    stop.current = false;
    setStopping(false);
    setBusy('all');
    setError('');
    const failed: string[] = [];
    let done = 0;
    for (const s of importable) {
      if (stop.current) break;
      setProgress({ done, total: importable.length });
      try {
        dispatch({ type: 'upsert_session', session: await api.importPrevious(project.id, s.conversation_id) });
      } catch (e) {
        failed.push(`${s.title || 'Untitled session'}: ${describeError(e)}`);
      }
      done++;
    }
    pending.current = false;
    setProgress(null);
    setBusy(null);
    setError(failed.length ? `${failed.length} of ${done} could not be imported. ${failed.join(' · ')}` : '');
    setSessions(null);
    setRefresh((n) => n + 1);
  }

  const shown = all ? sessions : sessions?.slice(0, FEW);
  return (
    <ColumnPart title="Previous sessions" count={sessions?.length}>
      {sessions === null && !error && <Skeleton label="Loading previous sessions…" rows={2} tile className="-mx-2.5" />}
      {sessions?.length === 0 && <Note>No previous sessions are available to import in this project.</Note>}
      {!!shown?.length && (
        <ul aria-label="Previous sessions" className="-mt-1 flex flex-col">
          {shown.map((s) => (
            <li key={`${s.provider}:${s.conversation_id}`} className="flex items-center gap-2">
              <Row
                size="small"
                className="-ml-2.5 min-w-0 flex-1"
                mark={<ProviderMark provider={s.provider} label={providerLabel(meta, s.provider)} />}
                detail={
                  s.in_use ? (
                    'In use by another client. Close it there, then refresh.'
                  ) : (
                    <time dateTime={s.updated_at}>{dateTime(s.updated_at)}</time>
                  )
                }
                wrap={s.in_use}
              >
                <span title={s.title}>{s.title || 'Untitled session'}</span>
              </Row>
              <Button
                size="sm"
                variant="secondary"
                disabled={s.in_use || !!busy}
                aria-label={`Import ${s.title || 'untitled session'}`}
                onClick={() => void importSession(s)}
              >
                {busy === s.conversation_id ? 'Importing…' : 'Import'}
              </Button>
            </li>
          ))}
          {sessions && shown.length < sessions.length && (
            <li>
              <Row size="small" look="quiet" className="-ml-2.5" onClick={() => setAll(true)}>
                {sessions.length - shown.length} more
              </Row>
            </li>
          )}
        </ul>
      )}
      {!!sessions?.length && <Note>Import makes a thread of a recorded conversation. It sends no message.</Note>}
      {error && (
        <Note role="alert" tone="error">
          {error}
        </Note>
      )}
      <div className="-ml-2.5 flex flex-wrap items-center gap-1">
        {progress && (
          <>
            <Note role="status" className="ml-2.5">
              Importing {progress.done + 1} of {progress.total}…
            </Note>
            <Button
              size="sm"
              tone="info"
              disabled={stopping}
              onClick={() => {
                stop.current = true;
                setStopping(true);
              }}
            >
              Cancel
            </Button>
          </>
        )}
        {!progress && importable.length > 1 && (
          <Button size="sm" tone="info" disabled={!!busy} onClick={() => void importAll()}>
            Import all {importable.length}
          </Button>
        )}
        {!progress && (
          <Button
            size="sm"
            tone="info"
            disabled={!!busy || (sessions === null && !error)}
            onClick={() => {
              setSessions(null);
              setError('');
              setRefresh((n) => n + 1);
            }}
          >
            Refresh
          </Button>
        )}
      </div>
    </ColumnPart>
  );
}

/** The mark of the program that recorded a conversation. */
function ProviderMark({ provider, label }: Readonly<{ provider: string; label: string }>) {
  const mark: Mark | null = provider === 'copilot' ? MORE_MARKS.copilot : null;
  if (!mark) return <History aria-label={label} />;
  return (
    <svg viewBox="0 0 24 24" role="img" aria-label={label} fill={mark.fill} fillRule={mark.fillRule} className="size-4">
      {mark.draw('previous')}
    </svg>
  );
}
