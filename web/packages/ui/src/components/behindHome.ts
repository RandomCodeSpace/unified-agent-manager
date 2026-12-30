// What Home does not show, in one load as soon as the page is idle (lib/useThreadViews): the code of a Thread, the
// dialogs that a press opens, and the offer of notifications. App.tsx takes these from there and never imports them, or
// their code would be back on the first load (tests/first-load.test.ts).
import { readWindows } from './ui/late';

export { TryModelDialog } from './Assist';
export { DetailsProvider } from './Details';
export { NotifyOffer } from './NotifyOffer';
export { NewTaskPalette } from './ProjectPicker';
export { SearchDialog } from './sidebar/search';
export { Task } from './Task';
export { NewTaskPane } from './task/NewTaskPane';
export { SettleGuard } from './SettleGuard';
export { ShipDialog } from './ShipDialog';
export { CommandRunner } from './CommandRunner';
export { RestartConfirm } from './UamService';
export { Toasts } from './Toasts';
export { ConfirmDialog } from '@nodaic/ui';
export * from './ui/windows';

readWindows();
