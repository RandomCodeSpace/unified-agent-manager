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
import { createRequest, draftKey, ownSettings, sentWith, writeDraft, type DraftAttachment } from './drafts';
import { sessionsUpdate } from './overlays';
import { sameData } from './sameProps';
import type { useNoticeLine } from './useNoticeLine';

/** What was asked of the service, in all that says how the Thread runs. */
type Asked = Pick<FirstMessage, 'settings' | 'place' | 'startAfter'>;

/** A message as the person wrote it: what the service made of it since, such as the IDs of its files, makes it no other one. */
type Said = Pick<FirstMessage, 'text' | 'command' | 'files' | 'uploads'>;
const sameSaid = (a: Said, b: Said) =>
  a.text === b.text &&
  sameData([a.command, a.files], [b.command, b.files]) &&
  a.uploads.length === b.uploads.length &&
  a.uploads.every(({ file }, i) => file === b.uploads[i].file);

/** The Threads that are being made, by Project or issue. */
export type Creating = Map<
  string,
  {
    /** It survives a failure, so a retry makes no second Thread. */
    id: string;
    busy: boolean;
    /** The tries under this ID that got no answer: one of them can have made the Thread. */
    tried?: readonly Asked[];
    /** The Thread that the service gave, while its first message is still here. */
    made?: {
      id: string;
      as: Asked;
      /** The messages that it can have, by request ID. */
      sent: ReadonlyMap<string, Said>;
      /** The files that are stored there. */
      stored: ReadonlyMap<File, DraftAttachment>;
    };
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

const budgetOf = ({ budget }: { budget?: { credits?: number; quota_percent?: number } }) => [
  budget?.credits ?? 0,
  budget?.quota_percent ?? 0,
];

/** The service starts an Assisted Thread in Safe when the CLI refuses Assisted at the open. An earlier try in Safe is none. */
const fellBack = (s: SessionSummary, { settings }: Asked, tried: readonly Asked[]) =>
  settings.mode === 'assisted' && s.mode === 'safe' && !tried.some((one) => one.settings.mode === 'safe');

/**
 * What says how a Thread runs: as it was asked, and as the answer has it. Undefined where the request leaves it open, or
 * where the answer does not say it.
 */
const CHOICES: [
  words: (s: SessionSummary, asked: Asked) => string,
  of: (asked: Asked) => unknown,
  has: (s: SessionSummary) => unknown,
][] = [
  [(s) => `with ${PERMISSION_LABEL[s.mode]}`, ({ settings }) => settings.mode, (s) => s.mode],
  [() => 'on another model', ({ settings }) => settings.provider, (s) => s.provider],
  [() => 'on another model', ({ settings }) => settings.model || undefined, (s) => s.model],
  [() => 'with another effort', ({ settings }) => settings.effort || undefined, (s) => s.effort || ''],
  [
    () => 'with another context size',
    ({ settings: { context_size: size } }) => (size === 'default' ? undefined : size || undefined),
    (s) => s.context_size || 'default',
  ],
  [() => 'with another budget', ({ settings }) => budgetOf(settings), budgetOf],
  [() => 'with another agent', ({ settings }) => settings.agent || '', (s) => s.agent || ''],
  [() => 'with another output style', ({ settings }) => settings.output_style || undefined, (s) => s.output_style],
  [() => 'with other skills', ({ settings }) => settings.skills && [...settings.skills].sort(), (s) => s.skills],
  [
    (_, { settings }) => (settings.autopilot ? 'without Autopilot' : 'with Autopilot'),
    ({ settings }) => !!settings.autopilot,
    // Without it, the service can still be turning it on.
    (s) => (s.execution?.known && s.execution.mode === 'autopilot') || undefined,
  ],
  [() => 'with another start', ({ startAfter }) => startAfter ?? '', () => undefined],
];
/** Those of every Thread. The others are compared once the person changed something between two tries. */
const ALWAYS = CHOICES.slice(0, 3);
const placeOf = ({ place }: Asked) => place && [place.mode, place.base, place.branch, !!place.remote];

/**
 * How the Thread is not, or may not be, what is `asked`: another try made it. Empty when it is. `made`: how the Thread was
 * asked, where that is known; what another window changed on it since is no difference.
 */
function otherThan(
  s: SessionSummary,
  projectId: string,
  asked: Asked,
  folder: string | undefined,
  tried: readonly Asked[],
  made: Asked | undefined,
): string {
  const line = (verb: string, words: string[]) =>
    words.length ? `UAM ${verb} it ${[...new Set(words)].join(' and ')}, not as you chose` : '';
  const say = (choices: typeof CHOICES, elsewhere: boolean) => [
    ...choices.map(([words]) => words(s, asked)),
    ...(elsewhere ? ['in another place'] : []),
  ];
  const samePlace = (one: Asked) => sameData(placeOf(one), placeOf(asked));
  const unlike = (one: Asked) => CHOICES.filter(([, of]) => !sameData(of(one), of(asked)));
  if (made) return line('started', say(unlike(made), !samePlace(made)));
  /** What the answer says otherwise than `one` asked. */
  const denied = (one: Asked, choices: typeof CHOICES) => {
    const as = fellBack(s, one, tried) ? { ...one, settings: { ...one.settings, mode: s.mode } } : one;
    return say(
      choices.filter(([, of, has]) => of(as) !== undefined && has(s) !== undefined && !sameData(of(as), has(s))),
      !inPlace(s, one.place, folder, tried),
    );
  };
  const changed = tried.some((one) => unlike(one).length > 0 || !samePlace(one));
  const auto = !!asked.settings.autopilot;
  const wrong = [
    ...(s.project_id === projectId ? [] : ['in another project']),
    ...denied(asked, changed ? CHOICES : ALWAYS),
    // A try that the service could not turn it on for.
    ...(auto && tried.length && s.execution?.known && s.execution.mode !== 'autopilot' ? ['without Autopilot'] : []),
  ];
  if (wrong.length) return line('started', wrong);
  // The answer is as it was asked, as far as it says. In the rest, the Thread is as the try that made it.
  const makers = tried.filter((one) => !denied(one, CHOICES).length);
  const open = makers.flatMap((one) =>
    say(
      unlike(one).filter(([, of, has]) => of(asked) === undefined || has(s) === undefined),
      !samePlace(one),
    ),
  );
  return line('may have started', open);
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
  const key = issue ? `${projectId} ${issue.url}` : (first.from ?? projectId);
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
  const made = entry.made?.id === s.id ? entry.made : undefined;
  const other = otherThan(s, projectId, asked, folder, tried, made?.as);
  if (other && !issue)
    throw new Error(
      `The thread was created, ${made?.sent.size ? 'and can have your message' : 'but your message was not sent'}: ${other}. Send again to start a new one.`,
    );
  const stored = new Map(made?.stored);
  // Every file goes up, so one that fails costs none of the others; the stored ones wait in the draft.
  const ups = await Promise.allSettled(
    first.uploads.map(async ({ file }) => {
      if (stored.has(file)) return;
      const { id, name, size, mime } = await api.upload(s.id, file, () => {}).done;
      // The kind the service sniffed, not the name's: a draft kept after a failed Send shows it.
      stored.set(file, { id, name, size: size ?? file.size, kind: kindOf(mime) });
    }),
  );
  const lost: string[] = [];
  // An issue has one Thread at a time, so its message waits in this one.
  let failed = other;
  ups.forEach((r, i) => {
    if (r.status === 'fulfilled') return;
    const { name } = first.uploads[i].file;
    lost.push(name);
    failed ||= `${name} did not upload: ${describeError(r.reason)}`;
  });
  const said: Said = {
    text,
    command,
    files: first.files,
    uploads: first.uploads.filter(({ file }) => stored.has(file)),
  };
  const attachments = said.uploads.map(({ file }) => stored.get(file)!);
  // One that can have arrived goes again under its ID, which the service does once.
  const sent = new Map(made?.sent);
  let sentAs = [...sent].find(([, one]) => sameSaid(one, said))?.[0];
  if (!failed) {
    const id = sentAs ?? newRequestId();
    try {
      const extras = {
        ...(first.files.length ? { files: first.files } : {}),
        ...(attachments.length ? { attachments: attachments.map((a) => a.id) } : {}),
        ...(first.specKit && { spec_kit: first.specKit }),
      };
      const sub = command
        ? await api.command(s.id, command.name, command.args, id, extras)
        : await api.prompt(s.id, text, id, 'send', extras);
      if (sub.status !== 'accepted' && sub.status !== 'queued') failed = sub.error || `the message was ${sub.status}`;
      // The outcome is known, and the service would repeat it for this ID.
      sentAs = sub.status === 'uncertain' ? id : undefined;
    } catch (e) {
      failed = describeError(e);
      // A refusal says nothing of an earlier try. It can be for the files, which go up again then.
      if (refused(e)) stored.clear();
      else sentAs = id;
    }
    if (sentAs) sent.set(sentAs, said);
    else sent.delete(id);
  }
  const kept =
    !failed ||
    writeDraft(draftKey(s.id), {
      text,
      files: first.files,
      attachments,
      specKit: first.specKit,
      sentAs,
      sentWith: sentWith(
        first.files,
        attachments.map((a) => a.id),
        command ? command.name : ownSettings(s),
      ),
    });
  if (!kept) {
    if (issue) throw new NotKept(failed);
    // The next Send finds this Thread again, and gives it the message.
    creating.set(key, { id: entry.id, busy: false, made: { id: s.id, as: asked, sent, stored } });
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
