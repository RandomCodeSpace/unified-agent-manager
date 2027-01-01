import { Text } from '@nodaic/ui';
import { Activity, Suspense, memo, type ReactNode } from 'react';
import type { Project, SessionDetail } from '../../api';
import { readOnly } from '../../api';
import { lazyAgain } from '../../lib/lazyAgain';
import { sameFacts, sameProps } from '../../lib/sameProps';
import { PlaceContext, type PanelTab } from '../../lib/threadPanel';
import { sameOutsideTranscript } from '../../state/same';
import { Skeleton } from '../common';
import { PanelBar } from '../ui/side-panel';
import { Contained } from '../VisualBoundary';
import type { ThreadPanelControl } from './useThreadPanel';

// The code of the panel loads apart from the Thread, with its first opening.
const load = () => import('../panel/panelTabs');
const ChangesSheet = lazyAgain(() => load().then((m) => ({ default: m.ChangesSheet })));
const FilePreview = lazyAgain(() => load().then((m) => ({ default: m.FilePreview })));
const FilesTab = lazyAgain(() => load().then((m) => ({ default: m.FilesTab })));
const TerminalTab = lazyAgain(() => load().then((m) => ({ default: m.TerminalTab })));

/** One tab, or the sections of Work. Behind another one it keeps what it last drew, at its place, and does nothing: the conversation's steps do not reach it. */
export const Tab = memo(
  function Tab({ shown, children }: Readonly<{ shown: boolean; children: ReactNode }>) {
    return <Activity mode={shown ? 'visible' : 'hidden'}>{children}</Activity>;
  },
  (was, is) => !was.shown && !is.shown,
);

/** In the place of a tab while its code loads. */
const Loading = () => (
  <>
    <PanelBar>
      <span className="flex-1" />
    </PanelBar>
    <Skeleton label="Loading the panel…" rows={6} className="gap-2 p-3" />
  </>
);

interface ThreadPanelProps {
  session: SessionDetail;
  project?: Project;
  active: boolean;
  inline: boolean;
  /** The checks of the last turn, for the foot of Changes or in place of the files. */
  evidence?: (inFoot: boolean) => ReactNode;
  control: ThreadPanelControl;
  /** Puts a command and its output in the message. */
  onAdd: (text: string) => void;
}

/** Changes, Files and Terminal at the right of a Thread. A streamed step of the conversation does not draw them again. */
export const ThreadPanel = memo(Tabs, (a: Readonly<ThreadPanelProps>, b: Readonly<ThreadPanelProps>) =>
  sameProps(a, b, { session: sameOutsideTranscript, control: sameFacts }),
);

function Tabs({ session, project, active, inline, evidence, control: c, onAdd }: Readonly<ThreadPanelProps>) {
  const { front, drawn, changes, files, folder, outputs, focus } = c.panel;
  // A closed panel shows until it is out of view.
  const last = front ?? drawn.at(-1);
  const draw = (tab: Exclude<PanelTab, 'work'>) => {
    switch (tab) {
      case 'changes':
        return (
          <PlaceContext value={changes}>
            <ChangesSheet
              inline={inline}
              turn={c.changesTurn}
              evidence={evidence}
              session={session}
              changes={c.changes}
              changesError={c.changesError}
              expanded={c.expanded}
              onRefresh={c.refreshChanges}
              onOpenFile={c.openChangedFile}
              memory={changes}
            />
          </PlaceContext>
        );
      case 'files':
        return (
          <FilesTab
            session={session}
            project={project}
            panel={{ files, folder }}
            shown={front === 'files'}
            active={active}
            inline={inline}
            changes={c.changes}
            onShow={c.showFile}
            onOpen={c.openFile}
            onClose={c.closeFile}
            onChanges={c.openChanges}
            onComment={(path, line) => c.openTurnChanges({ files: [path], latest: false, line })}
            onReverted={c.refreshChanges}
          />
        );
      case 'terminal':
        return (
          <TerminalTab
            session={session}
            project={project}
            outputs={outputs}
            asked={focus === 'panel'}
            onShow={c.showOutput}
            onOpen={c.openOutput}
            onAdd={readOnly(session) ? undefined : onAdd}
          />
        );
    }
  };
  // In the order of the row of tabs, so that none of them moves in the page.
  const tabs = (['changes', 'files', 'terminal'] as const).filter((tab) =>
    inline ? drawn.includes(tab) : tab === last,
  );
  if (!tabs.length) return null;
  return (
    <div data-panels="" className="contents">
      {tabs.map((tab) => (
        <Tab key={tab} shown={tab === last}>
          <Contained what="This tab" of={tab === last} close={{ label: 'Close the panel', onClose: c.close }}>
            <Suspense fallback={<Loading />}>{draw(tab)}</Suspense>
          </Contained>
        </Tab>
      ))}
    </div>
  );
}

/** The tab Work of a Thread that has nothing for it. */
export const NoWork = () => (
  <div className="px-3 py-2">
    <Text tone="neutral">Nothing yet. The todos, agents and commands of this thread show here.</Text>
  </div>
);

/** An image over the page: it is no part of the panel, which stays under it. */
export function OpenImage({
  session,
  control: { image, closeImage, dropImage, imageFocus },
}: Readonly<{ session: SessionDetail; control: ThreadPanelControl }>) {
  if (!image) return null;
  return (
    <Suspense fallback={null}>
      <FilePreview
        target={image.target}
        open={image.open}
        inline
        session={session}
        onClose={closeImage}
        finalFocus={imageFocus}
        onClosed={dropImage}
      />
    </Suspense>
  );
}
