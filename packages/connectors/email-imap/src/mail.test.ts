import { describe, expect, it } from 'vitest';
import { ImapError, encodeMailbox, parseValues, type ImapValue } from './imap.js';
import {
  chooseTextPart,
  clean,
  decodeEntities,
  decodeTransfer,
  decodeWords,
  htmlToText,
  internalDate,
  partText,
  senderOf,
  textParts,
} from './mail.js';

/*
 * The parts of the IMAP connector that work on text alone: the parser of answers, the
 * choice of part, decoding, and HTML reduced to text.
 */

const parse = (text: string) => parseValues(Buffer.from(text, 'latin1'));
const str = (value: ImapValue | undefined) =>
  Buffer.isBuffer(value) ? value.toString('latin1') : value;

describe('the parser of answers', () => {
  it('reads atoms, quoted strings with escapes, NIL, literals and nested lists', () => {
    const [list] = parse(
      '(UID 7 FLAGS (\\Seen) X "a \\"b\\" \\\\c" NIL {5}\r\nhe)lo BODY[1.2]<0> ())',
    );
    expect(Array.isArray(list)).toBe(true);
    const values = list as ImapValue[];
    expect(values[0]).toBe('UID');
    expect(values[1]).toBe('7');
    expect(values[3]).toEqual(['\\Seen']);
    expect(str(values[5])).toBe('a "b" \\c');
    expect(values[6]).toBeNull();
    expect(str(values[7])).toBe('he)lo');
    expect(values[8]).toBe('BODY[1.2]<0>');
    expect(values[9]).toEqual([]);
  });

  it('keeps a bracketed section with spaces in one atom', () => {
    expect(parse('BODY[HEADER.FIELDS (DATE FROM)] x')).toEqual([
      'BODY[HEADER.FIELDS (DATE FROM)]',
      'x',
    ]);
  });

  it('refuses what it cannot read with a fixed sentence', () => {
    for (const bad of ['(a b', '"open', '{9}\r\nab', ')', '{x}\r\n']) {
      expect(() => parse(bad), bad).toThrow(ImapError);
      expect(() => parse(bad), bad).toThrow(
        'The mail server sent an answer that could not be read.',
      );
    }
  });
});

describe('the choice of part', () => {
  const text = (subtype: string, extra = 'NIL NIL NIL NIL', charset = 'utf-8') =>
    `("TEXT" "${subtype}" ("CHARSET" "${charset}") NIL NIL "QUOTED-PRINTABLE" 10 1 ${extra})`;
  const pdf =
    '("APPLICATION" "PDF" ("NAME" "a.pdf") NIL NIL "BASE64" 100 NIL ("ATTACHMENT" ("FILENAME" "a.pdf")) NIL NIL)';
  const structure = (text: string) => parse(text)[0];

  it('takes part 1 of a message of one part', () => {
    expect(chooseTextPart(structure(text('PLAIN')))).toEqual({
      section: '1',
      html: false,
      encoding: 'QUOTED-PRINTABLE',
      charset: 'utf-8',
    });
  });

  it('prefers text/plain to text/html, in nested multiparts', () => {
    const nested = `((${text('HTML').slice(1, -1)})(${text('PLAIN').slice(1, -1)}) "ALTERNATIVE" NIL NIL NIL)`;
    const mixed = structure(`(${nested}${pdf} "MIXED" ("BOUNDARY" "b") NIL NIL NIL)`);
    expect(chooseTextPart(mixed)?.section).toBe('1.2');
    expect(textParts(mixed).map((part) => part.section)).toEqual(['1.1', '1.2']);
  });

  it('falls back to text/html, and never takes a text attachment', () => {
    const attached = text('PLAIN', 'NIL ("ATTACHMENT" ("FILENAME" "notes.txt")) NIL NIL');
    const both = structure(`(${attached}${text('HTML')} "MIXED" NIL NIL NIL NIL)`);
    expect(chooseTextPart(both)).toMatchObject({ section: '2', html: true });
    expect(chooseTextPart(structure(`(${attached}${pdf} "MIXED" NIL NIL NIL NIL)`))).toBeNull();
  });

  it('does not look inside an attached message', () => {
    const forwarded =
      '("MESSAGE" "RFC822" NIL NIL NIL "7BIT" 300 ("date" "subject" NIL NIL NIL NIL NIL NIL NIL NIL) ' +
      `${text('PLAIN')} 12 NIL NIL NIL NIL)`;
    expect(chooseTextPart(structure(`(${forwarded}${pdf} "MIXED" NIL NIL NIL NIL)`))).toBeNull();
  });

  it('reads a body cut at 64 KB without failing', () => {
    const base64 = Buffer.from('é'.repeat(100)).toString('base64').slice(0, 37);
    expect(
      partText(Buffer.from(base64), {
        section: '1',
        html: false,
        encoding: 'base64',
        charset: 'utf-8',
      }),
    ).toMatch(/^é+/);
    expect(
      partText(Buffer.from('caf=C3=A9 =\r\nnext =C3'), {
        section: '1',
        html: false,
        encoding: 'quoted-printable',
        charset: 'utf-8',
      }),
    ).toBe('café next �');
    expect(decodeTransfer(Buffer.from('a='), 'quoted-printable').toString()).toBe('a');
  });

  it('reads a charset it does not know as UTF-8', () => {
    expect(
      partText(Buffer.from('Grüße'), {
        section: '1',
        html: false,
        encoding: '8bit',
        charset: 'x-unknown',
      }),
    ).toBe('Grüße');
  });
});

describe('headers', () => {
  it('decodes RFC 2047 words in B and Q, joined across white space', () => {
    expect(decodeWords('=?ISO-8859-1?Q?Caf=E9_cr=E8me?= bug')).toBe('Café crème bug');
    expect(decodeWords('=?UTF-8?B?w5xiZXIgZGll?=  =?UTF-8?B?IMOEcGZlbA==?=')).toBe(
      'Über die Äpfel',
    );
    // A character split over two words is put together again.
    expect(decodeWords('=?utf-8?B?w4==?= =?utf-8?B?pA==?=')).toBe('ä');
    expect(decodeWords('=?utf-8*en?Q?Hi?= there')).toBe('Hi there');
    expect(decodeWords('plain = text ?= here')).toBe('plain = text ?= here');
  });

  it('writes the sender as Name <address>, or the address alone', () => {
    const envelope = (from: string) => parse(`(NIL NIL ${from} NIL NIL NIL NIL NIL NIL NIL)`)[0];
    expect(senderOf(envelope('(("Dana Reyes" NIL "dana" "example.com"))'))).toBe(
      'Dana Reyes <dana@example.com>',
    );
    expect(senderOf(envelope('((NIL NIL "dana" "example.com"))'))).toBe('dana@example.com');
    expect(senderOf(envelope('(("=?utf-8?Q?J=C3=B6rg?=" NIL "j" "example.de"))'))).toBe(
      'Jörg <j@example.de>',
    );
    expect(senderOf(envelope('NIL'))).toBe('');
  });

  it('reads an INTERNALDATE with its zone', () => {
    expect(internalDate('17-Jul-1996 02:44:25 -0700')).toBe('1996-07-17T09:44:25.000Z');
    expect(internalDate(' 1-Nov-2026 00:00:00 +0100')).toBe('2026-10-31T23:00:00.000Z');
    expect(internalDate('yesterday')).toBeNull();
    expect(internalDate(null)).toBeNull();
  });
});

describe('HTML as text', () => {
  it('drops head, scripts, styles, images and link addresses, and keeps the words', () => {
    const text = htmlToText(
      '<html><head><title>T</title><style>.a{}</style></head><body>' +
        '<script>evil()</script><p>One<br/>Two</p><ul><li>A</li><li>B</li></ul>' +
        '<a href="https://example.net/?q=1>2" onclick="x()">the link</a>' +
        '<img src="cid:logo" alt="Logo">' +
        '<p>&lt;b&gt; is not a tag &amp; &quot;fine&quot; &Uuml;ber &#169;</p>',
    );
    expect(text).toBe('One\nTwo\n\nA\n\nB\n\nthe link\n<b> is not a tag & "fine" Über ©');
  });

  it('copes with a tag or script cut off at the end', () => {
    expect(htmlToText('<p>Kept</p><script>never')).toBe('Kept');
    expect(htmlToText('<p>Kept</p><a href="https://x.example')).toBe('Kept');
  });

  it('keeps the old behaviour on tags it changed the reading of', () => {
    expect(htmlToText('a<!-- x -->  b<x-y z="1>2">c</td >d<TD>e</Th>f')).toBe('a bc de f');
    expect(htmlToText('<SCRIPT type="a">x</script >after<header>H</header>')).toBe('after\nH');
    expect(htmlToText('<div>one</div>&nbsp;&nbsp;\n<p>two</p>')).toBe('one\n\ntwo');
    expect(htmlToText('5 < 6 and 7 > 3')).toBe('5  3');
    // A quote left open runs to the end, as a tag cut off there does.
    expect(htmlToText('x <a href="y>z')).toBe('x');
    expect(htmlToText('<script>a</scripty>b</script>c')).toBe('c');
  });

  // A hostile sender: each of these took seconds with the regular expressions
  // that read HTML before; one pass reads each in a few milliseconds.
  it('reads 64 KB of hostile HTML in linear time', () => {
    const size = 65_536;
    const fill = (piece: string) => piece.repeat(Math.ceil(size / piece.length)).slice(0, size);
    const hostile = [
      '<',
      '<a "',
      "<a '",
      '<p "',
      '<br "',
      '</td',
      '<script ',
      '<script>',
      '<script "',
      '<!--',
      '<"\'',
      '<x "a" ',
      "<style '>",
      '&#1',
      ' \t\n',
      '&nbsp;',
      '</script',
      '<p>a&nbsp;',
    ];
    for (const piece of hostile) {
      const started = performance.now();
      htmlToText(fill(piece));
      expect(performance.now() - started, piece).toBeLessThan(1_000);
    }
    // More than a part is cut to a part before it is read: four times the input, the same time.
    const started = performance.now();
    htmlToText('<'.repeat(4 * size));
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(htmlToText('x'.repeat(4 * size))).toHaveLength(size);
  });

  it('reads a long line of spaces in plain text in linear time', () => {
    const started = performance.now();
    const text = partText(Buffer.from(`a${' '.repeat(200_000)}b`), {
      section: '1',
      html: false,
      encoding: '7bit',
      charset: 'utf-8',
    });
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(text.length).toBeLessThanOrEqual(65_536);
  });

  it('reads at most 64 KB of a part, whatever the server sent', () => {
    const text = partText(Buffer.from('x'.repeat(200_000)), {
      section: '1',
      html: true,
      encoding: '7bit',
      charset: 'utf-8',
    });
    expect(text).toHaveLength(65_536);
  });

  it('decodes numeric entities and leaves unknown names', () => {
    expect(decodeEntities('&#65;&#x42;&#0;&unknown;&eacute;')).toBe('AB�&unknown;é');
  });
});

describe('text', () => {
  it('takes out control characters, keeps tabs and new lines, and cuts long text', () => {
    expect(clean('a\u0000b\u001b[1mc\u0085\td\r\ne', 100)).toBe('ab[1mc\td\ne');
    expect(clean('x'.repeat(30_000), 20_000)).toHaveLength(20_000);
  });

  it('writes a mailbox name in modified UTF-7', () => {
    expect(encodeMailbox('INBOX')).toBe('INBOX');
    expect(encodeMailbox('Rückmeldungen')).toBe('R&APw-ckmeldungen');
    expect(encodeMailbox('A&B')).toBe('A&-B');
    expect(encodeMailbox('台北')).toBe('&U,BTFw-');
  });
});
