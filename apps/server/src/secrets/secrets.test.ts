import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  SECRETS_KEY_FILE,
  SecretUnreadableError,
  keyFromVariable,
  loadOrCreateKeyFile,
  secretBoxFromKey,
} from './secrets.js';

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
function tempDir(): string {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'turnkeel-secrets-'));
  folders.push(folder);
  return folder;
}

describe('stored secrets', () => {
  const box = secretBoxFromKey(keyFromVariable('a long random text from the environment'));

  it('a sealed key holds nothing of the key, and opens only for its own binding', () => {
    const sealed = box.seal('sk-secret-value-123', 'ws-1|anthropic|https://api.anthropic.com');
    expect(sealed).not.toContain('sk-secret');
    expect(sealed.startsWith('v1.')).toBe(true);
    expect(box.open(sealed, 'ws-1|anthropic|https://api.anthropic.com')).toBe(
      'sk-secret-value-123',
    );
    // Another row, provider or address: the value does not open.
    for (const other of [
      'ws-2|anthropic|https://api.anthropic.com',
      'ws-1|openai-compatible|https://api.anthropic.com',
      'ws-1|anthropic|https://api.anthropic.com/v2',
    ]) {
      expect(() => box.open(sealed, other)).toThrow(SecretUnreadableError);
    }
  });

  it('a sealed value that was changed, or sealed with another key, does not open, and the error says nothing of it', () => {
    const sealed = box.seal('sk-secret-value-123', 'b');
    const parts = sealed.split('.');
    parts[3] = Buffer.from('sk-other-value-456').toString('base64url');
    expect(() => box.open(parts.join('.'), 'b')).toThrow(SecretUnreadableError);
    const other = secretBoxFromKey(keyFromVariable('another text'));
    try {
      other.open(sealed, 'b');
      expect.unreachable();
    } catch (error) {
      expect(String(error)).not.toContain('sk-');
    }
    // Two seals of one value differ, because each has its own random IV.
    expect(box.seal('x', 'b')).not.toBe(box.seal('x', 'b'));
  });

  it('local mode makes a key file of 32 bytes with mode 0600 at the first start, and reads it after', () => {
    const dataDir = path.join(tempDir(), 'data');
    const first = loadOrCreateKeyFile(dataDir);
    const file = path.join(dataDir, SECRETS_KEY_FILE);
    expect(first).toHaveLength(32);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    // An older install's data folder gets its file at the next start; that start reads it.
    expect(loadOrCreateKeyFile(dataDir).equals(first)).toBe(true);
    expect(readFileSync(file).equals(first)).toBe(true);
  });

  it('refuses a key file that is not 32 bytes, rather than make every secret unreadable', () => {
    const dataDir = tempDir();
    writeFileSync(path.join(dataDir, SECRETS_KEY_FILE), 'short');
    expect(() => loadOrCreateKeyFile(dataDir)).toThrow(/not 32 bytes/);
  });
});
