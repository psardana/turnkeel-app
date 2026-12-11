/*
 * The files that the rows of a listing file name, with the line of each. The
 * server parses listing files (core does); the CLI reads only each row's `- file:` fields,
 * so that it uploads the files it found itself and never a path a server names. It follows
 * the layout core parses: front matter between two `---`
 * lines, `###` starts a row, and a row's fields are the `- name: value` lines under its
 * heading, up to the first line that is neither a field nor blank.
 */

/** A path a row names, with the line of its `- file:` field. */
export interface NamedFile {
  readonly path: string;
  readonly line: number;
}

const fieldLine = /^-\s+([A-Za-z]+):\s*(.*)$/;

export function filesNamedIn(text: string): NamedFile[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let index = 0;
  if (lines[0]?.trim() === '---') {
    index = 1;
    while (index < lines.length && lines[index]?.trim() !== '---') index += 1;
    index += 1;
  }
  const found: NamedFile[] = [];
  let inFields = false;
  for (; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    if (/^###\s+/.test(line) && !/^####/.test(line)) {
      inFields = true;
      continue;
    }
    if (/^##\s+/.test(line)) {
      inFields = false;
      continue;
    }
    if (!inFields) continue;
    const match = fieldLine.exec(line);
    if (match) {
      if (match[1] === 'file') found.push({ path: (match[2] ?? '').trim(), line: index + 1 });
      continue;
    }
    if (line.trim() !== '') inFields = false;
  }
  return found;
}
