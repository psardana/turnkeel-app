import { describe, expect, it } from 'vitest';
import { STREAM_MAX_BYTES, STREAM_MAX_EVENT_BYTES, STREAM_MAX_LINE_BYTES } from './limits.js';
import { ProviderRefusedError, serverSentEvents } from './providers.js';

/*
 * Reading a provider's stream: a hostile provider cannot make
 * the server hold more than a bounded amount of its answer, or spend long on one chunk.
 */

/** Chunks as a body, counting how many bytes the reader pulled. */
function bodyOf(chunks: Iterable<Buffer>) {
  const pulled = { bytes: 0 };
  const body = (async function* () {
    for (const chunk of chunks) {
      pulled.bytes += chunk.length;
      yield await Promise.resolve(chunk);
    }
  })();
  return { body, pulled };
}

function* repeat(chunk: Buffer, times: number) {
  for (let i = 0; i < times; i += 1) yield chunk;
}

async function readAll(body: AsyncIterable<Buffer>) {
  const events: { event: string; data: string }[] = [];
  for await (const event of serverSentEvents(body)) events.push(event);
  return events;
}

describe('serverSentEvents', () => {
  it('reads events whose line breaks fall across chunks, in every spelling', async () => {
    const { body } = bodyOf(
      ['event: a\r', '\ndata: one\r\n', '\r\ndata: two\rdata: three', '\n\n: comment\n'].map(
        (text) => Buffer.from(text),
      ),
    );
    expect(await readAll(body)).toEqual([
      { event: 'a', data: 'one' },
      { event: 'message', data: 'two\nthree' },
    ]);
  });

  it('decodes a character split across chunks', async () => {
    const bytes = Buffer.from('data: Grüße\n\n');
    const { body } = bodyOf([bytes.subarray(0, 9), bytes.subarray(9)]);
    expect(await readAll(body)).toEqual([{ event: 'message', data: 'Grüße' }]);
  });

  it('endless data lines with no blank line end as refused once the event passes 64 KB', async () => {
    const line = Buffer.from('data: {"choices":[{"delta":{}}]}\n');
    const { body, pulled } = bodyOf(repeat(line, 10_000_000));
    await expect(readAll(body)).rejects.toBeInstanceOf(ProviderRefusedError);
    // The line breaks are read too, and are not part of the event.
    expect(pulled.bytes).toBeLessThan(STREAM_MAX_EVENT_BYTES * 1.1);
  });

  it('one line of 200 MB ends as refused once the line passes 64 KB, without reading the rest', async () => {
    const chunk = Buffer.alloc(64 * 1024, 'a');
    const { body, pulled } = bodyOf([
      Buffer.from('data: '),
      ...repeat(chunk, (200 * 1024 * 1024) / chunk.length),
    ]);
    await expect(readAll(body)).rejects.toBeInstanceOf(ProviderRefusedError);
    expect(pulled.bytes).toBeLessThanOrEqual(STREAM_MAX_LINE_BYTES + 2 * chunk.length);
  });

  it('bytes with no line break at all end as refused', async () => {
    const { body, pulled } = bodyOf(repeat(Buffer.alloc(1000, 'x'), 1_000_000));
    await expect(readAll(body)).rejects.toBeInstanceOf(ProviderRefusedError);
    expect(pulled.bytes).toBeLessThanOrEqual(STREAM_MAX_LINE_BYTES + 1000);
  });

  it('a stream of small events ends as refused past 2 MB in all', async () => {
    const event = Buffer.from(`data: ${'b'.repeat(994)}\n\n`);
    const { body, pulled } = bodyOf(repeat(event, 10_000));
    let read = 0;
    await expect(
      (async () => {
        for await (const message of serverSentEvents(body)) read += message.data.length;
      })(),
    ).rejects.toBeInstanceOf(ProviderRefusedError);
    expect(pulled.bytes).toBeLessThanOrEqual(STREAM_MAX_BYTES + event.length);
    expect(read).toBeGreaterThan(0);
  });

  it('looks for line breaks only in the bytes that are new, so a long line sent a byte at a time is quick', async () => {
    const line = Buffer.from(`data: ${'c'.repeat(60_000)}\n\n`);
    const chunks = Array.from({ length: line.length }, (_, i) => line.subarray(i, i + 1));
    const { body } = bodyOf(chunks);
    const started = performance.now();
    const events = await readAll(body);
    expect(events).toHaveLength(1);
    expect(events[0]!.data).toHaveLength(60_000);
    expect(performance.now() - started).toBeLessThan(1500);
  });
});
