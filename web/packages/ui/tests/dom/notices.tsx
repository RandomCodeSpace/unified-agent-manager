import { render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { vi } from 'vitest';
import { PageNotices, PageNoticesProvider } from '../../src/components/app/PageNotices';
import { PaneContext } from '../../src/lib/shownPane';
import type { State } from '../../src/state';
import { pageOf } from './page';

type Given = ComponentProps<typeof PageNoticesProvider>;

/** The lines above the message field, for a page in this state. */
export function showNotices(state: Partial<State> = {}, given: Partial<Given> = {}) {
  const opened = vi.fn();
  const page = pageOf({ loaded: true, connection: 'connected', ...state });
  const lines = (more: Partial<Given>) => (
    <PaneContext value={{ connection: 'connected' } as ComponentProps<typeof PaneContext>['value']}>
      <PageNoticesProvider
        providers={{ unavailable: [], slowToStart: [], mismatched: null }}
        noticeLine={{ notice: null, setNotice: vi.fn(), said: null, setSaid: vi.fn(), onGone: vi.fn() } as never}
        updated={false}
        offer={null}
        undo={{ last: null, undo: vi.fn(), end: vi.fn() }}
        onAccount={undefined}
        onSettingsPage={opened}
        {...given}
        {...more}
      >
        <PageNotices />
      </PageNoticesProvider>
    </PaneContext>
  );
  const view = render(lines({}), { wrapper: page.wrapper });
  return { ...view, opened, set: page.set, give: (more: Partial<Given>) => view.rerender(lines(more)) };
}

/** The line that has these words. */
export const lineWith = (words: string | RegExp) => screen.getByText(words).closest<HTMLElement>('.nd-note')!;
