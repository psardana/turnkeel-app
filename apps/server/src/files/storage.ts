import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { StorageConfig } from '../config.js';

/*
 * Where the bytes of files are kept: an S3-compatible store, or a
 * folder behind the same interface when none is set (local mode, and a server without
 * S3). A client uploads and downloads through short-lived signed URLs; with a store the
 * bytes never pass through the server, with a folder the server's own routes take them.
 */

export interface UploadTarget {
  readonly url: string;
  /** The headers the PUT must carry: the URL is signed for them. */
  readonly headers: Record<string, string>;
}

export interface FileStorage {
  readonly kind: 'folder' | 's3';
  /** A URL that takes exactly these bytes, until `expiresAt`. */
  uploadUrl(
    key: string,
    file: { bytes: number; sha256: string; mime: string },
    expiresAt: Date,
  ): UploadTarget;
  /** A URL that gives the file, until `expiresAt`, as a download unless `inline`. */
  downloadUrl(
    key: string,
    file: { name: string; mime: string; inline: boolean },
    expiresAt: Date,
  ): string;
  /**
   * The origin a browser loads a file from once the file endpoint sends it on: the
   * server's own for a folder, the store's public endpoint for S3. The page's
   * Content-Security-Policy takes images and media from it.
   */
  downloadOrigin(): string;
  /** The stored bytes, or null when nothing is stored under the key. */
  read(key: string): Promise<Uint8Array | null>;
  /** The stored bytes in chunks, never whole in memory, or null when nothing is stored. */
  stream(key: string): Promise<AsyncIterable<Uint8Array> | null>;
  remove(key: string): Promise<void>;
}

/** The key of a file in the store: `workspace/project/file`. */
export function storageKeyOf(workspaceId: string, projectId: string, fileId: string): string {
  return `${workspaceId}/${projectId}/${fileId}`;
}

export const sha256Hex = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** How much of a file's start is kept to read an image's size from its header. */
const HEAD_BYTES = 1024 * 1024;

/**
 * The size and SHA-256 of a stored file, read as a stream so it is never whole in memory,
 * with its first megabyte, where an image keeps its size.
 */
export async function digestStream(
  chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
): Promise<{ bytes: number; sha256: string; head: Uint8Array }> {
  const hash = createHash('sha256');
  let bytes = 0;
  const head: Uint8Array[] = [];
  let headBytes = 0;
  for await (const chunk of chunks) {
    hash.update(chunk);
    bytes += chunk.byteLength;
    if (headBytes < HEAD_BYTES) {
      const part = chunk.subarray(0, HEAD_BYTES - headBytes);
      head.push(part);
      headBytes += part.byteLength;
    }
  }
  return { bytes, sha256: hash.digest('hex'), head: new Uint8Array(Buffer.concat(head)) };
}

/**
 * A `Content-Disposition` for a file's name: a plain ASCII fallback in `filename`,
 * and, when the name is not plain ASCII, the name itself as `filename*` in UTF-8
 * (RFC 6266), so a browser saves it under the name it was uploaded with.
 */
export function contentDisposition(kind: 'inline' | 'attachment', name: string): string {
  const fallback = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  if (fallback === name) return `${kind}; filename="${name}"`;
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${kind}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

// --- A folder -------------------------------------------------------------------------

/** What the server's own routes of a folder check before they take or give bytes. */
export interface FolderStorage extends FileStorage {
  readonly kind: 'folder';
  /** True when the signature of a URL holds for this operation and key, and it has not expired. */
  verify(op: 'put' | 'get', key: string, query: Record<string, string | undefined>): boolean;
  write(key: string, bytes: Uint8Array): Promise<void>;
}

const keyPattern = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\/[0-9a-f-]{36}$/;

/**
 * Files in a folder (`PUT, GET /local-files/:key`, each with `exp` and
 * `sig`, an HMAC made with a secret of this start). The PUT also carries the declared
 * size and SHA-256 in its signature, and the route checks the bytes against them.
 */
export function folderStorage(dir: string, secret: Buffer, baseUrl: () => string): FolderStorage {
  const sign = (parts: readonly string[]) =>
    createHmac('sha256', secret).update(parts.join('\n')).digest('base64url');
  const fileOf = (key: string) => {
    if (!keyPattern.test(key)) throw new Error('Not a storage key.');
    return path.join(dir, ...key.split('/'));
  };
  const address = (key: string, query: Record<string, string>) => {
    const url = new URL(`/api/v1/local-files/${encodeURIComponent(key)}`, baseUrl());
    for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
    return url.toString();
  };
  return {
    kind: 'folder',
    downloadOrigin: () => new URL(baseUrl()).origin,
    uploadUrl(key, file, expiresAt) {
      const exp = String(Math.floor(expiresAt.getTime() / 1000));
      const parts = ['put', key, exp, String(file.bytes), file.sha256];
      return {
        url: address(key, {
          exp,
          bytes: String(file.bytes),
          sha256: file.sha256,
          sig: sign(parts),
        }),
        headers: { 'content-type': file.mime },
      };
    },
    downloadUrl(key, file, expiresAt) {
      const exp = String(Math.floor(expiresAt.getTime() / 1000));
      const disposition = file.inline ? 'inline' : 'attachment';
      const parts = ['get', key, exp, file.mime, disposition, file.name];
      return address(key, { exp, mime: file.mime, disposition, name: file.name, sig: sign(parts) });
    },
    verify(op, key, query) {
      const exp = Number(query.exp ?? '0');
      if (!Number.isInteger(exp) || exp * 1000 < Date.now() || !keyPattern.test(key)) return false;
      const parts =
        op === 'put'
          ? ['put', key, String(exp), query.bytes ?? '', query.sha256 ?? '']
          : ['get', key, String(exp), query.mime ?? '', query.disposition ?? '', query.name ?? ''];
      const expected = Buffer.from(sign(parts));
      const given = Buffer.from(query.sig ?? '');
      return given.length === expected.length && timingSafeEqual(given, expected);
    },
    async write(key, bytes) {
      const file = fileOf(key);
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await writeFile(file, bytes, { mode: 0o600 });
    },
    async read(key) {
      try {
        return new Uint8Array(await readFile(fileOf(key)));
      } catch {
        return null;
      }
    },
    async stream(key) {
      try {
        await stat(fileOf(key));
      } catch {
        return null;
      }
      return createReadStream(fileOf(key)) as AsyncIterable<Uint8Array>;
    },
    async remove(key) {
      await rm(fileOf(key), { force: true });
    },
  };
}

/** True when a file is stored under the key of a folder. */
export async function folderHas(dir: string, key: string): Promise<boolean> {
  try {
    return (await stat(path.join(dir, ...key.split('/')))).isFile();
  } catch {
    return false;
  }
}

// --- S3 ---------------------------------------------------------------------------------

/** RFC 3986 encoding, as SigV4 wants it. */
const encode = (value: string) =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );

const hmac = (key: Buffer | string, data: string) =>
  createHmac('sha256', key).update(data).digest();

function amzDate(at: Date): { date: string; stamp: string } {
  const stamp = at
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
  return { date: stamp.slice(0, 8), stamp };
}

/**
 * An S3-compatible store, reached with Signature Version 4 and nothing else: no SDK, so
 * nothing that reports usage. The server reaches the store at
 * `S3_ENDPOINT` and signs browser and CLI URLs for `S3_PUBLIC_ENDPOINT`.
 */
export function s3Storage(config: StorageConfig, fetcher: typeof fetch = fetch): FileStorage {
  const objectUrl = (endpoint: string, key: string): URL => {
    const base = new URL(endpoint);
    const objectPath = key.split('/').map(encode).join('/');
    if (config.forcePathStyle) {
      base.pathname = `${base.pathname.replace(/\/$/, '')}/${encode(config.bucket)}/${objectPath}`;
    } else {
      base.hostname = `${config.bucket}.${base.hostname}`;
      base.pathname = `${base.pathname.replace(/\/$/, '')}/${objectPath}`;
    }
    return base;
  };

  const signingKey = (date: string) =>
    hmac(
      hmac(hmac(hmac(`AWS4${config.secretAccessKey}`, date), config.region), 's3'),
      'aws4_request',
    );

  /** A presigned URL: the signature is in the query, for the headers named. */
  function presign(
    method: string,
    endpoint: string,
    key: string,
    expiresSeconds: number,
    headers: Record<string, string>,
    extraQuery: Record<string, string> = {},
  ): string {
    const url = objectUrl(endpoint, key);
    const { date, stamp } = amzDate(new Date());
    const scope = `${date}/${config.region}/s3/aws4_request`;
    const allHeaders: Record<string, string> = { host: url.host, ...headers };
    const names = Object.keys(allHeaders)
      .map((name) => name.toLowerCase())
      .sort();
    const query: Record<string, string> = {
      ...extraQuery,
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
      'X-Amz-Credential': `${config.accessKeyId}/${scope}`,
      'X-Amz-Date': stamp,
      'X-Amz-Expires': String(expiresSeconds),
      'X-Amz-SignedHeaders': names.join(';'),
    };
    const canonicalQuery = Object.keys(query)
      .sort()
      .map((name) => `${encode(name)}=${encode(query[name] ?? '')}`)
      .join('&');
    const lower = Object.fromEntries(
      Object.entries(allHeaders).map(([name, value]) => [name.toLowerCase(), value.trim()]),
    );
    const canonical = [
      method,
      url.pathname,
      canonicalQuery,
      names.map((name) => `${name}:${lower[name]}\n`).join(''),
      names.join(';'),
      'UNSIGNED-PAYLOAD',
    ].join('\n');
    const toSign = [
      'AWS4-HMAC-SHA256',
      stamp,
      scope,
      createHash('sha256').update(canonical).digest('hex'),
    ].join('\n');
    const signature = createHmac('sha256', signingKey(date)).update(toSign).digest('hex');
    return `${url.origin}${url.pathname}?${canonicalQuery}&X-Amz-Signature=${signature}`;
  }

  /** A request from the server to the store, with the signature in the query. */
  const call = (method: string, key: string) =>
    fetcher(presign(method, config.endpoint, key, 60, {}), { method, redirect: 'error' });

  return {
    kind: 's3',
    // The bucket may be part of the host name, so the origin is that of an object's address.
    downloadOrigin: () => objectUrl(config.publicEndpoint, 'origin').origin,
    uploadUrl(key, file, expiresAt) {
      const seconds = Math.max(1, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
      const headers = {
        'content-length': String(file.bytes),
        'content-type': file.mime,
        'x-amz-checksum-sha256': Buffer.from(file.sha256, 'hex').toString('base64'),
      };
      return { url: presign('PUT', config.publicEndpoint, key, seconds, headers), headers };
    },
    downloadUrl(key, file, expiresAt) {
      const seconds = Math.max(1, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
      return presign(
        'GET',
        config.publicEndpoint,
        key,
        seconds,
        {},
        {
          'response-content-disposition': contentDisposition(
            file.inline ? 'inline' : 'attachment',
            file.name,
          ),
          'response-content-type': file.mime,
        },
      );
    },
    async read(key) {
      const response = await call('GET', key);
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`The object store answered ${response.status}.`);
      return new Uint8Array(await response.arrayBuffer());
    },
    async stream(key) {
      const response = await call('GET', key);
      if (response.status === 404) return null;
      if (!response.ok || !response.body)
        throw new Error(`The object store answered ${response.status}.`);
      return response.body;
    },
    async remove(key) {
      const response = await call('DELETE', key);
      if (!response.ok && response.status !== 404) {
        throw new Error(`The object store answered ${response.status}.`);
      }
    },
  };
}

/**
 * Stores an upload's bytes on the server's side, for the demo's seed and the importer: a
 * folder takes them as its own route does; an object store through the signed address,
 * as a browser or the CLI sends them.
 */
export async function storeBytes(
  storage: FileStorage,
  key: string,
  bytes: Uint8Array,
  upload: { url: string; headers: Record<string, string> },
): Promise<void> {
  if (storage.kind === 'folder') {
    await (storage as FolderStorage).write(key, bytes);
    return;
  }
  const response = await fetch(upload.url, {
    method: 'PUT',
    headers: upload.headers,
    body: bytes as Uint8Array<ArrayBuffer>,
  });
  if (!response.ok) throw new Error(`The object store refused a file (${response.status}).`);
}
