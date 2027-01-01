import { streamSse } from '../lib/commandRunner.ts';
import type { PreviewMetadata, TextPreview } from '../lib/preview.ts';
import { foregroundRead } from '../lib/reads.ts';
import type { BodyReference } from './types-events.ts';
import type { Attachment } from './types-platform.ts';
import type { CommandRun, CommandRunEvent } from './types-session.ts';
import type { GitPending, Uncommitted, Upload } from './types-workspace.ts';

/** How long a prompt waits for the service to take it (it answers once the message is sent or queued). */
export const PROMPT_TIMEOUT_MS = 30_000;
/** How long a read waits for its answer, headers and body: longer than any bound the service puts on one. */
export const READ_TIMEOUT_MS = 60_000;
/** How long a write waits: longer than the steps the service runs for one (30 s a control step, a few in a row; 45 s for MCP; 75 s for a draft). */
export const WRITE_TIMEOUT_MS = 120_000;
/** The same for a write that opens or starts a session, sends to it, or runs git with hooks or an installer: up to 2 minutes a step, two in a row. */
export const LONG_WRITE_TIMEOUT_MS = 300_000;

export class ApiError extends Error {
  status: number;
  /** Parsed JSON error body, when the server sent one (e.g. `project_id` on 409). */
  body: Record<string, unknown>;
  constructor(status: number, message: string, body: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

let unauthorized: () => void = () => {};
const authLossListeners = new Set<() => void>();
export function subscribeAuthLoss(listener: () => void): () => void {
  authLossListeners.add(listener);
  return () => {
    authLossListeners.delete(listener);
  };
}
function notifyUnauthorized() {
  authLossListeners.forEach((listener) => listener());
  unauthorized();
}

/** Registers the handler run when any request (other than login) gets a 401. */
export function onUnauthorized(fn: () => void): void {
  unauthorized = fn;
}

/** The service's error code, when a refusal carries one. The UI decides on the code, never on the status. */
export function errorCode(e: unknown): string | undefined {
  return e instanceof ApiError && typeof e.body.code === 'string' ? e.body.code : undefined;
}

/** A route this service does not have yet: 404 with no code. */
export function routeMissing(e: unknown): boolean {
  return isStatus(e, 404) && errorCode(e) === undefined;
}

/** A settle or archive refused over unsaved git work (the Thread's own changes, or all its own worktree's work): its counts and first changed files; null for any other failure. */
export function unsavedRefusal(e: unknown): { pending: GitPending; paths: string[] } | null {
  if (!isStatus(e, 409) || e.body.code !== 'unsaved_work') return null;
  const p = e.body.git_pending as Partial<GitPending> | undefined;
  const paths = Array.isArray(e.body.refs) ? e.body.refs.filter((r): r is string => typeof r === 'string') : [];
  return { pending: { uncommitted: Number(p?.uncommitted) || 0, unpushed: Number(p?.unpushed) || 0 }, paths };
}

/** The files not committed over which the service refused to settle, to archive or to remove a worktree; null for any other failure. An older service says only how many there are. */
export function uncommittedRefusal(e: unknown): Uncommitted | null {
  const code = errorCode(e);
  if (!isStatus(e, 409) || (code !== 'unsaved_work' && code !== 'worktree_unsaved')) return null;
  const { uncommitted, refs } = e.body as { uncommitted?: Uncommitted; refs?: string[] };
  const total = code === 'unsaved_work' ? unsavedRefusal(e)?.pending.uncommitted : Number(refs?.[0]);
  return uncommitted ?? { total: total || 0, files: [] };
}

export function describeError(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function isStatus(e: unknown, status: number): e is ApiError {
  return e instanceof ApiError && e.status === status;
}

/** UUID v4; crypto.randomUUID needs a secure context, which a plain-HTTP tunnel host may not be. */
export function newRequestId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** This tab's name for its event streams, so what it reports showing (`api.viewing`) applies to them. */
export const PAGE_ID = newRequestId();

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export const enc = encodeURIComponent;

/** The query of a directory listing: the path and the hidden flag, each only when given. `filter` keeps the names holding it, ignoring case, before the server's cap. */
export function dirsQuery(path: string | undefined, hidden: boolean, filter = ''): string {
  const query = [path && `path=${enc(path)}`, hidden && 'hidden=1', filter && `filter=${enc(filter)}`].filter(Boolean);
  return query.length ? `?${query.join('&')}` : '';
}

/** The detail stream's query: the agent window's cursors only when given, then one `item` per body. */
export function detailEventsQuery(
  id: string,
  agentId: string,
  bodies: BodyReference[],
  agentBefore?: string,
  epoch?: string,
  agentUntil?: string,
): string {
  const query = [`session=${enc(id)}`];
  if (agentId) query.push(`agent=${enc(agentId)}`);
  if (agentBefore) query.push(`agent_before=${enc(agentBefore)}`);
  if (epoch) query.push(`epoch=${enc(epoch)}`);
  if (agentUntil) query.push(`agent_until=${enc(agentUntil)}`);
  for (const b of bodies)
    query.push(
      `item=${enc(JSON.stringify(b.coveredSeq === undefined ? [b.agentId, b.itemId] : [b.agentId, b.itemId, b.coveredSeq]))}`,
    );
  return query.join('&');
}

async function errorBody(res: Response): Promise<{ message: string; body: Record<string, unknown> }> {
  try {
    const j = (await res.json()) as Record<string, unknown>;
    if (j && typeof j === 'object') {
      const message = typeof j.error === 'string' && j.error ? j.error : `${res.status} ${res.statusText}`.trim();
      return { message, body: j };
    }
  } catch {
    // not JSON
  }
  return { message: `${res.status} ${res.statusText}`.trim(), body: {} };
}

export function createTransport() {
  /**
   * `run` is given up on after `limit`: on a connection that died without a close it would wait for good,
   * holding its place among the reads (lib/reads.ts). `signal` cancels it as before. The service may still
   * finish a `write` given up on, so its error says the outcome is not known, and nothing here sends it again.
   */
  async function bounded<T>(
    signal: AbortSignal | undefined,
    run: (signal: AbortSignal) => Promise<T>,
    limit = READ_TIMEOUT_MS,
    write = false,
  ): Promise<T> {
    const late = new AbortController();
    const cancel = () => late.abort(signal?.reason);
    if (signal?.aborted) cancel();
    else signal?.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(() => late.abort(), limit);
    try {
      return await run(late.signal);
    } catch (error) {
      if (late.signal.aborted && !signal?.aborted) {
        throw new ApiError(
          0,
          write
            ? `The server did not answer in ${limit / 60_000} minutes, so it is not known whether this was done`
            : `The server did not answer in ${limit / 1000} seconds`,
        );
      }
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
    }
  }

  /** The response to a request the service did not refuse. */
  async function send(
    method: Method,
    path: string,
    body: unknown,
    omitBody: boolean,
    signal?: AbortSignal,
  ): Promise<Response> {
    // Existing DELETE routes are bodyless; revision-checked deletes carry JSON.
    const bodyless = method === 'GET' || (method === 'DELETE' && body === undefined);
    let res: Response;
    try {
      res = await fetch(path, {
        method,
        credentials: 'same-origin',
        signal,
        // A delete that starts as the page closes still reaches the service.
        keepalive: method === 'DELETE',
        headers: bodyless ? undefined : { 'Content-Type': 'application/json' },
        body: bodyless || omitBody ? undefined : JSON.stringify(body ?? {}),
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new ApiError(0, 'Could not reach the server');
    }
    if (res.status === 401 && path !== '/api/login') notifyUnauthorized();
    if (!res.ok) {
      const parsed = await errorBody(res);
      throw new ApiError(res.status, parsed.message, parsed.body);
    }
    return res;
  }

  async function exchange<T>(
    method: Method,
    path: string,
    body: unknown,
    omitBody: boolean,
    signal?: AbortSignal,
  ): Promise<T> {
    const res = await send(method, path, body, omitBody, signal);
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  /** A read is every GET, and a POST that only reads; anything else is a write, bounded by `limit`. */
  function call<T>(
    method: Method,
    path: string,
    body?: unknown,
    omitBody = false,
    signal?: AbortSignal,
    read = method === 'GET',
    limit = read ? READ_TIMEOUT_MS : WRITE_TIMEOUT_MS,
  ): Promise<T> {
    return bounded(signal, (limited) => exchange<T>(method, path, body, omitBody, limited), limit, !read);
  }

  /** A write that may run long by design (see LONG_WRITE_TIMEOUT_MS). */
  function slow<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    return call<T>('POST', path, body, false, signal, false, LONG_WRITE_TIMEOUT_MS);
  }

  /**
   * Runs a Terminal command, calling `onEvent` as it streams, until the stream ends; `signal` drops the
   * connection, which ends the command. It runs as long as the command does, so no time limit applies.
   */
  async function runCommand(
    projectId: string,
    { command, cwd, taskId, runId }: CommandRun,
    onEvent: (event: CommandRunEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const res = await send(
      'POST',
      `/api/projects/${enc(projectId)}/terminal/run`,
      { command, cwd, task_id: taskId, run_id: runId },
      false,
      signal,
    );
    if (!res.body) return;
    await streamSse(res.body, (type, data) => {
      if (type === 'start' || type === 'output' || type === 'done')
        onEvent({ type, ...JSON.parse(data) } as CommandRunEvent);
    });
  }

  /** A file read whole, headers and body, bounded as a read. */
  function download(path: string, signal?: AbortSignal): Promise<{ blob: Blob; name: string }> {
    return bounded(signal, async (limited) => {
      let res: Response;
      try {
        res = await fetch(path, { credentials: 'same-origin', signal: limited });
      } catch (error) {
        if (limited.aborted) throw error;
        throw new ApiError(0, 'Could not reach the server');
      }
      if (res.status === 401) notifyUnauthorized();
      if (!res.ok) {
        const parsed = await errorBody(res);
        throw new ApiError(res.status, parsed.message, parsed.body);
      }
      const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'download';
      return { blob: await res.blob(), name };
    });
  }

  /** `source` reads an HTML page's text too. */
  async function filePreview(
    path: string,
    cancelled: AbortSignal,
    knownMetadata?: PreviewMetadata,
    source = false,
  ): Promise<PreviewMetadata & Partial<TextPreview>> {
    return foregroundRead(
      () =>
        bounded(cancelled, async (signal) => {
          // With the first file: the page starts without it.
          const { PREVIEW_BYTES, previewMetadata, readTextPreview } = await import('../lib/preview.ts');
          const request = async (method: 'HEAD' | 'GET'): Promise<Response> => {
            let response: Response;
            try {
              response = await fetch(path, {
                method,
                credentials: 'same-origin',
                signal,
                headers: method === 'GET' ? { Range: `bytes=0-${PREVIEW_BYTES - 1}` } : undefined,
              });
            } catch (error) {
              if (signal.aborted) throw error;
              throw new ApiError(0, 'Could not reach the server');
            }
            signal.throwIfAborted();
            if (response.status === 401) notifyUnauthorized();
            // A failed HEAD has no body to explain it: ask again with GET for the server's message
            // and code. A file that turned readable in between is opened afresh.
            if (!response.ok && method === 'HEAD' && response.status !== 401) {
              await (await request('GET')).body?.cancel();
              throw new ApiError(409, 'The file changed while opening. Close and open the preview again.');
            }
            if (!response.ok && !(method === 'GET' && response.status === 416)) {
              const parsed = await errorBody(response);
              throw response.status === 404
                ? new ApiError(404, 'This file is no longer available.', parsed.body)
                : new ApiError(response.status, parsed.message, parsed.body);
            }
            return response;
          };
          const metadata = knownMetadata ?? previewMetadata((await request('HEAD')).headers);
          if (metadata.kind !== 'text' && !(source && metadata.kind === 'html')) return metadata;
          const response = await request('GET');
          if (response.status !== 416 && previewMetadata(response.headers).kind !== metadata.kind) {
            await response.body?.cancel();
            throw new Error('The file type changed. Close and open the preview again.');
          }
          return { ...metadata, ...(await readTextPreview(response, signal)) };
        }),
      cancelled,
    );
  }

  /**
   * Sends `body` by POST to `url`. XMLHttpRequest, not fetch: it is the only same-origin transport that reports
   * upload progress over HTTP/1.1. `onProgress` gets 0…1; a JSON answer resolves `done`.
   */
  function xhrUpload<T>(
    url: string,
    body: XMLHttpRequestBodyInit,
    contentType: string,
    onProgress: (fraction: number) => void,
  ): { done: Promise<T>; abort: () => void } {
    const xhr = new XMLHttpRequest();
    const done = new Promise<T>((resolve, reject) => {
      xhr.open('POST', url);
      xhr.setRequestHeader('Content-Type', contentType);
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && e.total > 0) onProgress(Math.min(1, e.loaded / e.total));
      };
      xhr.onload = () => {
        let parsed: Record<string, unknown> = {};
        try {
          parsed = JSON.parse(xhr.responseText) as Record<string, unknown>;
        } catch {
          // not JSON
        }
        if (xhr.status === 401) notifyUnauthorized();
        if (xhr.status < 200 || xhr.status >= 300) {
          const message =
            typeof parsed.error === 'string' && parsed.error ? parsed.error : `${xhr.status} ${xhr.statusText}`.trim();
          reject(new ApiError(xhr.status, message, parsed));
          return;
        }
        resolve(parsed as T);
      };
      xhr.onerror = () => reject(new ApiError(0, 'Could not reach the server'));
      xhr.onabort = () => reject(new ApiError(0, 'Upload cancelled'));
      xhr.send(body);
    });
    return { done, abort: () => xhr.abort() };
  }

  /** Uploads one file as the raw body (`application/octet-stream`, the name in the query). */
  function uploadFile(id: string, file: File, onProgress: (fraction: number) => void, model?: string): Upload {
    const modelQuery = model ? `&model=${enc(model)}` : '';
    return xhrUpload<Attachment & { id: string }>(
      `/api/sessions/${enc(id)}/attachments?name=${enc(file.name)}${modelQuery}`,
      file,
      'application/octet-stream',
      onProgress,
    );
  }

  /** Uploads a backup file as the raw body, as an attachment is; it is listed as an export, ready to preview. */
  function uploadBackup(file: File, onProgress: (fraction: number) => void) {
    return xhrUpload<{ id: string }>('/api/backups/upload', file, 'application/octet-stream', onProgress);
  }

  return { call, slow, runCommand, download, filePreview, uploadFile, uploadBackup };
}

export type Transport = ReturnType<typeof createTransport>;
