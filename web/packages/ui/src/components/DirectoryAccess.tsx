import { Suspense, useEffect, useId, useState } from 'react';
import { describeError } from '../api';
import { useApi } from '../ApiContext';
import { Note } from './common';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { lazyAgain } from '../lib/lazyAgain';

const FolderPicker = lazyAgain(() => import('./FolderPicker').then((m) => ({ default: m.FolderPicker })));

type AccessProps = Readonly<{ id: string; project?: boolean; collapsed?: boolean; pending?: boolean }>;

export function DirectoryAccess(props: AccessProps) {
  const [open, setOpen] = useState(!props.collapsed);
  return (
    <section className="flex min-w-0 flex-col gap-2 text-ui">
      {props.collapsed && (
        <Button
          className="self-start"
          variant="secondary"
          size="sm"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? 'Hide folder access' : 'Manage folder access'}
        </Button>
      )}
      {open && <FolderGrants {...props} />}
    </section>
  );
}

function FolderGrants({ id, project, pending }: AccessProps) {
  const api = useApi();
  const picker = useId();
  const [access, setAccess] = useState<Awaited<ReturnType<typeof api.directoryAccess>>>();
  const [dir, setDir] = useState('');
  const [browse, setBrowse] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    api.directoryAccess(project ? 'projects' : 'sessions', id, signal).then(
      (value) => {
        if (!signal.aborted) setAccess(value);
      },
      (e) => {
        if (!signal.aborted) setError(describeError(e));
      },
    );
    return () => controller.abort();
  }, [api, id, project]);

  if (!access) return <Note role={error ? 'alert' : 'status'}>{error || 'Loading folder access…'}</Note>;
  const projectId = project ? id : access.project_id;
  const shared = (project ? access.directories : access.project_directories) ?? [];
  const local = project ? [] : (access.directories ?? []);

  async function change(action: 'grant' | 'revoke', path: string, all: boolean) {
    if (busy || !access || (all && !projectId)) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await api.changeDirectory(all ? 'projects' : 'sessions', all ? projectId! : id, action, path);
      setAccess(
        all && !project
          ? { ...access, project_directories: result.directories ?? [] }
          : { ...access, directories: result.directories },
      );
      if (action === 'grant') setDir('');
      setNotice(
        result.deferred
          ? 'Saved. Copilot could not confirm the change for every open thread. Reopen affected threads to apply it.'
          : action === 'grant'
            ? 'Folder access saved.'
            : 'Grant removed. Other grants and Copilot permissions still apply.',
      );
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <p className="text-caption text-muted">
        Changes save immediately. Copilot can access files under a trusted folder and load its skills and agents.
        {projectId && ' Project access includes all threads and routines in this Project.'}
        {pending && ' Answer the current request separately.'}
      </p>
      {[...local.map((path) => ({ path, all: false })), ...shared.map((path) => ({ path, all: true }))].map(
        ({ path, all }) => (
          <div key={String(all) + path} className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <p className="text-caption text-muted">{all ? 'Project' : 'Thread'}</p>
              <code className="whitespace-pre-wrap [overflow-wrap:anywhere]">{path}</code>
            </div>
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              aria-label={`Revoke ${all ? 'project' : 'thread'} access to ${path}`}
              onClick={() => void change('revoke', path, all)}
            >
              Revoke
            </Button>
          </div>
        ),
      )}
      <div className="flex items-center gap-2">
        <Input
          aria-label="Additional folder"
          placeholder="Absolute folder path"
          value={dir}
          disabled={busy}
          spellCheck={false}
          autoComplete="off"
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.preventDefault();
          }}
          onChange={(e) => setDir(e.target.value)}
        />
        <Button variant="secondary" disabled={busy} aria-expanded={browse} onClick={() => setBrowse(!browse)}>
          Browse
        </Button>
      </div>
      {browse && (
        <Suspense fallback={<Note>Loading folders…</Note>}>
          <FolderPicker
            id={picker}
            start={dir}
            onClose={() => setBrowse(false)}
            onUse={(path) => {
              setDir(path);
              setBrowse(false);
            }}
          />
        </Suspense>
      )}
      <div className="flex flex-wrap gap-2">
        {!project && (
          <Button
            variant="secondary"
            disabled={busy || !dir || local.includes(dir)}
            onClick={() => void change('grant', dir, false)}
          >
            Allow for this thread
          </Button>
        )}
        {projectId && (
          <Button
            variant="secondary"
            disabled={busy || !dir || shared.includes(dir)}
            onClick={() => void change('grant', dir, true)}
          >
            Allow for this Project
          </Button>
        )}
      </div>
      {notice && <Note role="status">{notice}</Note>}
      {error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
    </>
  );
}
