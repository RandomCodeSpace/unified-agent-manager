import { ConfirmDialog, IconLink, Menu, MenuCheckboxItem, MenuItem, MenuRadioGroup, MenuSeparator } from '@nodaic/ui';
import { AppWindow, ChevronDown, Download, Ellipsis, ExternalLink, RotateCw, Trash2 } from 'lucide-react';
import { useContext, useEffect, useRef, useState } from 'react';
import { useApi } from '../ApiContext';
import { describeError } from '../api';
import { downloadUrl } from '../lib/preview';
import { ArtifactsRevisionContext, usePreview, type PreviewTarget } from '../lib/previewContext';
import { useArtifacts, versionFacts, versionTarget } from '../lib/useArtifacts';
import { Note } from './common';
import { Button } from './ui/button';
import { useConfirm } from './ui/confirm';
import { PanelHeader, usePanelWidth } from './ui/side-panel';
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
      >
        {versions.some((v) => v.version !== published.version) ? (
          <Menu
            trigger={
              <Button size="sm" tone="neutral" aria-label={`Version ${published.version}, choose another`}>
                <span className="text-caption tabular-nums">version {published.version}</span>
                <ChevronDown aria-hidden="true" />
              </Button>
            }
          >
            <MenuRadioGroup
              closeOnChoice
              label="Versions"
              value={String(published.version)}
              onValueChange={(v) => show(Number(v))}
              options={versions.map((v) => ({
                value: String(v.version),
                label: `Version ${v.version}`,
                detail: versionFacts(v),
              }))}
            />
          </Menu>
        ) : (
          <span className="shrink-0 text-caption text-muted tabular-nums">version {published.version}</span>
        )}
        <span className="flex-1" />
        <Tip label="Open in new tab">
          <IconLink label="Open in new tab" href={target.url} target="_blank">
            <ExternalLink />
          </IconLink>
        </Tip>
        <Menu
          align="end"
          trigger={
            <Button size="icon-md" tone="neutral" aria-label="Page actions">
              <Ellipsis />
            </Button>
          }
        >
          {onReload && (
            <MenuItem icon={<RotateCw />} onClick={onReload}>
              Reload
            </MenuItem>
          )}
          <MenuItem icon={<Download />} href={downloadUrl(target.url)} download={target.name}>
            Download
          </MenuItem>
          {(onSource || onPhone || width) && <MenuSeparator />}
          {onSource && (
            <MenuCheckboxItem mark="switch" checked={source} onCheckedChange={onSource}>
              Source
            </MenuCheckboxItem>
          )}
          {onPhone && (
            <MenuCheckboxItem mark="switch" checked={phone} onCheckedChange={onPhone}>
              Phone width
            </MenuCheckboxItem>
          )}
          {width && (
            <MenuCheckboxItem mark="switch" checked={width.wide} onCheckedChange={width.toggleWide}>
              Wide panel
            </MenuCheckboxItem>
          )}
          {!gone && (
            <>
              <MenuSeparator />
              <MenuItem icon={<Trash2 />} onClick={() => confirm.ask(published.version)}>
                Delete this version
              </MenuItem>
            </>
          )}
        </Menu>
      </PanelHeader>
      {gone && (
        <Note tone="warn" role="status" className="mx-3 mb-2">
          This version is no longer kept.
        </Note>
      )}
      {failure.version === version && failure.text && (
        <Note tone="error" role="alert" className="mx-3 mb-2">
          {failure.text}
        </Note>
      )}
      <ConfirmDialog
        {...confirm.props}
        title={`Delete version ${confirm.target ?? published.version}?`}
        description={
          versions.length > 1
            ? 'Its snapshot is removed. The other versions stay.'
            : 'It is the only version, so the page is removed. The files in the thread folder stay.'
        }
        confirmLabel="Delete"
        variant="danger"
        onConfirm={() => void remove()}
      />
    </>
  );
}
