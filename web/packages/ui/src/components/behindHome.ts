// What Home does not show at once, in one load as soon as the page is idle (lib/useThreadViews): the code of a Thread, the
// dialogs that a press opens, the result of a search, and the offer of notifications. The rest takes these from there and
// never imports them, or their code would be back on the first load (tests/first-load.test.ts).
import { readWindows } from './ui/late';

export { TryModelDialog } from './Assist';
export { NotifyOffer } from './NotifyOffer';
export { ChosenResult } from './home/ChosenResult';
export { NextRoutines } from './home/NextRoutines';
export { SettleQuestion } from './home/SettleQuestion';
export { readConversations, searchResult } from './home/searchResult';
export { askedRow } from '../lib/askWords';
export { ThreadPanes } from './ThreadPanes';
export { NewTaskPane } from './task/NewTaskPane';
export { SettleGuard } from './SettleGuard';
export { ShipDialog } from './ShipDialog';
export { RestartConfirm } from './UamService';
export { ConfirmDialog } from '@nodaic/ui';
export * from './ui/windows';

readWindows();
