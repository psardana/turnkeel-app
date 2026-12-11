import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  LISTING_FILE_MAX_BYTES,
  listingFileType,
  type DeclareFileResponse,
  type FilePurpose,
} from '@turnkeel/protocol';
import { messages } from '../messages.js';
import { CliError } from './config.js';

/*
 * The REST client of the CLI: an agent token in `Authorization`, and a user agent of
 * `turnkeel/<version>`, so the events it causes say `via: cli`.
 */

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface Api {
  get<T>(route: string): Promise<T>;
  /** A read that an older server or a token without its scope does not answer: null on 403 or 404. */
  getIfThere<T>(route: string): Promise<T | null>;
  post<T>(route: string, body: unknown, headers?: Record<string, string>): Promise<T>;
  put<T>(route: string, body: unknown): Promise<T>;
  patch<T>(route: string, body: unknown): Promise<T>;
  /** Uploads a file in three calls and returns its id. */
  /** `word` is the person an agent uploads a receipt on the word of. */
  upload(
    project: string,
    workspace: string,
    file: string,
    purpose: FilePurpose,
    word?: { onWordOf: string; quote?: string },
  ): Promise<string>;
}

interface ErrorBody {
  error?: { code?: string; message?: string; rule?: string };
}

const mimeTypes: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
};

export function createApi(input: {
  url: string;
  token: string;
  version: string;
  fetch: Fetch;
}): Api {
  const headers = {
    authorization: `Bearer ${input.token}`,
    'user-agent': `turnkeel/${input.version}`,
  };
  async function request<T>(
    method: string,
    route: string,
    body?: unknown,
    extra: Record<string, string> = {},
    optional = false,
  ): Promise<T> {
    let response: Response;
    try {
      response = await input.fetch(`${input.url}/api/v1${route}`, {
        method,
        headers: {
          ...headers,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...extra,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: 'manual',
      });
    } catch {
      throw new CliError(messages.client.unreachable(input.url));
    }
    if (response.status >= 300 && response.status < 400) {
      return { location: response.headers.get('location') } as T;
    }
    const text = await response.text();
    const parsed = text === '' ? {} : (JSON.parse(text) as unknown);
    if (!response.ok) {
      if (optional && (response.status === 403 || response.status === 404)) return null as T;
      const error = (parsed as ErrorBody).error;
      throw new CliError(
        messages.client.refused(response.status, error?.message ?? '', error?.rule),
      );
    }
    return parsed as T;
  }
  return {
    get: (route) => request('GET', route),
    getIfThere: (route) => request('GET', route, undefined, {}, true),
    post: (route, body, extra) => request('POST', route, body, extra),
    put: (route, body) => request('PUT', route, body),
    patch: (route, body) => request('PATCH', route, body),
    async upload(project, workspace, file, purpose, word) {
      // A listing row's file is an image, a video or a PDF of at most
      // LISTING_FILE_MAX_BYTES, checked before it is read.
      const listingType = purpose === 'listing_file' ? listingFileType(file) : null;
      if (purpose === 'listing_file' && listingType === null) {
        throw new CliError(messages.client.noFile(file));
      }
      let bytes: Buffer;
      try {
        if (purpose === 'listing_file' && (await stat(file)).size > LISTING_FILE_MAX_BYTES) {
          throw new CliError(messages.client.listingFileTooLarge(LISTING_FILE_MAX_BYTES));
        }
        bytes = await readFile(file);
      } catch (error) {
        if (error instanceof CliError) throw error;
        throw new CliError(messages.client.noFile(file));
      }
      const mime =
        listingType ?? mimeTypes[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
      const declared = await request<DeclareFileResponse>(
        'POST',
        `/workspaces/${encodeURIComponent(workspace)}/projects/${encodeURIComponent(project)}/files`,
        {
          name: path.basename(file),
          mime,
          bytes: bytes.length,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          purpose,
          ...word,
        },
      );
      const put = await input.fetch(declared.upload.url, {
        method: 'PUT',
        headers: declared.upload.headers,
        body: new Uint8Array(bytes),
      });
      if (!put.ok)
        throw new CliError(messages.client.uploadFailed(path.basename(file), put.status));
      await request('POST', `/files/${declared.fileId}/complete`, {});
      return declared.fileId;
    },
  };
}
