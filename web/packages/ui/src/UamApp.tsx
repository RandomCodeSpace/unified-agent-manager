import { Suspense, useLayoutEffect } from 'react';
import { BackProvider } from '@nodaic/ui';
import { LucideProvider } from 'lucide-react';
import App from './App';
import { useMedia } from './components/common/primitives';
import { PlainPage } from './components/PlainPage';
import { Button } from './components/ui/button';
import { VisualBoundary } from './components/VisualBoundary';
import { lazyAgain } from './lib/lazyAgain';
import { applyMotion, loadMotion } from './lib/motion';
import { guardPresses } from './lib/pressGuard';
import { startTheme } from './lib/theme';
import type { Fault } from './lib/undrawn';
import { trackViewport } from './lib/viewport';

const CopyReport = lazyAgain(() => import('./components/Undrawn').then((m) => ({ default: m.CopyReport })));

/** The full-page UAM application, with the same setup in every host. */
export function UamApp() {
  useLayoutEffect(() => {
    // Apply the saved motion and theme preferences before the first paint.
    applyMotion(loadMotion());
    const stopTheme = startTheme();
    const stopViewport = trackViewport();
    const stopGuard = guardPresses();
    return () => {
      stopGuard();
      stopTheme();
      stopViewport();
    };
  }, []);

  const touch = useMedia('(width < 481px), (pointer: coarse)');
  return (
    // Every lucide icon draws at a 1.5 stroke; an explicit strokeWidth still wins.
    <LucideProvider strokeWidth={1.5}>
      <VisualBoundary fallback={(fault) => <AppFailed fault={fault} />}>
        {/* On a phone and in a window as narrow, Back closes what is open before it leaves the view. */}
        <BackProvider always={touch}>
          <App />
        </BackProvider>
      </VisualBoundary>
    </LucideProvider>
  );
}

/** What was thrown in words that help, without the address that React puts in place of its message. */
function reason({ error }: Fault): string {
  const message = error instanceof Error ? error.message : String(error);
  return /^Minified React error|^Objects are not valid/.test(message) ? 'A value has the wrong form.' : message;
}

/** The last resort, when the list of threads itself cannot be drawn: every smaller part fails alone (VisualBoundary.tsx). */
export function AppFailed({ fault }: Readonly<{ fault: Fault }>) {
  return (
    <PlainPage
      alert
      title="UAM cannot draw this page"
      text="The agents go on, and nothing is lost. Only this window has the fault."
    >
      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => window.location.reload()}>
          Load again
        </Button>
        <VisualBoundary fallback={null}>
          <Suspense fallback={null}>
            <CopyReport what="This page" fault={fault} />
          </Suspense>
        </VisualBoundary>
      </div>
      <p className="mt-2.5 font-mono text-caption text-muted [overflow-wrap:anywhere]">{reason(fault)}</p>
    </PlainPage>
  );
}
