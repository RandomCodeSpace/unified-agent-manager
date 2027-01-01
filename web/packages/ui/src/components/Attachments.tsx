import { FileCard } from '@nodaic/chat';
import { ImageStrip, ProseImage, Tag } from '@nodaic/ui';
import { useApi } from '../ApiContext';
import {
  AtSign,
  FileText,
  FileType,
  Image as ImageIcon,
  TextCursorInput,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react';
import { type Attachment } from '../api';
import { formatSize, kindOf, type Kind } from '../lib/attachments';
import { cn } from '../lib/cn';
import { downloadUrl, previewClick } from '../lib/preview';
import { usePreview } from '../lib/previewContext';
import { FileIcon } from './FileIcon';

/** One upload in the composer, from the moment it is chosen until it is sent or removed. */
export interface Pending {
  key: string;
  name: string;
  size: number;
  kind: Kind;
  /** `data:` URL for images (the CSP forbids `blob:`). */
  preview?: string;
  /** 0…1 while uploading. */
  progress: number;
  status: 'uploading' | 'done' | 'error';
  /** The upload ID once stored. */
  id?: string;
  error?: string;
  abort?: () => void;
  /** The pasted text a paste chip holds, for Keep as text. */
  text?: string;
  /** What is done to the image before it uploads: "Making it smaller…". */
  working?: string;
  /** What was done to it: "made smaller: 4032 × 3024 to 2000 × 1500". */
  note?: string;
}

const KIND_LABEL: Record<Kind, string> = { image: 'Image', pdf: 'PDF', text: 'Text', file: 'File' };
const KIND_ICON: Record<Exclude<Kind, 'file'>, LucideIcon> = { image: ImageIcon, pdf: FileType, text: FileText };

/** The kind's glyph; any other file shows its type mark by name, as the Files panel does. */
function KindIcon({ kind, name, className }: Readonly<{ kind: Kind; name: string; className?: string }>) {
  if (kind === 'file') return <FileIcon path={name} className={className} />;
  const Icon = KIND_ICON[kind];
  return <Icon aria-hidden="true" className={className} />;
}

/** The detail after the file name: the upload's progress, or the stored file's size and type. */
function uploadState(item: Pending): string {
  if (item.working) return item.working;
  return item.status === 'uploading' ? 'Uploading…' : `${formatSize(item.size)} · ${KIND_LABEL[item.kind]}`;
}

/** An upload in the composer: its picture or its kind, its name, then its state (progress, size and type, or the refusal). */
export function UploadChip({
  item,
  onRemove,
  onKeepText,
}: Readonly<{ item: Pending; onRemove: () => void; onKeepText?: () => void }>) {
  const failed = item.status === 'error';
  return (
    <FileCard
      variant="compact"
      name={item.name}
      size={uploadState(item)}
      preview={item.preview && <img src={item.preview} alt="" />}
      progress={item.status === 'uploading' && !item.working ? item.progress : undefined}
      error={failed ? item.error : undefined}
      role={failed ? 'alert' : undefined}
      title={
        item.text === undefined
          ? [item.name, item.note].filter(Boolean).join(', ')
          : item.text.split('\n', 6).join('\n').slice(0, 400)
      }
      aria-description={item.note}
      action={
        onKeepText && {
          label: `Keep ${item.name} as text: the whole paste goes in the message`,
          icon: <TextCursorInput />,
          onClick: onKeepText,
        }
      }
      onRemove={onRemove}
    />
  );
}

/** A referenced project path in the composer. */
export function FileRefChip({ path, onRemove }: Readonly<{ path: string; onRemove: () => void }>) {
  return <FileCard variant="line" kind="@" name={path} title={path} onRemove={onRemove} />;
}

/** Small chips for a queued prompt's files and uploads. */
export function QueuedExtras({
  files = [],
  attachments = [],
}: Readonly<{ files?: string[]; attachments?: Attachment[] }>) {
  if (!files.length && !attachments.length) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {files.map((f) => (
        <Tag key={`f-${f}`} title={f}>
          <AtSign aria-hidden="true" />
          <span className="truncate">{f}</span>
        </Tag>
      ))}
      {attachments.map((a, i) => (
        <Tag key={`a-${a.id ?? i}`} title={a.name}>
          <KindIcon kind={kindOf(a.mime)} name={a.name} className="size-3" />
          <span className="max-w-40 truncate">{a.name}</span>
        </Tag>
      ))}
    </span>
  );
}

/** A stored image the serve route has: an upload with an ID, or an image a tool returned. */
export interface StoredImage {
  id: string;
  mime: string;
  name?: string;
  size?: number;
}

/** Each message has one viewer. Its pictures keep their order. */
export function ImageThumbs({
  sessionId,
  images,
  className,
}: Readonly<{ sessionId: string; images: StoredImage[]; className?: string }>) {
  const api = useApi();
  const pictures = images.map(({ id, name, size }) => {
    const src = api.attachmentUrl(sessionId, id);
    const alt = name || 'Image';
    return {
      src,
      alt,
      fileName: alt,
      original: src,
      download: downloadUrl(src),
      facts: size ? formatSize(size) : undefined,
    };
  });
  const first = pictures[0];
  if (!first) return null;
  if (pictures.length > 1) return <ImageStrip label="Images" images={pictures} className={className} />;
  return <ProseImage {...first} aria-label={`Open ${first.alt}`} className={cn('max-w-64', className)} />;
}

/**
 * A user item's uploads in the transcript: images as thumbnails from the serve route
 * (click opens the lightbox), other files as chips that open the stored copy. Without a
 * stored copy the chip has no link. A document the model did not receive as a document
 * gets a warning line saying how it was read instead.
 */
export function ItemAttachments({
  sessionId,
  attachments,
}: Readonly<{ sessionId: string; attachments: Attachment[] }>) {
  const images = attachments.filter((a): a is Attachment & { id: string } => kindOf(a.mime) === 'image' && !!a.id);
  const rest = attachments.filter((a) => !images.includes(a as Attachment & { id: string }));
  return (
    <>
      <ImageThumbs sessionId={sessionId} images={images} />
      {rest.length > 0 && (
        <div className="flex flex-wrap items-end gap-1.5 pointer-coarse:gap-y-3">
          {rest.map((a, i) => (
            <FileChip key={a.id ?? `${a.name}-${i}`} sessionId={sessionId} attachment={a} />
          ))}
        </div>
      )}
      {rest
        .filter((a) => a.not_native)
        .map((a, i) => (
          <p key={`nn-${a.id ?? i}`} className="flex items-start gap-1.5 text-caption text-warning">
            <TriangleAlert aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
            <span>
              This model can’t take {a.name} as a PDF. The agent got the file to read with the tools on this machine
              instead, which can miss scanned pages, images and layout, or fail without a PDF text tool.
            </span>
          </p>
        ))}
    </>
  );
}

/** A file of a message: it opens in the preview, or in a new tab. */
function FileChip({ sessionId, attachment: a }: Readonly<{ sessionId: string; attachment: Attachment }>) {
  const api = useApi();
  const preview = usePreview();
  const url = a.id && api.attachmentUrl(sessionId, a.id);
  return (
    <FileCard
      variant="line"
      // Low on a phone too: the room for a finger reaches into the gap between two cards.
      className="pointer-coarse:min-h-8"
      name={a.name}
      preview={<KindIcon kind={kindOf(a.mime)} name={a.name} className="size-4" />}
      size={a.size ? formatSize(a.size) : KIND_LABEL[kindOf(a.mime)]}
      title={url ? `Open ${a.name}` : 'No stored copy of this file'}
      href={url || undefined}
      target="_blank"
      onClickCapture={(event) => {
        const link = (event.target as Element).closest('a');
        if (!link || !url || !preview || !previewClick(event)) return;
        event.preventDefault();
        preview({ url, name: a.name }, link);
      }}
    />
  );
}
