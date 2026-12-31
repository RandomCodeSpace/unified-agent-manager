// A question that the owner started on one of their messages, in the places of the message field, as a request of the agent
// has them (AskForm). The head is quiet: nothing works and nobody waits. The draft stays in the field behind it.

import type { ComposerAsk, ComposerLive } from '@nodaic/chat';
import { Field, Text } from '@nodaic/ui';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { SessionDetail, SessionSummary } from '../../api';
import { clockTime } from '../../lib/clock';
import type { Editing, OwnQuestion } from '../../lib/ownQuestion';
import { plural } from '../../lib/plural';
import { Note } from '../common';
import { RewindBody, rewindWords } from '../Rewind';
import { Button } from '../ui/button';
import { Select } from '../ui/select';
import { useBranch, type ComposerBranch } from './useBranch';
import { COARSE } from './shared';
import { focusField, type ComposerRequest } from './useRequest';
import { useRewind, useRewindRead, type RewindRead } from './useRewind';
import type { MessageBoxState } from './useMessageBox';

/** What each of them reads and does. */
export function useOwn({
  session,
  own,
  box: { form },
  request,
  onSessionUpdate,
}: {
  session: SessionDetail;
  own: OwnQuestion | null;
  box: MessageBoxState;
  request: ComposerRequest;
  onSessionUpdate: (s: SessionSummary) => void;
}) {
  const read = useRewindRead(session, own);
  const rewind = useRewind({ session, own, read, request });
  const branch = useBranch({ session, own, request, onSessionUpdate });
  // What was said about the one before is not about this one.
  const { setError } = request;
  const [asked, setAsked] = useState(own);
  if (asked !== own) {
    setAsked(own);
    setError(null);
  }
  // The person goes on in the form, where Escape leaves it, or in the text of an edit. On a touch screen the keyboard
  // would rise over what goes away.
  useEffect(() => {
    if (!own) return;
    if (own.kind !== 'edit') form.current?.focus({ preventScroll: true });
    else if (!window.matchMedia(COARSE).matches) focusField(form.current);
  }, [own, form]);
  return { own, read, rewind, branch };
}

export type OwnForm = ReturnType<typeof useOwn>;

function headOf(own: OwnQuestion): { state: string; text: string } {
  if (own.kind === 'edit') return { state: 'Edit', text: `your message from ${clockTime(own.time)}` };
  const { start } = own;
  return own.kind === 'rewind'
    ? { state: 'Rewind', text: start ? `to before “${start}”` : 'to before this message' }
    : { state: 'Branch', text: start ? `after “${start}”` : 'after this answer' };
}

/** The head of the field while a question of the owner has it. */
export function useOwnHead(own: OwnQuestion | null, live: ComposerLive | undefined): ComposerLive | undefined {
  return useMemo(
    () =>
      own
        ? {
            ...live,
            ...headOf(own),
            code: false,
            tone: 'neutral',
            since: undefined,
            time: undefined,
            progress: undefined,
          }
        : live,
    [own, live],
  );
}

/** What the button of an edit does, in words. */
export const editWords = (read: RewindRead) => (read.preview ? `${rewindWords(read)}, then send` : 'Rewind and send');

/** The question of the owner in the places of the field. `send`: the button of an edit, which sends the text. */
export function ownAsk({
  form: { own, read, rewind, branch },
  workdir,
  busy,
  draftWaits,
  send,
}: {
  form: OwnForm & { own: OwnQuestion };
  workdir: string;
  busy: string | null;
  /** A draft waits for the end of the edit. */
  draftWaits: boolean;
  send: ReactNode;
}): ComposerAsk {
  // New buttons come with what they are about: the field takes no press on them for a moment (Nodaic's Composer).
  const id = `${own.kind} ${own.userItemId} ${read.preview?.token ?? ''}`;
  const cancel = (
    <Button size="md" variant="secondary" disabled={!!busy} onClick={own.cancel}>
      Cancel
    </Button>
  );
  if (own.kind === 'branch')
    return {
      id,
      field: false,
      question: <BranchBody branch={branch} busy={!!busy} />,
      note: 'Both threads use the same project and files',
      no: branch.left ? (
        <span className="flex flex-wrap gap-2 [&>*]:grow">
          <Button size="md" variant="secondary" loading={busy === 'dismiss'} disabled={!!busy} onClick={branch.dismiss}>
            Dismiss
          </Button>
          {cancel}
        </span>
      ) : (
        cancel
      ),
      yes: (
        <Button
          size="md"
          variant="primary"
          loading={busy === 'branch'}
          disabled={!!busy || branch.left === 'uncertain' || !branch.offered}
          onClick={() => void branch.confirm()}
        >
          {branch.left === 'saved' ? 'Add the existing branch' : 'Branch thread'}
        </Button>
      ),
    };
  const body = <RewindBody rewind={read} workdir={workdir} busy={!!busy} />;
  if (own.kind === 'edit')
    return {
      id,
      question: (
        <OwnBody>
          {body}
          <Unsent editing={own} />
          {read.note && (
            <Note tone={read.note.tone} role="alert">
              {read.note.text}
            </Note>
          )}
        </OwnBody>
      ),
      note: draftWaits ? 'Your other draft comes back after this' : undefined,
      no: cancel,
      yes: send,
    };
  return {
    id,
    field: false,
    question: <OwnBody>{body}</OwnBody>,
    note: 'Copilot’s background work stays, and so does a file that changed after its last write',
    no: cancel,
    yes: (
      <Button
        size="md"
        variant="destructive"
        loading={busy === 'rewind'}
        disabled={!!busy || !read.preview}
        onClick={() => void rewind.confirm()}
      >
        {rewindWords(read)}
      </Button>
    ),
  };
}

const OwnBody = ({ children }: Readonly<{ children: ReactNode }>) => (
  <div data-request="" className="flex flex-col gap-2 [&>*]:min-w-0">
    {children}
  </div>
);

/** The files of the original prompt that cannot go again. */
function Unsent({ editing: { attachments } }: Readonly<{ editing: Editing }>) {
  const lost = attachments.filter((a) => !a.id).length;
  return (
    lost > 0 && (
      <Note>
        {plural(lost, 'attachment')} of the original prompt {lost === 1 ? 'has' : 'have'} no stored copy and cannot be
        sent again.
      </Note>
    )
  );
}

function BranchBody({ branch, busy }: Readonly<{ branch: ComposerBranch; busy: boolean }>) {
  return (
    <OwnBody>
      <Text>A new thread gets the conversation up to this answer. No message goes out until you continue.</Text>
      <Field label="Model" className="max-w-80">
        <Select
          wide
          value={branch.model}
          onValueChange={branch.setModel}
          disabled={busy || branch.fixed}
          items={branch.models}
        />
      </Field>
      {branch.left && (
        <Note>
          {branch.left === 'uncertain'
            ? 'A Copilot session may still exist for this branch. Dismiss clears this request so you can branch again; it does not delete that session.'
            : 'The Copilot session for this branch exists. Add the existing branch tries again; Dismiss clears this request and does not delete that session.'}
        </Note>
      )}
    </OwnBody>
  );
}
