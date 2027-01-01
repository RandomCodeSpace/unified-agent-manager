import { Code, InfoTip } from '@nodaic/ui';
import { Suspense, useEffect, useId, useState } from 'react';
import { describeError } from '../api';
import { useApi } from '../ApiContext';
import { Note } from './common';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { lazyAgain } from '../lib/lazyAgain';

const FolderPicker = lazyAgain(() => import('./FolderPicker').then((m) => ({ default: m.FolderPicker })));

const FOLDER_ACCESS =
  'Changes save immediately. Copilot can access files under a trusted folder and load its skills and agents. Access for the project includes all its threads and routines.';

type AccessProps = Readonly<{ id: string; collapsed?: boolean; pending?: boolean }>;

/** The folders that a thread can use besides its own. Those of a project are in Edit project (project/ProjectFolders.tsx). */
export function DirectoryAccess(props: AccessProps) {
  const [open, setOpen] = useState(!props.collapsed);
  return (
    <section className="flex min-w-0 flex-col gap-2 text-ui">
      <div className="flex items-center gap-1">
        {props.collapsed && (
          <Button variant="secondary" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? 'Hide folder access' : 'Manage folder access'}
          </Button>
        )}
        {open && <InfoTip label="folder access">{FOLDER_ACCESS}</InfoTip>}
      </div>
      {open && <FolderGrants {...props} />}
    </section>
  );
}

/** The folders of a thread or of a project, and what gives and takes the access; each change is saved at once. */
export function useFolderAccess(id: string, project: boolean) {
  const api = useApi();
  const [access, setAccess] = useState<Awaited<ReturnType<typeof api.directoryAccess>>>();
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
  const projectId = project ? id : access?.project_id;

  /** `all`: for the complete project. Resolves with whether it is done. */
  async function change(action: 'grant' | 'revoke', path: string, all: boolean): Promise<boolean> {
    if (busy || !access || (all && !projectId)) return false;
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
      setNotice(
        result.deferred
          ? 'Saved. Copilot could not confirm the change for every open thread. Reopen affected threads to apply it.'
          : action === 'grant'
            ? 'Folder access saved.'
            : 'Grant removed. Other grants and Copilot permissions still apply.',
      );
      return true;
    } catch (e) {
      setError(describeError(e));
      return false;
    } finally {
      setBusy(false);
    }
  }
  return {
    loaded: !!access,
    /** Of the project. */
    shared: (project ? access?.directories : access?.project_directories) ?? [],
    /** Of the thread alone. */
    local: project ? [] : (access?.directories ?? []),
    projectId,
    busy,
    error,
    notice,
    change,
  };
}

function FolderGrants({ id, pending }: AccessProps) {
  const picker = useId();
  const { loaded, shared, local, projectId, busy, error, notice, change } = useFolderAccess(id, false);
  const [dir, setDir] = useState('');
  const [browse, setBrowse] = useState(false);
  if (!loaded) return <Note role={error ? 'alert' : 'status'}>{error || 'Loading folder access…'}</Note>;
  const grant = async (all: boolean) => {
    if (await change('grant', dir, all)) setDir('');
  };
  return (
    <>
      {pending && <p className="text-caption text-muted">Answer the current request separately.</p>}
      {[...local.map((path) => ({ path, all: false })), ...shared.map((path) => ({ path, all: true }))].map(
        ({ path, all }) => (
          <div key={String(all) + path} className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <p className="text-caption text-muted">{all ? 'Project' : 'Thread'}</p>
              <Code plain className="whitespace-pre-wrap">
                {path}
              </Code>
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
        <Button variant="secondary" disabled={busy || !dir || local.includes(dir)} onClick={() => void grant(false)}>
          Allow for this thread
        </Button>
        {projectId && (
          <Button variant="secondary" disabled={busy || !dir || shared.includes(dir)} onClick={() => void grant(true)}>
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
