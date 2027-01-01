// Reads a file to show it: its headers, and the start of a text. It comes with the first file (api/transport.ts).
import {
  PREVIEW_BYTES,
  previewMetadata,
  readTextPreview,
  type PreviewMetadata,
  type TextPreview,
} from '../lib/preview.ts';
import { ApiError, errorBody, notifyUnauthorized } from './transport.ts';

/** `source` reads an HTML page's text too. */
export async function readFilePreview(
  path: string,
  signal: AbortSignal,
  knownMetadata?: PreviewMetadata,
  source = false,
): Promise<PreviewMetadata & Partial<TextPreview>> {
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
}
