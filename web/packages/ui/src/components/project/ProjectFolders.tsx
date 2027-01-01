import { Heading, Row, InfoTip } from '@nodaic/ui';
import { Folder } from 'lucide-react';
import { Suspense, useId, useRef, useState } from 'react';
import type { Project } from '../../api';
import { lazyAgain } from '../../lib/lazyAgain';
import { Note } from '../common';
import { useFolderAccess } from '../DirectoryAccess';
import { Button } from '../ui/button';
import { Input } from '../ui/input';

const FolderPicker = lazyAgain(() => import('../FolderPicker').then((m) => ({ default: m.FolderPicker })));

/** The folders that the agents and routines of a project can use besides its own. */
export function ProjectFolders({
  project,
  onTyped,
}: Readonly<{
  project: Project;
  /** A path is written that is not allowed yet. */
  onTyped: (typed: boolean) => void;
}>) {
  const title = useId();
  const picker = useId();
  const { loaded, shared, busy, error, notice, change } = useFolderAccess(project.id, true);
  const [dir, setDir] = useState('');
  const [browse, setBrowse] = useState(false);
  /** The folder that lost its access last. */
  const [taken, setTaken] = useState<string | null>(null);
  const browseButton = useRef<HTMLButtonElement>(null);
  const typed = !!dir.trim();
  const write = (next: string) => {
    setDir(next);
    onTyped(!!next.trim());
  };
  const close = () => {
    setBrowse(false);
    browseButton.current?.focus();
  };
  const revoke = async (path: string) => {
    setTaken(null);
    if (await change('revoke', path, true)) setTaken(path);
  };
  const allow = async (path: string) => {
    setTaken(null);
    if ((await change('grant', path, true)) && path === dir.trim()) write('');
  };
  return (
    <section aria-labelledby={title} className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-center gap-1">
        <Heading level={2} size="s" id={title}>
          Folder access
        </Heading>
        <InfoTip label="Folder access">
          Agents and routines of this project can also use the files, skills and agents in these folders.
        </InfoTip>
      </div>
      {shared.length > 0 && (
        <ul aria-label="Folders with access" className="flex flex-col">
          {shared.map((path) => (
            <li key={path} className="flex items-center gap-2">
              <Row wrap="all" className="-ml-2.5 min-w-0 flex-1" mark={<Folder aria-hidden="true" />}>
                {path}
              </Row>
              <Button
                size="sm"
                tone="neutral"
                disabled={busy}
                aria-label={`Revoke access to ${path}`}
                onClick={() => void revoke(path)}
              >
                Revoke
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-center gap-2">
        <Input
          aria-label="Path of one more folder"
          placeholder="Path of one more folder"
          className="min-w-0 flex-1"
          value={dir}
          disabled={busy || !loaded}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => write(e.target.value)}
        />
        <Button
          ref={browseButton}
          variant="secondary"
          disabled={busy}
          aria-expanded={browse}
          onClick={() => setBrowse(!browse)}
        >
          Browse
        </Button>
        <Button
          variant="secondary"
          disabled={busy || !loaded || !typed || shared.includes(dir.trim())}
          onClick={() => void allow(dir.trim())}
        >
          Allow for all threads
        </Button>
      </div>
      {browse && (
        <Suspense fallback={<Note>Loading folders…</Note>}>
          <FolderPicker
            id={picker}
            start={dir}
            onClose={close}
            onUse={(path) => {
              write(path);
              close();
            }}
          />
        </Suspense>
      )}
      {notice && (
        <div className="flex items-center gap-2">
          <Note role="status">{notice}</Note>
          {taken && (
            <Button size="xs" tone="info" disabled={busy} onClick={() => void allow(taken)}>
              Undo
            </Button>
          )}
        </div>
      )}
      {error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
    </section>
  );
}
