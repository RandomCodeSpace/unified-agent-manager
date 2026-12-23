import { AppWindow, ChevronDown, Download, Ellipsis, ExternalLink, RotateCw, Trash2 } from 'lucide-react';
import { useContext, useEffect, useRef, useState, type RefObject } from 'react';
import { useApi } from '../ApiContext';
import { describeError } from '../api';
import { downloadUrl } from '../lib/preview';
import { ArtifactsRevisionContext, usePreview, type PreviewTarget } from '../lib/previewContext';
import { useArtifacts, versionFacts, versionTarget } from '../lib/useArtifacts';
import { Note } from './common';
import { Button, buttonVariants } from './ui/button';
import { AlertDialog, useConfirm } from './ui/dialog';
import { Menu } from './ui/menu';
import { PanelClose, PanelHeader, usePanelWidth } from './ui/side-panel';
import { Tip } from './ui/tooltip';

/**
 * The head of a published page's panel, and all of its controls: the version, with the others in its menu, and what is
 * used rarely in the menu before Close.
 */
export function PublishedHead({
  sessionId,
  target,
  published,
  open,
  onReload,
  source,
  onSource,
  phone,
  onPhone,
  closeButton,
  onClose,
}: Readonly<{
  sessionId: string;
  target: PreviewTarget & { url: string };
  published: NonNullable<PreviewTarget['published']>;
  /** False while the panel leaves. */
  open: boolean;
  onReload?: () => void;
  /** Whether the page shows as its source; without `onSource` it has none. */
  source: boolean;
  onSource?: (on: boolean) => void;
  phone: boolean;
  onPhone?: (on: boolean) => void;
  closeButton: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}>) {
  const api = useApi();
  const preview = usePreview();
  const width = usePanelWidth();
  const { list } = useArtifacts(sessionId, useContext(ArtifactsRevisionContext));
  const artifact = list?.find((a) => a.id === published.artifact);
  const versions = [...(artifact?.versions ?? [])].reverse();
  // What is said below belongs to one version. A React key would do the same, and take the focus from the version menu.
  const version = `${published.artifact}/${published.version}`;
  const [failure, setFailure] = useState({ version: '', text: '' });
  const [deleting, setDeleting] = useState('');
  const onScreen = useRef('');
  useEffect(() => {
    onScreen.current = open ? version : '';
    return () => {
      onScreen.current = '';
    };
  }, [open, version]);
  // Deleted elsewhere: the page on the screen is the last of it.
  const gone = !!list && deleting !== version && !versions.some((v) => v.version === published.version);
  // Deleting removes the snapshot for good, so it is confirmed first (DESIGN.md Confirmations).
  const confirm = useConfirm<number>();
  const show = (version?: number) => {
    const next = versions.find((v) => v.version === version);
    if (artifact && next) preview?.(versionTarget(api, sessionId, artifact, next));
  };
  const remove = async () => {
    confirm.close();
    setFailure({ version, text: '' });
    setDeleting(version);
    try {
      await api.deleteArtifact(sessionId, published.artifact, published.version);
      // The reader is somewhere else by now.
      if (onScreen.current !== version) return;
      const rest = versions.find((v) => v.version !== published.version);
      if (rest) show(rest.version);
      else onClose();
    } catch (error) {
      setDeleting('');
      if (onScreen.current === version) setFailure({ version, text: `Could not delete: ${describeError(error)}` });
    }
  };
  return (
    <>
      <PanelHeader
        ownWidth
        title={
          <>
            <AppWindow aria-hidden="true" className="size-4 shrink-0 text-muted" />
            <h2 className="min-w-0 truncate text-title text-ink" title={target.description}>
              {target.name}
            </h2>
          </>
        }
        end={<PanelClose ref={closeButton} label="Close preview" onClick={onClose} />}
      >
        {versions.some((v) => v.version !== published.version) ? (
          <Menu.Root>
            <Menu.Trigger
              render={
                <Button
                  size="sm"
                  className="px-1.5 font-normal text-muted"
                  aria-label={`Version ${published.version}, choose another`}
                />
              }
            >
              <span className="text-caption tabular-nums">version {published.version}</span>
              <ChevronDown aria-hidden="true" />
            </Menu.Trigger>
            <Menu.Content align="start">
              <Menu.RadioGroup value={published.version} onValueChange={(v) => show(v as number)}>
                {versions.map((v) => (
                  <Menu.RadioItem key={v.version} value={v.version} closeOnClick description={versionFacts(v)}>
                    Version {v.version}
                  </Menu.RadioItem>
                ))}
              </Menu.RadioGroup>
            </Menu.Content>
          </Menu.Root>
        ) : (
          <span className="shrink-0 text-caption text-muted tabular-nums">version {published.version}</span>
        )}
        <span className="flex-1" />
        <Tip label="Open in new tab">
          <a
            href={target.url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Open in new tab"
            className={buttonVariants({ size: 'icon-md', className: 'text-muted' })}
          >
            <ExternalLink />
          </a>
        </Tip>
        <Menu.Root>
          <Menu.Trigger render={<Button size="icon-md" className="text-muted" aria-label="Page actions" />}>
            <Ellipsis />
          </Menu.Trigger>
          <Menu.Content>
            {onReload && (
              <Menu.Item onClick={onReload}>
                <RotateCw />
                Reload
              </Menu.Item>
            )}
            <Menu.Item render={<a href={downloadUrl(target.url)} download={target.name} aria-label="Download" />}>
              <Download />
              Download
            </Menu.Item>
            {(onSource || onPhone || width) && <Menu.Separator />}
            {onSource && (
              <Menu.SwitchItem checked={source} onCheckedChange={onSource}>
                Source
              </Menu.SwitchItem>
            )}
            {onPhone && (
              <Menu.SwitchItem checked={phone} onCheckedChange={onPhone}>
                Phone width
              </Menu.SwitchItem>
            )}
            {width && (
              <Menu.SwitchItem checked={width.wide} onCheckedChange={width.toggleWide}>
                Wide panel
              </Menu.SwitchItem>
            )}
            {!gone && (
              <>
                <Menu.Separator />
                <Menu.Actions
                  items={[
                    {
                      key: 'delete',
                      label: 'Delete this version',
                      icon: <Trash2 />,
                      onSelect: () => confirm.ask(published.version),
                    },
                  ]}
                />
              </>
            )}
          </Menu.Content>
        </Menu.Root>
      </PanelHeader>
      {gone && (
        <Note tone="warn" role="status" className="px-3 pb-2">
          This version is no longer kept.
        </Note>
      )}
      {failure.version === version && failure.text && (
        <Note tone="error" role="alert" className="px-3 pb-2">
          {failure.text}
        </Note>
      )}
      <AlertDialog
        {...confirm.props}
        title={`Delete version ${confirm.target ?? published.version}?`}
        description={
          versions.length > 1
            ? 'Its snapshot is removed. The other versions stay.'
            : 'It is the only version, so the page is removed. The files in the thread folder stay.'
        }
        confirmLabel="Delete"
        onConfirm={() => void remove()}
      />
    </>
  );
}
