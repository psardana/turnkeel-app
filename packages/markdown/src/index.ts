import rehypeSanitize from 'rehype-sanitize';
import rehypeStringify from 'rehype-stringify';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';

/*
 * The one Markdown pipeline: remark,
 * rehype and rehype-sanitize with one allowlist. It is the only place Markdown becomes
 * HTML. It renders the public changelog, which the server renders once, when a
 * release is published, so the text is sanitised without a browser, and docs
 * (doc.ts): the server finds the images a doc takes with `docImages`, and the web app draws a
 * doc from the tree `renderDoc` makes, through the same allowlist.
 *
 * - Raw HTML in the Markdown is never passed through: remark-rehype drops it, and the
 *   sanitiser would remove what it let by.
 * - A link keeps only `http`, `https` and `mailto`; any other is shown as its text. A link
 *   that opens elsewhere carries `rel="nofollow noopener noreferrer"`.
 * - No picture at another address is loaded: an image becomes a link to its address,
 *   named by its text.
 * - No `id` or `name` from the text reaches the page, so a text cannot clobber a name the
 *   page uses.
 * - A text longer than MARKDOWN_MAX_LENGTH, nested deeper than MARKDOWN_MAX_DEPTH or with
 *   more than MARKDOWN_MAX_NODES parts is refused with a MarkdownLimitError, as is one the
 *   pipeline cannot render, rather than costing the server its stack or its time.
 */

/** Element tree nodes, as far as the plug-in below reads them (hast). */
interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

function schemeAllowed(href: string): boolean {
  const match = /^([a-z][a-z0-9+.-]*):/i.exec(href);
  return match !== null && allowedSchemes.includes(match[1]!.toLowerCase());
}

/**
 * Images become links to their address, named by their alternative text, so no picture at
 * another address is loaded. Links whose address is not absolute with an allowed scheme
 * become their text. Every link gets `rel`.
 */
function rehypeLinksAndImages() {
  const visit = (node: HastNode): HastNode[] => {
    if (node.type === 'element' && node.tagName === 'img') {
      const src = typeof node.properties?.['src'] === 'string' ? node.properties['src'] : '';
      const alt = typeof node.properties?.['alt'] === 'string' ? node.properties['alt'] : '';
      const label = alt.trim() === '' ? src : alt;
      if (!schemeAllowed(src)) return label === '' ? [] : [{ type: 'text', value: label }];
      return [
        {
          type: 'element',
          tagName: 'a',
          properties: { href: src, rel: ['nofollow', 'noopener', 'noreferrer'] },
          children: [{ type: 'text', value: label }],
        },
      ];
    }
    if (node.type === 'element' && node.tagName === 'a') {
      const href = typeof node.properties?.['href'] === 'string' ? node.properties['href'] : '';
      const children = (node.children ?? []).flatMap(visit);
      if (!schemeAllowed(href)) return children.length > 0 ? children : [];
      return [
        {
          ...node,
          properties: { href, rel: ['nofollow', 'noopener', 'noreferrer'] },
          children,
        },
      ];
    }
    if (node.children) node.children = node.children.flatMap(visit);
    return [node];
  };
  return (tree: HastNode) => {
    tree.children = (tree.children ?? []).flatMap(visit);
  };
}

const processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkRehype)
  .use(rehypeLinksAndImages)
  .use(rehypeSanitize, sanitizeSchema)
  .use(rehypeStringify);

/** The longest text rendered: the longest changelog. */
export const MARKDOWN_MAX_LENGTH = 20_000;

/**
 * Markdown as sanitised HTML. Throws MarkdownLimitError for a text it will not render;
 * the caller says so, or shows the text as text.
 */
export function renderMarkdown(markdown: string, options: RenderOptions = {}): string {
  if (markdown.length > MARKDOWN_MAX_LENGTH) {
    throw new MarkdownLimitError('The text is too long to render.');
  }
  try {
    // The Markdown tree is checked before the transforms, which recurse over it.
    const parsed = processor.parse(markdown) as unknown as HastNode;
    const size = measure(parsed);
    if (size.depth > MARKDOWN_MAX_DEPTH) {
      throw new MarkdownLimitError('The text is nested too deeply to render.');
    }
    if (size.nodes > MARKDOWN_MAX_NODES) {
      throw new MarkdownLimitError('The text has too many parts to render.');
    }
    const tree = processor.runSync(parsed as never) as unknown as HastNode;
    if (options.headingOffset) shiftHeadings(tree, options.headingOffset);
    return String(processor.stringify(tree as never));
  } catch (error) {
    if (error instanceof MarkdownLimitError) throw error;
    // Such as a stack that ran out in a plug-in: the text is refused, never half rendered.
    throw new MarkdownLimitError('The text could not be rendered.');
  }
}
