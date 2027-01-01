import { Dialog } from '@nodaic/ui';
import { useApi } from '../ApiContext';
import { useEffect, useState } from 'react';
import { describeError, provider, type SessionDetail, type SessionSummary } from '../api';
import { suggestionKey } from '../lib/assist';
import { modelChoices } from '../lib/models';
import { Note, useApp, useSettings } from './common';
import { Button } from './ui/button';
import { Select } from './ui/select';
import { arrive } from '../lib/arrive';
import { keptMap } from '../lib/kept';

/* ---------- Suggested replies ---------- */

/** The replies fetched for each Task, by the item its transcript ended with, so a remount never asks again. */
const suggested = keptMap<{ key: string; replies: string[] }>(100);

/**
 * The reply the owner would likely send next, once a turn has completed with an answer: the first of the
 * replies the service suggests, or '' while there is none. The service picks it from what the turn did, asking
 * the Utility model only when more than one reply fits, once per finished turn and only when a composer would
 * show it (`hidden` false); Settings → Conversation turns it off.
 */
export function useSuggestion(session: SessionDetail, hidden: boolean): string {
  const api = useApi();
  const settings = useSettings();
  const key = settings.suggest_replies === false ? '' : suggestionKey(session, session.recent_items ?? session.items);
  const [, setFetched] = useState(0);
  useEffect(() => {
    if (!key || hidden || suggested.get(session.id)?.key === key) return;
    const controller = new AbortController();
    api.suggestions(session.id, controller.signal).then(
      (r) => {
        // Replies the service did not keep (Background AI paused or off) are asked for again on the next look.
        if (controller.signal.aborted || !r.item_id) return;
        suggested.set(session.id, { key, replies: r.replies });
        arrive(() => controller.signal.aborted || setFetched((n) => n + 1));
      },
      () => {},
    );
    return () => controller.abort();
  }, [session.id, key, hidden, api]);
  const cached = suggested.get(session.id);
  return !hidden && key && cached?.key === key ? (cached.replies[0] ?? '') : '';
}

/* ---------- Run again with another model ---------- */

/**
 * Picks the model a Task's last message runs again on, in a new Task with its other settings.
 * Open while `session` is set; `onRun` starts the Task, and the dialog closes once it has.
 */
export function TryModelDialog({
  session,
  files = 0,
  onClose,
  onRun,
}: Readonly<{
  session: SessionSummary | null;
  /** How many files the last message has, where the page knows it: they do not go to the new thread. */
  files?: number;
  onClose: () => void;
  onRun: (model: string) => Promise<void>;
}>) {
  const { meta, settings } = useApp();
  // The last Task shown stays through the exit transition, so the copy never changes on screen.
  const [shown, setShown] = useState(session);
  const [lost, setLost] = useState(files);
  if (session && session !== shown) setShown(session);
  if (session && files !== lost) setLost(files);
  const [model, setModel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const info = shown ? provider(meta, shown.provider) : undefined;
  const choices =
    shown && info
      ? modelChoices(info.models, settings.hidden_models?.[info.name], '').filter((c) => c.model.id !== shown.model)
      : [];
  const chosen = model || choices[0]?.model.id || '';
  return (
    <Dialog
      open={!!session}
      onOpenChange={(o) => !o && onClose()}
      onClosed={() => {
        setModel('');
        setError('');
      }}
      title="Run again with another model"
      info="Starts a new thread in the same project with this thread's last message and settings, on the model you choose. Attachments are not sent again."
      actions={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!chosen}
            onClick={() => {
              setBusy(true);
              setError('');
              onRun(chosen)
                .then(onClose, (e: unknown) => setError(describeError(e)))
                .finally(() => setBusy(false));
            }}
          >
            Start thread
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2">
        {lost > 0 && <Note>{lost === 1 ? 'Its file is' : `Its ${lost} files are`} not sent again.</Note>}
        {choices.length === 0 ? (
          <Note>No other model is offered.</Note>
        ) : (
          <Select
            aria-label="Model"
            value={chosen}
            onValueChange={setModel}
            items={choices.map(({ model: m }) => ({ value: m.id, label: m.name || m.id }))}
          />
        )}
        {error && (
          <Note tone="error" role="alert">
            {error}
          </Note>
        )}
      </div>
    </Dialog>
  );
}
