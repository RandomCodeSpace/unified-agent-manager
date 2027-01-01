// The work column (DESIGN.md Work column): at the right of the conversation, the one home of what the Thread's
// agents keep beside the words. Its sections, each only when it has something: Todos (the current list, open work
// first, done rows and earlier turns folded), Agents (the subagents), Threads (the ones this Thread started) and Commands
// (the background commands), each with what runs first, Changes
// (the Thread's files with their line counts), Browser (the owner's browser and the Thread's tab in it), Your computer (the commands on the owner's computer) and, without a head, the checks and links (the finished turn's
// checks, the merge request, pipeline, issue, published pages and linked
// threads; the branch is on the composer, and its page on the web in the header's menu). A row opens what it names: a todo's detail, a subagent in the Conversation pane,
// a command's output, a file's change. Flat: sections are parted by space alone, and one hairline parts the
// column from the conversation. Each section renders on its own; only the clocks of running agents tick.

import { useCallback, useState } from 'react';
import { readJSON, writeJSON } from '../lib/storage';
import type { WorkSection } from './StatusLine';
import { showRow } from './workColumn/parts';

const COLUMN_KEY = 'uam.workColumn';

/** Whether the owner keeps the work column open, per browser; open by default. */
export function useWorkColumnOpen(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(() => readJSON<boolean>(COLUMN_KEY, true) !== false);
  const set = useCallback((next: boolean) => {
    setOpen(next);
    writeJSON(COLUMN_KEY, next);
  }, []);
  return [open, set];
}

/** Brings a section of the column into view and moves the focus to its head (or its first row). */
export function showSection(root: ParentNode | null, section: WorkSection) {
  showRow(root?.querySelector<HTMLElement>(`[data-work-section="${section}"]`));
}
