import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { imageSize } from './dimensions.js';
import {
  contentDisposition,
  digestStream,
  folderStorage,
  s3Storage,
  storageKeyOf,
} from './storage.js';

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

describe('hashing a stored file as a stream, and naming it for a download', () => {
  it('hashes and counts the chunks, and keeps only the head for the image size', async () => {
    const chunk = new Uint8Array(512 * 1024).fill(7);
    function* chunks() {
      for (let index = 0; index < 8; index += 1) yield chunk;
    }
    const digest = await digestStream(chunks());
    const whole = new Uint8Array(8 * chunk.length).fill(7);
    expect(digest.bytes).toBe(whole.length);
    expect(digest.sha256).toBe(sha(whole));
    // Never the whole file in memory: the head is at most 1 MB.
    expect(digest.head.length).toBeLessThanOrEqual(1024 * 1024);
    expect(digest.head.length).toBeGreaterThan(0);
  });

  it('gives a name that is not ASCII as filename* in UTF-8, beside a plain fallback', () => {
    expect(contentDisposition('attachment', 'plan.pdf')).toBe('attachment; filename="plan.pdf"');
    expect(contentDisposition('inline', 'Bild ä "1".png')).toBe(
      `inline; filename="Bild _ _1_.png"; filename*=UTF-8''Bild%20%C3%A4%20%221%22.png`,
    );
  });
});

describe('a folder of files (local mode)', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'turnkeel-folder-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const storage = folderStorage(dir, randomBytes(32), () => 'http://127.0.0.1:4400');
  const key = storageKeyOf(randomUUID(), randomUUID(), randomUUID());

  it('signs an upload for its size and checksum, and refuses another or an expired one', () => {
    const target = storage.uploadUrl(
      key,
      { bytes: 3, sha256: 'a'.repeat(64), mime: 'image/png' },
      new Date(Date.now() + 60_000),
    );
    const query = Object.fromEntries(new URL(target.url).searchParams);
    expect(storage.verify('put', key, query)).toBe(true);
    expect(storage.verify('put', key, { ...query, bytes: '4' })).toBe(false);
    expect(storage.verify('get', key, query)).toBe(false);
    const old = storage.uploadUrl(
      key,
      { bytes: 3, sha256: 'a'.repeat(64), mime: 'image/png' },
      new Date(Date.now() - 1000),
    );
    expect(storage.verify('put', key, Object.fromEntries(new URL(old.url).searchParams))).toBe(
      false,
    );
  });

  it('keeps and gives back the bytes', async () => {
    await storage.write(key, new Uint8Array([1, 2, 3]));
    expect(await storage.read(key)).toEqual(new Uint8Array([1, 2, 3]));
    const streamed = await storage.stream(key);
    expect(streamed).not.toBeNull();
    expect((await digestStream(streamed!)).sha256).toBe(sha(new Uint8Array([1, 2, 3])));
    await storage.remove(key);
    expect(await storage.read(key)).toBeNull();
  });
});

describe('image sizes', () => {
  it('reads a PNG, a GIF and a JPEG', () => {
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000020000000308060000', 'hex');
    expect(imageSize(png)).toEqual({ width: 2, height: 3 });
    const gif = Buffer.from('47494638396105000700', 'hex');
    expect(imageSize(gif)).toEqual({ width: 5, height: 7 });
    const jpeg = Buffer.from(
      'ffd8ffe000104a46494600010100000100010000ffc0001108000a000c03012200021101031101',
      'hex',
    );
    expect(imageSize(jpeg)).toEqual({ width: 12, height: 10 });
    expect(imageSize(Buffer.from('hello'))).toBeNull();
  });
});

describe('where a browser loads files from', () => {
  const s3 = (publicEndpoint: string, forcePathStyle: boolean) =>
    s3Storage({
      endpoint: 'http://storage:9000',
      publicEndpoint,
      bucket: 'turnkeel',
      region: 'us-east-1',
      accessKeyId: 'key',
      secretAccessKey: 'secret',
      forcePathStyle,
    });

  it('is the store’s public address, with the bucket when it is part of the host, or the server’s own', () => {
    expect(s3('https://s3.example.com', false).downloadOrigin()).toBe(
      'https://turnkeel.s3.example.com',
    );
    expect(s3('http://127.0.0.1:9400/', true).downloadOrigin()).toBe('http://127.0.0.1:9400');
    const folder = folderStorage('/nowhere', randomBytes(32), () => 'http://127.0.0.1:4400/');
    expect(folder.downloadOrigin()).toBe('http://127.0.0.1:4400');
  });

  it('the shell takes images and media from there and from itself only', () => {
    const policy = shellCsp(['https://turnkeel.s3.example.com', 'javascript:x', 'not a url']);
    expect(policy).toContain("img-src 'self' data: blob: https://turnkeel.s3.example.com;");
    expect(policy).toContain("media-src 'self' blob: https://turnkeel.s3.example.com;");
    expect(shellCsp()).toContain("img-src 'self' data: blob:;");
  });
});

/*
 * Against the S3-compatible store of docker compose (RustFS), when TEST_S3_ENDPOINT names
 * it: `docker compose up -d --wait storage storage-init`, then
 * `TEST_S3_ENDPOINT=http://127.0.0.1:9400 pnpm exec vitest --project server storage`.
 */
const endpoint = process.env.TEST_S3_ENDPOINT;

describe.skipIf(!endpoint)('an S3-compatible store', () => {
  const storage = s3Storage({
    endpoint: endpoint ?? '',
    publicEndpoint: endpoint ?? '',
    bucket: 'turnkeel',
    region: 'us-east-1',
    accessKeyId: 'turnkeel',
    secretAccessKey: 'turnkeel-dev-secret',
    forcePathStyle: true,
  });
  const key = storageKeyOf(randomUUID(), randomUUID(), randomUUID());
  const bytes = randomBytes(2048);

  it('takes a PUT to a signed URL with exactly the size and checksum, and refuses other bytes', async () => {
    const target = storage.uploadUrl(
      key,
      { bytes: bytes.length, sha256: sha(bytes), mime: 'image/png' },
      new Date(Date.now() + 60_000),
    );
    const wrong = await fetch(target.url, {
      method: 'PUT',
      headers: target.headers,
      body: randomBytes(2048),
    });
    expect(wrong.ok).toBe(false);
    const put = await fetch(target.url, { method: 'PUT', headers: target.headers, body: bytes });
    expect(put.status).toBe(200);
    expect(sha((await storage.read(key))!)).toBe(sha(bytes));
    // Completion hashes the object as a stream.
    expect((await digestStream((await storage.stream(key))!)).sha256).toBe(sha(bytes));
  });

  it('signs a short-lived download as an attachment, and removes the object', async () => {
    const url = storage.downloadUrl(
      key,
      { name: 'a.png', mime: 'image/png', inline: false },
      new Date(Date.now() + 60_000),
    );
    const response = await fetch(url);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toContain('attachment');
    await storage.remove(key);
    expect(await storage.read(key)).toBeNull();
  });
});
