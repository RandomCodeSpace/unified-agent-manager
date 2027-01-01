// Creates a Thread and sends its first message. The page of a new Thread calls it, so it comes with the code of that.
import {
  ACCOUNT_NOT_LINKED,
  ApiError,
  SIGNED_OUT,
  describeError,
  errorCode,
  newRequestId,
  provider,
  type ApiClient,
  type Meta,
  type SessionSummary,
  type ThreadPlace,
} from '../api';
import type { FirstMessage } from '../components/Composer';
import { PERMISSION_LABEL } from '../components/composer/shared';
import type { StartIssue } from '../components/OpenIssues';
import type { PageStore } from '../state/pageStore';
import { kindOf } from './attachments';
import {
  createRequest,
  draftKey,
  ownSettings,
  sameMessage,
  sentWith,
  writeDraft,
  type DraftAttachment,
  type SentMessage,
} from './drafts';
import { sessionsUpdate } from './overlays';
import type { useNoticeLine } from './useNoticeLine';

/** What was asked of the service, in what an answer is compared with. */
type Asked = Pick<FirstMessage, 'place'> & { mode: FirstMessage['settings']['mode'] };

/** The Threads that are being made, by Project or issue. */
export type Creating = Map<
  string,
  {
    /** It survives a failure, so a retry makes no second Thread. */
    id: string;
    busy: boolean;
    /** The first try under this ID, if nobody knows whether it made the Thread. */
    tried?: Asked;
    /** The message that the Thread did not take, and that could not be kept there. */
    message?: SentMessage;
  }
>;

/** The Thread is there, but not its first message, and this browser could not keep that in the Thread's composer. */
export class NotKept extends Error {}

const local = (branch: string, remote?: boolean) => (remote ? branch.replace(/^[^/]+\//, '') : branch);

/** Whether the Thread runs where it was asked to. `folder` is the branch that the Project's folder had before. */
function inPlace(
  { worktree, branch }: SessionSummary,
  place: ThreadPlace | undefined,
  folder?: string,
  before?: Asked,
) {
  if ((place?.mode === 'worktree') !== !!worktree) return false;
  if (place?.mode === 'switch') return !branch || !place.branch || branch === local(place.branch, place.remote);
  // The first try can have made the branch that the folder has now.
  if (place?.mode === 'branch') return !branch || branch !== folder || before?.place?.mode === 'branch';
  if (!worktree || !place) return true;
  if (place.branch || worktree.existing)
    return !!place.branch && !!worktree.existing && worktree.branch === local(place.branch, place.remote);
  const base = (name?: string) => (name === 'HEAD' ? undefined : name?.replace(/^origin\//, ''));
  return !base(place.base) || !base(worktree.base) || base(place.base) === base(worktree.base);
}

/** The service starts an Assisted Thread in Safe when the CLI refuses Assisted at the open. An earlier try in Safe is none. */
const fellBack = (s: SessionSummary, { settings }: FirstMessage, tried: Asked | undefined) =>
  settings.mode === 'assisted' && s.mode === 'safe' && tried?.mode !== 'safe';

/** In which way the Thread is not what was asked: an earlier try with the same request ID made it. Empty when it is. */
function otherThan(
  s: SessionSummary,
  projectId: string,
  first: FirstMessage,
  folder: string | undefined,
  tried: Asked | undefined,
): string {
  const { mode, model, provider: runs } = first.settings;
  return [
    s.mode !== mode && !fellBack(s, first, tried) && `with ${PERMISSION_LABEL[s.mode]}`,
    s.project_id !== projectId && 'in another project',
    !inPlace(s, first.place, folder, tried) && 'in another place',
    (s.provider !== runs || (!!model && s.model !== model)) && 'on another model',
  ]
    .filter(Boolean)
    .join(' and ');
}

/**
 * A new Task's first Send: create the Task with the chosen settings, upload the held
 * attachments to it, send the message, then open it. A failed create throws, so the draft
 * keeps the text and says why; once the Task exists it opens whatever happens next, and a
 * message that was not accepted waits in its composer with the reason on the notice line.
 *
 * With `issue`, the service names the Task and writes its first message from that open issue, with
 * the text as the instruction. `stay` leaves the page as it is, as others start with it: why its
 * message was not sent is then the answer, not a notice.
 *
 * It throws too, and the draft stays, when an earlier try had made the Task in another way than is asked now, and when
 * the message could not be kept in the composer of the Task (`NotKept`).
 */
export async function createThread(
  {
    api,
    meta,
    refreshMeta,
    dispatch,
    select,
    setNotice,
    setFirstSendNotice,
    creating,
    folder,
  }: {
    api: ApiClient;
    meta: Meta | null;
    refreshMeta: () => void;
    dispatch: PageStore['dispatch'];
    select: (id: string) => void;
    creating: Creating;
    /** The branch that the folder of the Project has now. */
    folder: string | undefined;
  } & Pick<ReturnType<typeof useNoticeLine>, 'setNotice' | 'setFirstSendNotice'>,
  projectId: string,
  first: FirstMessage,
  issue?: Parameters<StartIssue>[1],
): Promise<string> {
  const key = issue ? `${projectId} ${issue.url}` : projectId;
  const entry: Parameters<Creating['set']>[1] = creating.get(key) ?? { id: newRequestId(), busy: false };
  if (entry.busy) throw new Error('This thread is already being created.');
  creating.set(key, { ...entry, busy: true });
  let { text, command } = first;
  let s: SessionSummary;
  /** Set once the service is asked. */
  let asked: Asked | undefined;
  try {
    const info = provider(meta, first.settings.provider);
    if (info?.starting) throw new Error(`${info.reason} Your message stays here.`);
    // Signed out, the service decides: a custom model runs without the sign-in.
    if (info && !info.available && !info.signed_out)
      throw new Error(`${info.display_name} is unavailable: ${info.reason || 'not installed'}`);
    const from =
      issue &&
      (await api.readIssue(projectId, issue.number, command?.args ?? text, ...(issue.project ? [issue.project] : [])));
    if (from) {
      text = command ? `/${command.name} ${from.text}` : from.text;
      command = command && { ...command, args: from.text };
    }
    // The task names the branch, not the command it is sent with.
    const about = first.command?.args || first.text;
    asked = { mode: first.settings.mode, place: first.place };
    s = await api.createSession({
      ...createRequest(projectId, first.settings, entry.id),
      ...(from && { name: from.name, issue: from.issue }),
      ...(first.startAfter && { start_after: first.startAfter }),
      // A place that makes a branch is made before the message is sent: the message goes along, to name the branch.
      ...(first.place && {
        place: {
          ...first.place,
          ...(about.trim() &&
            (first.place.mode === 'branch' || (first.place.mode === 'worktree' && !first.place.branch)) && {
              about: about.slice(0, 2000),
            }),
        },
      }),
    });
  } catch (e) {
    // A refusal made nothing. Any other failure can have made the Thread.
    const refused = e instanceof ApiError && e.status >= 400 && e.status < 500;
    creating.set(key, { ...entry, busy: false, tried: entry.tried ?? (refused ? undefined : asked) });
    if (errorCode(e) === SIGNED_OUT || errorCode(e) === ACCOUNT_NOT_LINKED) refreshMeta();
    throw new Error(issue ? describeError(e) : `Could not start the thread: ${describeError(e)}`, { cause: e });
  }
  creating.delete(key);
  const inSafe = fellBack(s, first, entry.tried);
  if (inSafe) refreshMeta();
  sessionsUpdate(() => dispatch({ type: 'upsert_session', session: s }));
  const other = otherThan(s, projectId, first, folder, entry.tried);
  if (other && !issue)
    throw new Error(
      `The thread was created, but your message was not sent: UAM started it ${other}, not as you chose. Send again to start a new one.`,
    );
  // Every file goes up, so one that fails costs none of the others; the stored ones wait in the draft.
  const ups = await Promise.allSettled(first.uploads.map((u) => api.upload(s.id, u.file, () => {}).done));
  const sent: DraftAttachment[] = [];
  const lost: string[] = [];
  // An issue has one Thread at a time, so its message waits in this one.
  let failed = other && `UAM started it ${other}, not as you chose`;
  ups.forEach((r, i) => {
    const file = first.uploads[i].file;
    if (r.status === 'fulfilled') {
      // The kind the service sniffed, not the name's: a draft kept after a failed Send shows it.
      sent.push({
        id: r.value.id,
        name: r.value.name,
        size: r.value.size ?? file.size,
        kind: kindOf(r.value.mime),
      });
      return;
    }
    lost.push(file.name);
    failed ||= `${file.name} did not upload: ${describeError(r.reason)}`;
  });
  const what = sentWith(
    first.files,
    sent.map((a) => a.id),
    command ? command.name : ownSettings(s),
  );
  let sentAs: string | undefined;
  if (!failed) {
    sentAs = sameMessage(entry.message, text, what) ? entry.message.id : newRequestId();
    try {
      const extras = {
        ...(first.files.length ? { files: first.files } : {}),
        ...(sent.length ? { attachments: sent.map((a) => a.id) } : {}),
        ...(first.specKit && { spec_kit: first.specKit }),
      };
      const sub = command
        ? await api.command(s.id, command.name, command.args, sentAs, extras)
        : await api.prompt(s.id, text, sentAs, 'send', extras);
      if (sub.status !== 'accepted' && sub.status !== 'queued') {
        failed = sub.error || `the message was ${sub.status}`;
        if (sub.status !== 'uncertain') sentAs = undefined;
      }
    } catch (e) {
      failed = describeError(e);
    }
  }
  const kept =
    !failed ||
    writeDraft(draftKey(s.id), {
      text,
      files: first.files,
      attachments: sent,
      specKit: first.specKit,
      sentAs,
      sentWith: what,
    });
  if (!kept) {
    if (issue) throw new NotKept(failed);
    // The next Send finds this Thread again, and gives it the message.
    creating.set(key, {
      id: entry.id,
      busy: false,
      tried: entry.tried ?? asked,
      message: sentAs ? { id: sentAs, text, with: what } : undefined,
    });
    throw new NotKept(
      `The thread was created, but its first message was not sent: ${failed}. This browser could not keep it there, so it stays here. Send again to give it to that thread.`,
    );
  }
  const fallback = inSafe ? 'Assisted is unavailable, so this thread starts in Safe.' : null;
  if (issue?.stay) {
    if (fallback) setNotice(fallback);
    return failed;
  }
  select(s.id);
  const notices = fallback ? [fallback] : [];
  // A browser file cannot be kept past this page, so the notice names each one to attach again.
  if (failed)
    notices.push(
      `The thread was created, but its first message was not sent: ${failed}. The message is in its composer${
        lost.length ? `; attach ${lost.join(', ')} again` : ''
      }.`,
    );
  const notice = notices.join(' ');
  if (notice) setNotice(notice);
  if (failed) setFirstSendNotice({ task: s.id, text: notice, rest: fallback });
  return '';
}
