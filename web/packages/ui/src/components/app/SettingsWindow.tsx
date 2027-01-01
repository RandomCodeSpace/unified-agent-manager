// The window of Settings. It comes with the other windows (ui/windows.ts), and what is in it with its first opening.
import { Dialog, type OpenDetails } from '@nodaic/ui';
import { Suspense, useState, type ComponentProps } from 'react';
import { lazyAgain } from '../../lib/lazyAgain';
import { editing } from '../../lib/overlays';
import { ViewLoading } from '../Panes';
import { Contained } from '../VisualBoundary';

const SettingsView = lazyAgain(() => import('../Settings').then((m) => ({ default: m.SettingsView })));

/** What is typed in Settings and not saved, by the setting: it stays as long as this window is signed in. Never a secret. */
const typed = () => new Map<string, unknown>();
/** What Settings read last and shows until it read it again: nobody loses it with the page. */
const isTyped = (name: string) => !name.startsWith('last ');

/** A key, a token or a passphrase that is typed and not saved: nothing keeps it, so a press beside the window must not lose it. */
const secretTyped = () =>
  [...document.querySelectorAll<HTMLInputElement>('[data-settings] input[type=password]')].some((field) => field.value);

export type SettingsWindowProps = Readonly<
  { open: boolean } & Omit<ComponentProps<typeof SettingsView>, 'close' | 'kept'>
>;

export function SettingsWindow({ open, ...props }: SettingsWindowProps) {
  const { onClose } = props;
  const [kept] = useState(typed);
  function leave(next: boolean, { reason, cancel }: OpenDetails) {
    if (next) return;
    // What is typed in a form stays on screen, as in every other view.
    if ((reason === 'escape' && editing()) || (reason === 'outside' && secretTyped())) cancel();
    else onClose();
  }
  return (
    <>
      {/* `data-draft`: an update of the page waits while Settings is open, or while something in it is not saved. */}
      {(open || [...kept.keys()].some(isTyped)) && <span hidden data-draft="" />}
      <Dialog
        open={open}
        onOpenChange={leave}
        header={false}
        size="large"
        aria-label="Settings"
        className="settings-window"
        // The address has its pages, so the browser's Back does it.
        closeOnBack={false}
        // What is typed is kept, and is there again at the next opening.
        unsaved={false}
        // The list of the pages takes it (components/Settings.tsx).
        initialFocus={false}
      >
        {(close) => (
          <div data-settings="" className="flex min-h-0 flex-1 flex-col">
            <Contained what="Settings" of="settings" close={{ label: 'Close Settings', onClose }}>
              <Suspense fallback={<ViewLoading leading={null} />}>
                <SettingsView kept={kept} close={close} {...props} />
              </Suspense>
            </Contained>
          </div>
        )}
      </Dialog>
    </>
  );
}
