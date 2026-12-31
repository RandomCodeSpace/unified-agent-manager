import { useLayoutEffect } from 'react';
import { BackProvider, Heading } from '@nodaic/ui';
import { LucideProvider } from 'lucide-react';
import App from './App';
import { useMedia } from './components/common/primitives';
import { Button } from './components/ui/button';
import { VisualBoundary } from './components/VisualBoundary';
import { applyMotion, loadMotion } from './lib/motion';
import { guardPresses } from './lib/pressGuard';
import { startTheme } from './lib/theme';
import { trackViewport } from './lib/viewport';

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
      <VisualBoundary fallback={(error) => <AppFailed error={error} />}>
        {/* On a phone and in a window as narrow, Back closes what is open before it leaves the view. */}
        <BackProvider always={touch}>
          <App />
        </BackProvider>
      </VisualBoundary>
    </LucideProvider>
  );
}

/** A render error anywhere in the app: one calm full-page message with what was thrown (never its stack) and Reload. */
export function AppFailed({ error }: Readonly<{ error: unknown }>) {
  return (
    <div role="alert" className="flex h-dvh flex-col items-center justify-center gap-3 px-6 pb-16 text-center">
      <Heading level={1} size="l">
        UAM could not show this page
      </Heading>
      <p className="max-w-prose text-ui text-muted [overflow-wrap:anywhere]">
        {error instanceof Error ? error.message : String(error)}
      </p>
      <Button variant="primary" onClick={() => window.location.reload()}>
        Reload
      </Button>
    </div>
  );
}
