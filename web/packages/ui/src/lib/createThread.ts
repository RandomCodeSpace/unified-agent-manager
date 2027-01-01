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
import { sameData } from './sameProps';
import type { useNoticeLine } from './useNoticeLine';

/** What was asked of the service, in all that says how the Thread runs. */
type Asked = Pick<FirstMessage, 'settings' | 'place' | 'startAfter'>;

/** The Threads that are being made, by Project or issue. */
export type Creating = Map<
  string,
  {
    /** It survives a failure, so a retry makes no second Thread. */
    id: string;
    busy: boolean;
    /** The tries under this ID that can have made the Thread. */
    tried?: readonly Asked[];
    /** The message that can have arrived in `thread` and could not be kept there, with the files that are stored there. */
    message?: SentMessage & { thread: string; stored: ReadonlyMap<File, DraftAttachment> };
  }
>;

/** The Thread is there, but not its first message, and this browser could not keep that in the Thread's composer. */
export class NotKept extends Error {}

const local = (branch: string, remote?: boolean) => (remote ? branch.replace(/^[^/]+\//, '') : branch);

/** Whether the Thread runs where it was asked to. `folder` is the branch that the Project's folder had before. */
function inPlace(
  { worktree, branch }: SessionSummary,
  place: ThreadPlace | undefined,
  folder: string | undefined,
  tried: readonly Asked[],
) {
  if ((place?.mode === 'worktree') !== !!worktree) return false;
  if (place?.mode === 'switch') return !branch || !place.branch || branch === local(place.branch, place.remote);
  // An earlier try can have made the branch that the folder has now.
  if (place?.mode === 'branch')
    return !branch || branch !== folder || tried.some((one) => one.place?.mode === 'branch');
  if (!worktree || !place) return true;
  if (place.branch || worktree.existing)
    return !!place.branch && !!worktree.existing && worktree.branch === local(place.branch, place.remote);
  const base = (name?: string) => (name === 'HEAD' ? undefined : name?.replace(/^origin\//, ''));
  return !base(place.base) || !base(worktree.base) || base(place.base) === base(worktree.base);
}

/** The service starts an Assisted Thread in Safe when the CLI refuses Assisted at the open. An earlier try in Safe is none. */
const fellBack = (s: SessionSummary, { settings }: Asked, tried: readonly Asked[]) =>
  settings.mode === 'assisted' && s.mode === 'safe' && !tried.some((one) => one.settings.mode === 'safe');

/** What the service fills in or leaves as it was asked, the same in its answer and in what was asked. */
const SETTINGS: [words: string, of: (from: Asked['settings'] | SessionSummary) => unknown][] = [
  ['with another effort', (from) => from.effort || ''],
  ['with another context size', (from) => from.context_size || 'default'],
  ['with another budget', ({ budget }) => [budget?.credits ?? 0, budget?.quota_percent ?? 0]],
  ['with another agent', (from) => from.agent || ''],
  ['with another output style', (from) => from.output_style],
  ['with other skills', (from) => from.skills && [...from.skills].sort()],
];

/**
 * How the Thread is not, or may not be, what was asked: an earlier try with the same request ID made it. Empty when it
 * is. The answer does not say all of it; for the rest, the tries that can have made this Thread do.
 */
function otherThan(
  s: SessionSummary,
  projectId: string,
  asked: Asked,
  folder: string | undefined,
  tried: readonly Asked[],
): string {
  const { settings } = asked;
  const seen = (one: Asked) => [
    s.mode !== one.settings.mode && !fellBack(s, one, tried) && `with ${PERMISSION_LABEL[s.mode]}`,
    s.project_id !== projectId && 'in another project',
    !inPlace(s, one.place, folder, tried) && 'in another place',
    (s.provider !== one.settings.provider || (!!one.settings.model && s.model !== one.settings.model)) &&
      'on another model',
  ];
  const auto = !!settings.autopilot;
  const runsAuto = s.execution?.known ? s.execution.mode === 'autopilot' : undefined;
  const differs = [
    ...seen(asked),
    ...SETTINGS.map(([words, of]) => {
      const [want, has] = [of(settings), of(s)];
      const others = tried.map((one) => of(one.settings)).filter((other) => !sameData(other, want));
      // Left open, the service says what it chose itself.
      const other = want === undefined ? others.some((one) => sameData(one, has)) : !sameData(has, want);
      return others.length > 0 && other && words;
    }),
    tried.length > 0 && runsAuto === !auto && (auto ? 'without Autopilot' : 'with Autopilot'),
  ].filter(Boolean);
  if (differs.length) return `UAM started it ${differs.join(' and ')}, not as you chose`;
  const makers = tried.filter((one) => !seen(one).some(Boolean));
  const from = ({ place }: Asked) => place && [place.mode, place.base, place.branch, !!place.remote];
  const may = [
    makers.some((one) => !sameData(from(one), from(asked))) && 'in another place',
    // The answer can come while the service still turns Autopilot on.
    makers.some((one) => !!one.settings.autopilot !== auto) &&
      !(auto && runsAuto) &&
      (auto ? 'without Autopilot' : 'with Autopilot'),
    makers.some((one) => one.startAfter !== asked.startAfter) && 'with another start',
  ].filter(Boolean);
  return may.length ? `UAM may have started it ${may.join(' and ')}, not as you chose` : '';
}

/** A refusal: the service did nothing. After any other failure it can have done it. */
const refused = (e: unknown) => e instanceof ApiError && e.status >= 400 && e.status < 500;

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
  const tried = entry.tried ?? [];
  const asked: Asked = { settings: first.settings, place: first.place, startAfter: first.startAfter };
  let { text, command } = first;
  let s: SessionSummary;
  let isAsked = false;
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
    isAsked = true;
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
    creating.set(key, { ...entry, busy: false, tried: isAsked && !refused(e) ? [...tried, asked] : tried });
    if (errorCode(e) === SIGNED_OUT || errorCode(e) === ACCOUNT_NOT_LINKED) refreshMeta();
    throw new Error(issue ? describeError(e) : `Could not start the thread: ${describeError(e)}`, { cause: e });
  }
  creating.delete(key);
  const inSafe = fellBack(s, asked, tried);
  if (inSafe) refreshMeta();
  sessionsUpdate(() => dispatch({ type: 'upsert_session', session: s }));
  const other = otherThan(s, projectId, asked, folder, tried);
  if (other && !issue)
    throw new Error(`The thread was created, but your message was not sent: ${other}. Send again to start a new one.`);
  const before = entry.message?.thread === s.id ? entry.message : undefined;
  // Every file goes up, so one that fails costs none of the others; the stored ones wait in the draft.
  const ups = await Promise.allSettled(
    first.uploads.map(async ({ file }): Promise<DraftAttachment> => {
      // Under another ID it would be another message, and the one from before can have arrived.
      const there = before?.stored.get(file);
      if (there) return there;
      const { id, name, size, mime } = await api.upload(s.id, file, () => {}).done;
      // The kind the service sniffed, not the name's: a draft kept after a failed Send shows it.
      return { id, name, size: size ?? file.size, kind: kindOf(mime) };
    }),
  );
  const stored = new Map<File, DraftAttachment>();
  const lost: string[] = [];
  // An issue has one Thread at a time, so its message waits in this one.
  let failed = other;
  ups.forEach((r, i) => {
    const { file } = first.uploads[i];
    if (r.status === 'fulfilled') {
      stored.set(file, r.value);
      return;
    }
    lost.push(file.name);
    failed ||= `${file.name} did not upload: ${describeError(r.reason)}`;
  });
  const sent = [...stored.values()];
  const what = sentWith(
    first.files,
    sent.map((a) => a.id),
    command ? command.name : ownSettings(s),
  );
  let sentAs: string | undefined;
  if (!failed) {
    sentAs = sameMessage(before, text, what) ? before.id : newRequestId();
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
      if (refused(e)) sentAs = undefined;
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
      tried: [asked],
      message: sentAs ? { id: sentAs, text, with: what, thread: s.id, stored } : undefined,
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
