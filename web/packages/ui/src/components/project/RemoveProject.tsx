import { Question } from '@nodaic/ui';
import { useState } from 'react';
import { describeError, type Project, type SessionSummary } from '../../api';
import { useApi } from '../../ApiContext';
import { plural } from '../../lib/plural';
import { Note } from '../common';
import { Button } from '../ui/button';
import { ColumnPart } from './ProjectFrame';

/** Takes a project out of UAM: what is in the way stands there before the press, and the question opens in its place. */
export function RemoveProject({
  project,
  threads,
  onShowThreads,
  onRemoved,
}: Readonly<{
  project: Project;
  /** All of the project, the archived ones too. */
  threads: readonly SessionSummary[];
  onShowThreads: () => void;
  onRemoved: () => void;
}>) {
  const api = useApi();
  const [asks, setAsks] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const open = threads.filter((t) => t.stage !== 'archived').length;
  const all = threads.length;
  const its = all ? ` and its ${all === 1 ? 'one thread' : plural(all, 'thread')}` : '';
  const stop = () => {
    setAsks(false);
    setError('');
  };
  async function remove() {
    setBusy(true);
    setError('');
    try {
      await api.deleteProject(project.id);
      onRemoved();
    } catch (e) {
      // The question stays open with the reason: a thread that is not archived, or a worktree that is still there.
      setError(describeError(e));
      setBusy(false);
    }
  }
  return (
    <ColumnPart title="Remove project" info="Takes the project and its threads out of UAM. The folder stays.">
      <Question
        // A thread that was not archived in the meantime is in the way again.
        open={asks && !open}
        title={`Remove ${project.name}${its} from UAM? Its folder and the conversations of Copilot stay.`}
        cancelLabel="Keep it"
        onCancel={stop}
        actions={
          <Button variant="danger" loading={busy} onClick={() => void remove()}>
            Remove project
          </Button>
        }
      >
        {open > 0 && (
          <Note>
            First archive its threads: {open} of {all} {open === 1 ? 'is' : 'are'} not archived.
          </Note>
        )}
        <div className="mt-2.5 flex">
          {open > 0 ? (
            <Button variant="secondary" onClick={onShowThreads}>
              {open === 1 ? 'Show the thread' : `Show the ${open} threads`}
            </Button>
          ) : (
            <Button variant="secondary" onClick={() => setAsks(true)}>
              Remove project
            </Button>
          )}
        </div>
      </Question>
      {asks && error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
    </ColumnPart>
  );
}
