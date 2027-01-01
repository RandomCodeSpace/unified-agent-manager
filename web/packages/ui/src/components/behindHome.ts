// What Home does not show at once, in one load as soon as the page is idle (lib/useThreadViews): the code of a Thread, the
// dialogs that a press opens, the result of a search, and the lines that the page seldom has to say. The rest takes these
// from there and never imports them, or their code would be back on the first load (tests/first-load.test.ts).
import { readCovers } from './app/Covers';
import { readWindows } from './ui/late';

export { LoadingVeil } from './app/LoadingVeil';
export { RareLines } from './app/RareLines';
export { ChosenResult } from './home/ChosenResult';
export { ListEdge } from './home/ListEdge';
export { NextRoutines } from './home/NextRoutines';
export { SettleQuestion } from './home/SettleQuestion';
export { readConversations, searchResult } from './home/searchResult';
export { askedRow } from '../lib/askWords';
export { ThreadDialogs } from './app/ThreadDialogs';
export { createThread } from '../lib/createThread';
export { discardDraft, newDraft } from '../lib/changeDrafts';
export { ThreadPanes } from './ThreadPanes';
export { NewTaskPane } from './task/NewTaskPane';
export { UsageWindow } from './UsageWindow';
export { RestartConfirm } from './UamService';
export * from './ui/windows';

readWindows();
readCovers();
// A notice that comes, and a command in the terminal, do not wait for these.
for (const read of [import('../lib/notifyShow.ts'), import('../lib/commandRunner.ts')]) read.catch(() => {});
