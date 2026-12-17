import { describe, expect, it } from 'vitest';

describe('renderMarkdown', () => {
  it('renders headings, lists, emphasis and code', () => {
    const html = renderMarkdown('## 1.2\n\n- **Fast** search\n- `code`\n');
    expect(html).toContain('<h2>1.2</h2>');
    expect(html).toContain('<strong>Fast</strong>');
    expect(html).toContain('<code>code</code>');
  });

  it('drops raw HTML and scripts', () => {
    const html = renderMarkdown('<script>alert(1)</script>\n\n<b onclick="x()">bold</b> text');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('onclick');
    expect(html).not.toContain('<b');
    expect(html).toContain('text');
  });

  it('keeps http, https and mailto links only, each with rel', () => {
    const html = renderMarkdown(
      '[a](https://example.com) [b](javascript:alert(1)) [c](mailto:x@example.com) [d](/root) [e](data:text/html,x)',
    );
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('rel="nofollow noopener noreferrer"');
    expect(html).toContain('href="mailto:x@example.com"');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('href="/root"');
    expect(html).not.toContain('data:');
    expect(html).toContain('b');
  });

  it('loads no picture: an image becomes a link to its address', () => {
    const html = renderMarkdown('![A chart](https://example.com/chart.png) ![x](file.png)');
    expect(html).not.toContain('<img');
    expect(html).toContain('<a href="https://example.com/chart.png"');
    expect(html).toContain('A chart</a>');
    expect(html).not.toContain('file.png"');
  });

  it('lets no id or name through', () => {
    const html = renderMarkdown('Text[^1]\n\n[^1]: A note');
    expect(html).not.toMatch(/\sid="/);
    expect(html).not.toMatch(/\sname="/);
  });

  it('moves headings down by the offset, never below h6', () => {
    const html = renderMarkdown('# One\n\n## Two\n\n##### Five\n\n###### Six', {
      headingOffset: 2,
    });
    expect(html).toContain('<h3>One</h3>');
    expect(html).toContain('<h4>Two</h4>');
    expect(html).toContain('<h6>Five</h6>');
    expect(html).toContain('<h6>Six</h6>');
    expect(html).not.toMatch(/<h[12]>/);
  });

  // What used to throw a RangeError or cost a second is refused, quickly.
  it('refuses a text nested too deeply, too long or with too many parts, quickly', () => {
    const refused = [
      '> - '.repeat(2000) + 'x',
      '> '.repeat(400) + 'x',
      '- '.repeat(400) + 'x',
      'x'.repeat(MARKDOWN_MAX_LENGTH + 1),
      '*a* '.repeat(5000),
    ];
    for (const text of refused) {
      const started = performance.now();
      expect(() => renderMarkdown(text), text.slice(0, 12)).toThrow(MarkdownLimitError);
      expect(performance.now() - started, text.slice(0, 12)).toBeLessThan(8_000);
    }
    // A text of ordinary depth is rendered.
    expect(renderMarkdown('> - a\n>   - b')).toContain('<blockquote>');
  });
});
