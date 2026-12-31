import { FileCard } from '@nodaic/chat';
import { ButtonLink, Dialog, ProseImage, Tag } from '@nodaic/ui';
import { useApi } from '../ApiContext';
import {
  AtSign,
  ExternalLink,
  FileText,
  FileType,
  Image as ImageIcon,
  TextCursorInput,
  type LucideIcon,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { type Attachment } from '../api';
import { formatSize, kindOf, type Kind } from '../lib/attachments';
import { cn } from '../lib/cn';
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

/** The viewer's second line: the kind, then the size when it is known. */
function describeImage(a: StoredImage): string {
  const size = a.size ? ` · ${formatSize(a.size)}` : '';
  return `${KIND_LABEL[kindOf(a.mime)]}${size}`;
}

/**
 * Thumbnails from the serve route; clicking one opens the lightbox with **Open original**. For the images that a tool returned.
 */
export function ImageThumbs({
  sessionId,
  images,
  className,
}: Readonly<{ sessionId: string; images: StoredImage[]; className?: string }>) {
  const api = useApi();
  const preview = usePreview();
  const [shown, setShown] = useState<StoredImage | null>(null);
  const [open, setOpen] = useState(false);
  if (!images.length) return null;
  const nameOf = (a: StoredImage) => a.name || 'Image';
  const alone = images.length === 1;
  return (
    <>
      <div className={cn('flex flex-wrap gap-1.5', className)}>
        {images.map((a) => (
          <ProseImage
            key={a.id}
            size={alone ? 'medium' : 'small'}
            // The box without a known size: 256 x 160.
            className={cn(alone && 'max-w-64')}
            src={api.attachmentUrl(sessionId, a.id)}
            alt={nameOf(a)}
            aria-label={`Open ${nameOf(a)}`}
            onClick={(event) => {
              event.preventDefault();
              if (preview) {
                preview(
                  {
                    url: api.attachmentUrl(sessionId, a.id),
                    name: nameOf(a),
                    description: describeImage(a),
                    image: true,
                  },
                  event.currentTarget,
                );
                return;
              }
              setShown(a);
              setOpen(true);
            }}
          />
        ))}
      </div>
      {!preview && shown && (
        <Lightbox
          open={open}
          onOpenChange={setOpen}
          onClosed={() => setShown(null)}
          title={nameOf(shown)}
          description={describeImage(shown)}
          src={api.attachmentUrl(sessionId, shown.id)}
          alt={nameOf(shown)}
          footer={
            <ButtonLink
              href={api.attachmentUrl(sessionId, shown.id)}
              target="_blank"
              rel="noopener noreferrer"
              variant="secondary"
            >
              <ExternalLink />
              Open original
            </ButtonLink>
          }
        />
      )}
    </>
  );
}

/** Opens a file of a message in the preview, or in a new tab. */
export function useOpenAttachment(sessionId: string) {
  const api = useApi();
  const preview = usePreview();
  return (a: Attachment, opener?: HTMLElement) => {
    if (!a.id) return;
    const url = api.attachmentUrl(sessionId, a.id);
    const image = kindOf(a.mime) === 'image';
    if (!preview) window.open(url, '_blank', 'noopener');
    else if (image)
      preview({ url, name: a.name || 'Image', description: describeImage({ ...a, id: a.id }), image }, opener);
    else preview({ url, name: a.name }, opener);
  };
}

/**
 * The image viewer: a dialog as large as the image, at most as large as the window, with `footer` as the buttons under it.
 * A picture shows at most at its own size, so it never blurs; a drawing with its `size` (a diagram's SVG) scales up to fill the window.
 */
export function Lightbox({
  open,
  onOpenChange,
  onClosed,
  title,
  description,
  src,
  alt,
  footer,
  size,
  missing,
}: Readonly<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onClosed?: () => void;
  title: ReactNode;
  description?: ReactNode;
  src: string | undefined;
  /** What stands in its place while there is no `src`. */
  missing?: ReactNode;
  alt: string;
  footer?: ReactNode;
  size?: { width: number; height: number };
}>) {
  return (
    <Dialog
      size={size ? 'full' : 'content'}
      shade="strong"
      open={open}
      onOpenChange={onOpenChange}
      onClosed={onClosed}
      title={title}
      description={description}
      actions={footer}
    >
      {!src ? (
        missing
      ) : size ? (
        <div className="flex h-full min-h-0 items-center justify-center">
          <img src={src} alt={alt} className="size-full object-contain" />
        </div>
      ) : (
        <img src={src} alt={alt} />
      )}
    </Dialog>
  );
}
