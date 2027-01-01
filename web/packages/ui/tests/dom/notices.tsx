import { render, screen } from '@testing-library/react';
import { useState, type ComponentProps } from 'react';
import { vi } from 'vitest';
import { NO_LINES, PageNotices, PageNoticesProvider } from '../../src/components/app/PageNotices';
import { RareLines } from '../../src/components/app/RareLines';
import { PaneContext } from '../../src/lib/shownPane';
import type { State } from '../../src/state';
import { pageOf } from './page';

type Given = ComponentProps<typeof PageNoticesProvider>;

/** The lines as the page has them, with the ones whose code comes after it. */
function Lines({ onSettingsPage, ...given }: Omit<Given, 'rare'> & { onSettingsPage: () => void }) {
  const [rare, setRare] = useState(NO_LINES);
  return (
    <>
      <RareLines onError={vi.fn()} onSettingsPage={onSettingsPage} onLines={setRare} />
      <PageNoticesProvider {...given} rare={rare} />
    </>
  );
}

/** The lines above the message field, for a page in this state. */
export function showNotices(state: Partial<State> = {}, given: Partial<Given> = {}) {
  const opened = vi.fn();
  const page = pageOf({ loaded: true, connection: 'connected', ...state });
  const lines = (more: Partial<Given>) => (
    <PaneContext value={{ connection: 'connected' } as ComponentProps<typeof PaneContext>['value']}>
      <Lines
        providers={{ unavailable: [], slowToStart: [], mismatched: null }}
        noticeLine={{ notice: null, setNotice: vi.fn(), said: null, setSaid: vi.fn(), onGone: vi.fn() } as never}
        updated={false}
        undo={{ last: null, undo: vi.fn(), end: vi.fn() }}
        onAccount={undefined}
        onSettingsPage={opened}
        {...given}
        {...more}
      >
        <PageNotices />
      </Lines>
    </PaneContext>
  );
  const view = render(lines({}), { wrapper: page.wrapper });
  return { ...view, opened, set: page.set, give: (more: Partial<Given>) => view.rerender(lines(more)) };
}

/** The line that has these words. */
export const lineWith = (words: string | RegExp) => screen.getByText(words).closest<HTMLElement>('.nd-note')!;
