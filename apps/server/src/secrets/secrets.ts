import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/*
 * The encryption of stored secrets (`TURNKEEL_SECRETS_KEY`): the assistant's key and
 * connectors' secrets.
 *
 * - AES-256-GCM, authenticated: a sealed value that was changed, or moved to another
 *   row, does not open.
 * - Each value is bound to where it belongs (`binding`, the additional data of GCM): the
 *   assistant's key to its workspace, the provider and the whole base URL. A sealed value
 *   copied to another row or another address fails to open, so a key cannot be sent
 *   anywhere but where it was saved for.
 * - The 256-bit key is derived from `TURNKEEL_SECRETS_KEY` with HKDF-SHA-256, so any
 *   long random text works as the variable's value. In local mode without sign-in the
 *   key is 32 random bytes in a file of the data folder, made at the first start that
 *   finds none, readable by the OS user only.
 * - A sealed value is `v1.<iv>.<tag>.<ciphertext>` in base64url. Nothing here logs or
 *   returns a secret; a value that does not open is an error with no text of it.
 */

/** The file of local mode that holds the key, in the data folder. */
export const SECRETS_KEY_FILE = 'secrets.key';

/** What a value that cannot be opened throws. Its message holds nothing of the value. */
export class SecretUnreadableError extends Error {
  override readonly name = 'SecretUnreadableError';
  constructor() {
    super('A stored secret could not be opened with this secrets key.');
  }
}

export interface SecretBox {
  /** Seals `plain` for `binding`. */
  seal(plain: string, binding: string): string;
  /** Opens what `seal` made for the same binding. Throws `SecretUnreadableError` otherwise. */
  open(sealed: string, binding: string): string;
}

const VERSION = 'v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HKDF_INFO = 'turnkeel stored secrets v1';

/** A box that seals with a 32-byte key. */
export function secretBoxFromKey(key: Buffer): SecretBox {
  if (key.length !== 32) throw new Error('A secrets key is 32 bytes.');
  const own = Buffer.from(key);
  return {
    seal(plain, binding) {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv('aes-256-gcm', own, iv);
      cipher.setAAD(Buffer.from(binding, 'utf8'));
      const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return [VERSION, iv, tag, body]
        .map((part) => (typeof part === 'string' ? part : part.toString('base64url')))
        .join('.');
    },
    open(sealed, binding) {
      const parts = sealed.split('.');
      if (parts.length !== 4 || parts[0] !== VERSION) throw new SecretUnreadableError();
      const [, ivText, tagText, bodyText] = parts as [string, string, string, string];
      const iv = Buffer.from(ivText, 'base64url');
      const tag = Buffer.from(tagText, 'base64url');
      if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) throw new SecretUnreadableError();
      try {
        const decipher = createDecipheriv('aes-256-gcm', own, iv);
        decipher.setAAD(Buffer.from(binding, 'utf8'));
        decipher.setAuthTag(tag);
        return Buffer.concat([
          decipher.update(Buffer.from(bodyText, 'base64url')),
          decipher.final(),
        ]).toString('utf8');
      } catch {
        throw new SecretUnreadableError();
      }
    },
  };
}

/** The key of `TURNKEEL_SECRETS_KEY`: 32 bytes derived from the variable's text. */
export function keyFromVariable(value: string): Buffer {
  return Buffer.from(
    hkdfSync('sha256', Buffer.from(value, 'utf8'), Buffer.alloc(0), HKDF_INFO, 32),
  );
}

/**
 * The key file of local mode, in `dataDir`: read when it is there, made when it is not
 * (32 random bytes, mode 0600, in a folder only the OS user enters). An install that has
 * none yet gets its file at its next start. A file that is not 32
 * bytes is an error: a new key would make every stored secret unreadable.
 */
export function loadOrCreateKeyFile(dataDir: string): Buffer {
  const file = path.join(dataDir, SECRETS_KEY_FILE);
  if (existsSync(file)) {
    const key = readFileSync(file);
    if (key.length !== 32) throw new Error(`The secrets key file ${file} is not 32 bytes long.`);
    if (process.platform !== 'win32' && (statSync(file).mode & 0o077) !== 0) chmodSync(file, 0o600);
    return key;
  }
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const key = randomBytes(32);
  // `wx`: never over a file that another start made in the meantime.
  writeFileSync(file, key, { mode: 0o600, flag: 'wx' });
  return key;
}
