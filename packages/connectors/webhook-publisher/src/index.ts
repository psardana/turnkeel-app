import { SIGNATURE_HEADER, defineConnector, isHttpsUrl, signBody } from '@turnkeel/connector-sdk';
import { z } from 'zod';
import { readme } from './readme.js';

/*
 * The outbound webhook. The one publisher of version 1: it hands an
 * approved post to a scheduling tool at an `https` address, signed with HMAC-SHA256.
 * Only the publishing job calls `send()`, for a post a person approved, with exactly the
 * content it read in the same transaction that moved the post to `sending`.
 */

/**
 * Why a send failed, in Turnkeel's own words, and, when the
 * receiver refused it, what the receiver said, short and cleaned. The
 * receiver's words are kept apart from the sentence, as outside text.
 */
export class SendFailed extends Error {
  override readonly name = 'SendFailed';
  readonly receiverSaid: string | null;
  constructor(message: string, receiverSaid: string | null = null) {
    super(message);
    this.receiverSaid = receiverSaid;
  }
}

/**
 * At most `SAID_READ_BYTES` of a body, as text; a body that cannot be read gives nothing.
 * The runtime's fetch already ends an answer over its limit (5 MB), so this reads no more.
 */
async function headOf(response: Response): Promise<string> {
  try {
    return (await response.text()).slice(0, SAID_READ_BYTES);
  } catch {
    return '';
  }
}

export const URL_MAX = 2000;
export const SECRET_MIN = 16;

/** What is kept of a JSON answer: `url` (http or https) and `id`, each short and on one line. */
function resultOf(value: unknown): { url?: string; id?: string } {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {};
  const record = value as Record<string, unknown>;
  const result: { url?: string; id?: string } = {};
  const url = record.url;
  if (typeof url === 'string' && url.length <= URL_MAX && /^https?:\/\/\S+$/i.test(url)) {
    result.url = url;
  }
  const id = record.id;
  if ((typeof id === 'string' || typeof id === 'number') && String(id).length <= 200) {
    const text = String(id);
    // eslint-disable-next-line no-control-regex -- control characters are what it refuses
    if (text.trim() !== '' && !/[\u0000-\u001F\u007F-\u009F]/.test(text)) result.id = text;
  }
  return result;
}

export default defineConnector({
  name: 'webhook-publisher',
  title: 'Outbound webhook',
  description: 'Sends approved posts to an https address you set, signed.',
  settings: z.object({
    url: z
      .string()
      .trim()
      .max(URL_MAX)
      .refine(isHttpsUrl, 'The address must start with https://.')
      .refine((value) => {
        try {
          const url = new URL(value);
          return url.username === '' && url.password === '';
        } catch {
          return false;
        }
      }, 'The address cannot hold a user name or a password.'),
  }),
  secrets: z.object({
    signingSecret: z
      .string()
      .min(SECRET_MIN, `Use a signing secret of at least ${SECRET_MIN} characters.`),
  }),
  fields: {
    url: { label: 'Address', help: 'The https address of the scheduler that takes the posts.' },
    signingSecret: {
      label: 'Signing secret',
      help: 'The receiver checks X-Turnkeel-Signature with it.',
    },
  },
  schedule: 'none',
  live: false,
  readme,
  async send(ctx, post) {
    const sentAt = ctx.now().toISOString();
    const body = JSON.stringify({
      id: post.id,
      title: post.title,
      text: post.text,
      thread: post.thread,
      poll: post.poll,
      channel: post.channel,
      link: post.link,
      scheduledAt: post.scheduledAt,
      files: post.files,
      approvedBy: post.approvedBy,
      approvedAt: post.approvedAt,
      sentAt,
    });
    let response: Response;
    try {
      response = await ctx.fetch(ctx.settings.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [SIGNATURE_HEADER]: signBody(ctx.secrets.signingSecret, body),
        },
        body,
      });
    } catch (error) {
      if (
        error instanceof Error &&
        (error.name === 'TimeoutError' || error.name === 'AbortError')
      ) {
        throw new SendFailed('The webhook did not answer in time.');
      }
      // The runtime's own refusals (not https, not a public address) are Turnkeel's words.
      if (error instanceof Error && error.name === 'ConnectorFetchError') {
        throw new SendFailed(error.message);
      }
      throw new SendFailed('The webhook could not be reached.');
    }
    if (response.status < 200 || response.status > 299) {
      const said = saidIn(await headOf(response), response.headers.get('content-type'));
      throw new SendFailed(`The webhook answered with HTTP ${response.status}.`, said);
    }
    let parsed: unknown;
    try {
      const text = await response.text();
      parsed = text.trim() === '' ? null : (JSON.parse(text) as unknown);
    } catch {
      parsed = null;
    }
    return resultOf(parsed);
  },
});

export { readme };
