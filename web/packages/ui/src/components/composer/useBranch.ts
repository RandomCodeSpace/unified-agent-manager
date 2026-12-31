import { useEffect, useRef, useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, errorCode, newRequestId, provider, type SessionDetail, type SessionSummary } from '../../api';
import { modelChoices } from '../../lib/models';
import type { OwnQuestion } from '../../lib/ownQuestion';
import { useApp } from '../common';
import { useTaskActions } from '../taskActions';
import type { ComposerRequest } from './useRequest';

/** Branch: a new thread with the conversation up to one answer, in the same folder. It starts no turn. */
export function useBranch({
  session,
  own,
  request: { busy, setBusy, setError },
  onSessionUpdate,
}: {
  session: SessionDetail;
  own: OwnQuestion | null;
  request: ComposerRequest;
  onSessionUpdate: (s: SessionSummary) => void;
}) {
  const api = useApi();
  const { meta, settings } = useApp();
  const { select } = useTaskActions();
  const asked = own?.kind === 'branch' ? own : null;
  const [tried, setTried] = useState<{
    of: OwnQuestion | null;
    model: string;
    /** The one request of this question, also when it is sent again; '' before the first try. */
    requestId: string;
    /** `saved`: the branch exists and could not be added, so the next try only adds it. */
    left?: 'uncertain' | 'saved';
  }>({ of: null, model: '', requestId: '' });
  if (tried.of !== asked) setTried({ of: asked, model: session.model, requestId: '' });
  const { model, requestId, left } = tried;
  const info = provider(meta, session.provider);
  const choices = info ? modelChoices(info.models, settings.hidden_models?.[info.name], session.model) : [];
  // The owner went to another thread meanwhile: the new one does not take the page.
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  async function run(label: string, op: (userItemId: string) => Promise<void>, failed?: (code?: string) => void) {
    if (!asked || busy) return;
    setBusy(label);
    setError(null);
    try {
      await op(asked.userItemId);
    } catch (e) {
      setError(describeError(e));
      failed?.(errorCode(e));
    } finally {
      setBusy(null);
    }
  }
  return {
    model,
    models: [
      { value: '', label: 'Default' },
      ...choices.map(({ model: m, note }) => ({
        value: m.id,
        label: m.name || m.id,
        disabled: note === 'Not offered now',
      })),
    ],
    setModel: (next: string) => setTried({ ...tried, model: next }),
    /** The model belongs to the request: it stays once that was sent. */
    fixed: !!requestId,
    offered: !model || !!info?.models.some((m) => m.id === model),
    left,
    confirm: () => {
      const id = requestId || newRequestId();
      setTried({ ...tried, requestId: id });
      return run(
        'branch',
        async (user_item_id) => {
          const made = await api.fork(session.id, { user_item_id, model, request_id: id });
          if (!here.current) return;
          asked?.done();
          onSessionUpdate(made);
          select(made.id);
        },
        (code) => {
          const next = code === 'fork_uncertain' ? 'uncertain' : code === 'fork_saved' ? 'saved' : undefined;
          setTried({ ...tried, requestId: id, left: next });
        },
      );
    },
    /** Clears only the request of this answer and model, so that a later choice can branch again. */
    dismiss: () =>
      run('dismiss', async (user_item_id) => {
        await api.dismissFork(session.id, { user_item_id, model });
        asked?.cancel();
      }),
  };
}

export type ComposerBranch = ReturnType<typeof useBranch>;
