// The files of a draft that its stored copy cannot hold (lib/drafts.ts): one on its way to the service, one that was
// refused, and those that a new Thread's first Send uploads. The page keeps them while another Thread shows, and an
// upload goes on meanwhile. The storage has only their names, for a composer that opens after a reload.

import type { Pending } from '../components/Attachments';
import { NO_DRAFT, draftForgotten, readDraft, storeDraft } from './drafts';
import { away, type DraftFiles } from './filesAway';

/** The composer on screen for a draft. */
interface Shown {
  /** `ended`: the upload did, so a chip that a question put aside comes back as it is then. */
  change: (chip: string, to: (x: Pending) => Pending, ended: boolean) => void;
  add: (files: DraftFiles) => void;
}
const shown = new Map<string, Shown>();
/** The files that a first Send takes along, by draft key, until its end. */
const going = new Map<string, DraftFiles>();

export const filesAway = (key: string): DraftFiles | undefined => away.get(key);

/** The chips a composer opens with: the stored uploads, then the files that are not stored. */
export function openingChips(
  { attachments, notStored = [] }: Pick<typeof NO_DRAFT, 'attachments' | 'notStored'>,
  files: DraftFiles | undefined,
  stored: (a: (typeof attachments)[number]) => Pending,
): Pending[] {
  return [
    ...attachments.map((a) => files?.chips.find((c) => c.id === a.id) ?? stored(a)),
    // Without them in this page, it was loaded since: a browser file does not outlast that.
    ...(files?.chips.filter((c) => !c.id) ??
      notStored.map((file, i) => ({
        ...file,
        key: `gone:${i}:${file.name}`,
        progress: 1,
        status: 'error' as const,
        error: 'Not kept: attach the file again',
      }))),
  ];
}

/** A composer shows the draft's chips from now on, until the returned call. It drew them from `drawn`: one can have changed since. */
export function showFiles(key: string, composer: Shown, drawn: DraftFiles | undefined): () => void {
  const files = away.get(key);
  away.delete(key);
  shown.set(key, composer);
  if (files !== drawn) for (const c of files?.chips ?? []) composer.change(c.key, () => c, false);
  return () => {
    if (shown.get(key) === composer) shown.delete(key);
  };
}

/** The composer has closed: what the stored draft has not stays here, unless its Thread or Project is gone. */
export function leaveFiles(key: string, { chips, held }: DraftFiles): void {
  if (draftForgotten(key)) return chips.forEach((c) => c.abort?.());
  const sent = going.get(key)?.chips;
  const left = chips.filter((c) => !sent?.some((s) => s.key === c.key));
  if (left.some((c) => !c.id)) away.set(key, { chips: left, held });
}

/** The files go along with a draft whose composer has closed (`moveDraft`). */
export function moveFiles(from: string, to: string): void {
  const files = away.get(from);
  away.delete(from);
  if (files) away.set(to, files);
}

/** Changes a chip where it is now. An upload that ends with no composer on screen goes into the stored draft. */
export function changeChip(key: string, chip: string, to: (x: Pending) => Pending, ended = false): void {
  const composer = shown.get(key);
  if (composer) return composer.change(chip, to, ended);
  const files = away.get(key);
  if (!files) return;
  const chips = files.chips.map((x) => (x.key === chip ? to(x) : x));
  away.set(key, { ...files, chips });
  const done = chips.find((x) => x.key === chip);
  if (!ended || !done?.id) return;
  const draft = readDraft(key) ?? NO_DRAFT;
  const { id, name, size, kind } = done;
  storeDraft(key, {
    ...draft,
    attachments: [...draft.attachments, { id, name, size, kind }],
    notStored: namesOf(chips),
  });
}

/** What the storage says of the chips that it cannot hold. */
export const namesOf = (chips: readonly Pending[]) =>
  chips.flatMap(({ id, name, size, kind }) => (id ? [] : [{ name, size, kind }]));

/** A first Send takes these along: a composer that opens meanwhile starts without them. The returned call ends that; `back`: they did not go, and the composer that sent them has closed. */
export function sendFiles(key: string, files: DraftFiles): (back: boolean) => void {
  going.set(key, files);
  return (back) => {
    if (going.get(key) === files) going.delete(key);
    if (!back || !files.chips.length) return;
    const composer = shown.get(key);
    if (composer) return composer.add(files);
    const typed = away.get(key);
    away.set(key, {
      chips: [...files.chips, ...(typed?.chips ?? [])],
      held: new Map([...files.held, ...(typed?.held ?? [])]),
    });
  };
}
