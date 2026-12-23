import { useApi } from '../ApiContext';
import {
  AtSign,
  ExternalLink,
  FileText,
  FileType,
  Image as ImageIcon,
  Paperclip,
  TextCursorInput,
  TriangleAlert,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { type Attachment } from '../api';
import { formatSize, kindOf, type Kind } from '../lib/attachments';
import { PHONE_LINES, cn } from '../lib/cn';
import { previewClick } from '../lib/preview';
import { usePreview } from '../lib/previewContext';
import { FileIcon } from './FileIcon';
import { Button, buttonVariants } from './ui/button';
import { Chip } from './ui/chip';
import { ViewerDialog } from './ui/dialog';
import { Tip } from './ui/tooltip';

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

/** A 36px square: the image itself, or the kind's glyph on a well. */
function Thumb({
  kind,
  src,
  name,
  className,
}: Readonly<{ kind: Kind; src?: string; name: string; className?: string }>) {
  return (
    <span
      className={cn('flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-xs bg-sunken', className)}
    >
      {src ? (
        <img src={src} alt="" className="size-full object-cover" />
      ) : (
        <KindIcon kind={kind} name={name} className="size-4 text-muted" />
      )}
      <span className="sr-only">{name}</span>
    </span>
  );
}

/** The chip's second line: the refusal, the upload's progress, or the stored file's size and type. */
function uploadState(item: Pending): string | undefined {
  if (item.status === 'error') return item.error;
  if (item.working) return item.working;
  if (item.status === 'uploading') return `Uploading… ${Math.round(item.progress * 100)}%`;
  return `${formatSize(item.size)} · ${KIND_LABEL[item.kind]}`;
}

/**
 * An upload in the composer: thumbnail or glyph, name, then its state (progress, size and
 * type, or the refusal). A well, not a box: the composer already has the hairline.
 */
export function UploadChip({
  item,
  onRemove,
  onKeepText,
}: Readonly<{ item: Pending; onRemove: () => void; onKeepText?: () => void }>) {
  const bar = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    bar.current?.style.setProperty('--fill', `${Math.round(item.progress * 100)}%`);
  }, [item.progress]);
  const failed = item.status === 'error';
  const state = uploadState(item);
  return (
    <div
      className={cn(
        'relative flex h-11 max-w-72 min-w-0 items-center gap-2 overflow-hidden rounded-sm bg-tint-well pr-0.5 pl-1 animate-rise max-sm:h-auto max-sm:min-h-11 max-sm:py-1',
        failed && 'bg-error-wash',
      )}
      role={failed ? 'alert' : undefined}
    >
      <Thumb kind={item.kind} src={item.preview} name={item.name} className={cn(failed && 'opacity-60')} />
      <span className="flex min-w-0 flex-1 flex-col leading-tight">
        <span
          className={cn('truncate text-ui text-ink', PHONE_LINES)}
          title={
            item.text === undefined
              ? [item.name, item.note].filter(Boolean).join(', ')
              : item.text.split('\n', 6).join('\n').slice(0, 400)
          }
        >
          {item.name}
          {item.note && <span className="sr-only">, {item.note}</span>}
        </span>
        <span
          className={cn('truncate text-caption tabular-nums text-muted', failed && 'text-error')}
          title={failed ? item.error : undefined}
        >
          {state}
        </span>
      </span>
      {onKeepText && (
        <Tip label="Keep as text: the whole paste goes in the message">
          <Button
            size="icon"
            variant="subtle"
            className="text-muted"
            aria-label={`Keep ${item.name} as text`}
            onClick={onKeepText}
          >
            <TextCursorInput />
          </Button>
        </Tip>
      )}
      {/* The chip clips at its right edge, so on a coarse pointer the hit area grows to the left, over the name. */}
      <Button
        size="icon"
        variant="subtle"
        className="text-muted pointer-coarse:after:-left-3.5"
        aria-label={`Remove ${item.name}`}
        onClick={onRemove}
      >
        <X />
      </Button>
      {item.status === 'uploading' && (
        <span
          ref={bar}
          aria-hidden="true"
          className="absolute inset-x-0 bottom-0 h-0.5 origin-left scale-x-(--fill) bg-activity transition-transform duration-120 ease-app"
        />
      )}
    </div>
  );
}

/** A referenced project path in the composer. */
export function FileRefChip({ path, onRemove }: Readonly<{ path: string; onRemove: () => void }>) {
  return (
    <span className="inline-flex h-7 max-w-full min-w-0 items-center gap-1 rounded-sm bg-tint-well pl-1.5 text-caption text-ink animate-rise max-sm:h-auto max-sm:min-h-7 max-sm:py-0.5">
      <AtSign aria-hidden="true" className="size-3 shrink-0 text-faint" />
      <span className={cn('truncate', PHONE_LINES)} title={path}>
        {path}
      </span>
      <Button
        size="icon-sm"
        variant="subtle"
        className="text-muted"
        aria-label={`Remove file reference ${path}`}
        onClick={onRemove}
      >
        <X className="!size-3.5" />
      </Button>
    </span>
  );
}

/** Covers the composer while files are dragged over it. */
export function DropOverlay({ note }: Readonly<{ note: string }>) {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-md bg-raised outline-2 -outline-offset-4 outline-dashed outline-accent animate-fade-in"
    >
      <div className="flex flex-col items-center gap-1 text-activity">
        <Paperclip aria-hidden="true" className="size-5" />
        <span className="text-ui font-medium">Drop to attach</span>
        <span className="text-caption text-muted">{note}</span>
      </div>
    </div>
  );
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
        <Chip key={`f-${f}`} fill="well" className="gap-1 text-meta">
          <AtSign aria-hidden="true" className="size-2.5" />
          {f}
        </Chip>
      ))}
      {attachments.map((a, i) => (
        <Chip key={`a-${a.id ?? i}`} fill="well" className="gap-1">
          <KindIcon kind={kindOf(a.mime)} name={a.name} className="size-3" />
          <span className="max-w-40 truncate" title={a.name}>
            {a.name}
          </span>
        </Chip>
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
 * Thumbnails up to 160px high from the serve route; clicking one opens the lightbox with
 * **Open original**. Shared by a user turn's uploads and a tool row's images.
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
  return (
    <>
      <div className={cn('flex flex-wrap gap-1.5', className)}>
        {images.map((a) => (
          <button
            key={a.id}
            type="button"
            className="lift flex max-h-40 min-h-6 min-w-6 max-w-full items-center justify-center overflow-hidden rounded-sm bg-sunken pointer-coarse:min-h-11 pointer-coarse:min-w-11"
            aria-label={`Open ${nameOf(a)}`}
            onClick={(event) => {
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
          >
            <img
              src={api.attachmentUrl(sessionId, a.id)}
              alt={nameOf(a)}
              loading="lazy"
              decoding="async"
              className="block max-h-40 max-w-full object-contain transition-transform duration-120 ease-app group-hover/thumb:scale-[1.02]"
            />
          </button>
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
            <a
              href={api.attachmentUrl(sessionId, shown.id)}
              target="_blank"
              rel="noopener noreferrer"
              className={buttonVariants({ variant: 'secondary', size: 'md' })}
            >
              <ExternalLink />
              Open original
            </a>
          }
        />
      )}
    </>
  );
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
        <div className="flex flex-wrap gap-1.5 pointer-coarse:gap-y-3">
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

/**
 * The image lightbox (DESIGN.md): the image up to 94vw by 1400px and 78dvh on a see-through scrim, `footer` right-aligned under it.
 * A picture shows at most at its own size, so it never blurs; a drawing with its `size` (a diagram's SVG) scales up to fill that room.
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
  // A drawing is as wide as the room allows, and no wider than its shape lets it be at 78dvh tall.
  // A short window squeezes the box's height first: object-contain keeps the shape inside it.
  const fit = size && ({ '--fit': `${(78 * size.width) / size.height}dvh` } as CSSProperties);
  return (
    <ViewerDialog
      open={open}
      onOpenChange={onOpenChange}
      onClosed={onClosed}
      title={title}
      description={description}
      footer={footer}
    >
      {src ? (
        <img
          src={src}
          alt={alt}
          style={fit}
          className={cn(
            'mx-auto block max-h-[78dvh] max-w-full min-h-0 rounded-sm bg-sunken object-contain',
            fit ? 'w-[min(94vw,1400px,var(--fit))]' : 'w-auto',
          )}
        />
      ) : (
        missing
      )}
    </ViewerDialog>
  );
}

function FileChip({ sessionId, attachment: a }: Readonly<{ sessionId: string; attachment: Attachment }>) {
  const api = useApi();
  const preview = usePreview();
  const kind = kindOf(a.mime);
  const body: ReactNode = (
    <>
      <KindIcon kind={kind} name={a.name} className="size-4 shrink-0 text-muted" />
      <span className={cn('min-w-0 truncate', PHONE_LINES, !a.id && 'text-muted')} title={a.name}>
        {a.name}
      </span>
      <span className="shrink-0 text-caption tabular-nums text-muted">
        {a.size ? formatSize(a.size) : KIND_LABEL[kind]}
      </span>
    </>
  );
  const cls =
    'relative inline-flex h-8 max-w-full items-center gap-1.5 rounded-sm bg-tint-well px-2 text-ui text-ink max-sm:h-auto max-sm:min-h-8 max-sm:py-1';
  if (!a.id) {
    return (
      <span className={cls} title="No stored copy of this file">
        {body}
      </span>
    );
  }
  return (
    <a
      href={api.attachmentUrl(sessionId, a.id)}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(
        cls,
        "hover:bg-sunken forced-edge after:absolute after:inset-0 after:content-[''] pointer-coarse:after:-inset-y-1.5",
      )}
      title={`Open ${a.name}`}
      onClick={(event) => {
        if (preview && a.id && previewClick(event)) {
          event.preventDefault();
          preview({ url: api.attachmentUrl(sessionId, a.id), name: a.name }, event.currentTarget);
        }
      }}
    >
      {body}
    </a>
  );
}
