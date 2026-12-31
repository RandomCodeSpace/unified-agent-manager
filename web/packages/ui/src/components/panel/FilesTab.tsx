import { Activity } from 'react';
import type { Changes, Project, SessionDetail } from '../../api';
import { nameTails, tailOf } from '../../lib/filePaths';
import type { OpenPreview } from '../../lib/previewContext';
import { PlaceContext, type FileTarget, type OpenFile, type ThreadPanel } from '../../lib/threadPanel';
import { FilePreview } from '../FilePreview';
import { FileIndex } from './FileIndex';
import type { NameGroup } from './NameMenu';

/** A file's path in the menu; one of another Project is in that Project's folder. */
const pathOf = ({ alone, badge, path, description, name }: FileTarget) =>
  (alone ? `${badge}/` : '') + (path ?? description ?? name);

/** The open files by their names. Two with the same name show the end of the path that tells them apart. */
export function nameGroups(docs: readonly OpenFile[]): readonly NameGroup[] {
  const files = docs.filter(({ target }) => !target.published);
  const tails = nameTails(files.map(({ target }) => pathOf(target)));
  return [
    {
      label: 'Open files',
      options: files.map(({ key, target }) => ({
        value: key,
        label: tailOf(tails, pathOf(target)) ?? target.name,
        detail: pathOf(target),
      })),
    },
    {
      label: 'Published pages',
      options: docs.flatMap(({ key, target: { name, published } }) =>
        published ? [{ value: key, label: name, detail: `Version ${published.version}` }] : [],
      ),
    },
  ];
}

/** Files: the files of the Thread's folder and its published pages in a list, and what is open of them by its name. */
export function FilesTab({
  session,
  project,
  panel: { files, folder },
  shown,
  active,
  inline,
  changes,
  onShow,
  onOpen,
  onClose,
  onChanges,
  onComment,
  onReverted,
}: Readonly<{
  session: SessionDetail;
  project?: Project;
  panel: Pick<ThreadPanel, 'files' | 'folder'>;
  /** Whether this tab is in front. */
  shown: boolean;
  /** Whether the Thread is the one on screen. */
  active: boolean;
  inline: boolean;
  changes: Changes | null;
  /** Shows one that is open, or (null) the list. */
  onShow: (key: string | null) => void;
  /** Opens a file or a folder. */
  onOpen: OpenPreview;
  /** Takes one away. */
  onClose: (key: string) => void;
  onChanges: () => void;
  onComment: (path: string, line: number) => void;
  onReverted: () => void;
}>) {
  const groups = nameGroups(files.docs);
  const front = files.docs.find(({ key }) => key === files.shown);
  return (
    <>
      <Activity mode={front ? 'hidden' : 'visible'}>
        <PlaceContext value={folder.place}>
          <FileIndex
            key={folder.dir}
            session={session}
            project={project}
            dir={folder.dir}
            open={files.docs}
            onShow={onShow}
            onOpen={onOpen}
          />
        </PlaceContext>
      </Activity>
      {/* Each stays as it is while another one shows: a page behind it rests. */}
      {files.docs.map(({ key, place, target }) => (
        <Activity key={key} mode={key === files.shown ? 'visible' : 'hidden'}>
          <PlaceContext value={place}>
            <FilePreview
              target={target}
              open={shown && key === files.shown}
              active={active}
              session={session}
              inline={inline}
              names={{ value: key, groups, onShow }}
              onBack={target.fromChanges ? onChanges : () => onShow(null)}
              onClose={() => onClose(key)}
              changes={changes}
              onComment={onComment}
              onReverted={onReverted}
            />
          </PlaceContext>
        </Activity>
      ))}
    </>
  );
}
