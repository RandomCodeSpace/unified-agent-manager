// The drafts of new threads, changed from elsewhere than their message box: one that starts with a text, and Discard, with
// Undo in its row.
import { X } from 'lucide-react';
import { createElement } from 'react';
import { draftRow } from './draftRows';
import {
  NO_DRAFT,
  START_PREFIX,
  freePlace,
  newTaskKey,
  projectOfDraft,
  readDraft,
  storeDraft,
  writeDraft,
} from './drafts';
import { away } from './filesAway';
import { leaveRow } from './rowLists';
import { forgetStart } from './startChoices';
import { readJSON, writeJSON } from './storage';

/** A new draft in the Project with this text. Returns its place. */
export function newDraft(projectId: string, text: string): string {
  const place = freePlace(projectId);
  storeDraft(newTaskKey(place), { ...NO_DRAFT, text });
  return place;
}

/** Takes the draft at `place` away with its files and choices. Undo brings all of it back. */
export function discardDraft(place: string) {
  const key = newTaskKey(place);
  const [draft, files, start] = [readDraft(key), away.get(key), readJSON<unknown>(START_PREFIX + place, null)];
  const undo = () => {
    // A new thread can have taken its place, and the message box of one that is open does not show what comes there.
    const to = freePlace(projectOfDraft(place), true);
    if (start) writeJSON(START_PREFIX + to, start);
    if (files) away.set(newTaskKey(to), files);
    if (draft) storeDraft(newTaskKey(to), draft);
  };
  // Undo takes the place of the row before the row goes.
  leaveRow(draftRow(place), { text: 'Discarded', icon: createElement(X), onUndo: undo });
  writeDraft(key, NO_DRAFT);
  away.delete(key);
  forgetStart(place);
}
