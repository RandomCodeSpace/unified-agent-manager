// What Home does not show, in one load as soon as the page is idle (lib/useThreadViews): the code of a Thread, the
// dialogs that a press opens, and the offer of notifications. App.tsx takes these from there and never imports them, or
// their code would be back on the first load (tests/first-load.test.ts).
import { readWindows } from './ui/late';

export { TryModelDialog } from './Assist';
export { NotifyOffer } from './NotifyOffer';
export { SettleQuestion } from './home/SettleQuestion';
export { ProjectList } from './ProjectPicker';
export { askedRow } from '../lib/askWords';
export { ThreadPanes } from './ThreadPanes';
export { NewTaskPane } from './task/NewTaskPane';
export { SettleGuard } from './SettleGuard';
export { ShipDialog } from './ShipDialog';
export { RestartConfirm } from './UamService';
export { Toasts } from './Toasts';
export { ConfirmDialog } from '@nodaic/ui';
export * from './ui/windows';

readWindows();
