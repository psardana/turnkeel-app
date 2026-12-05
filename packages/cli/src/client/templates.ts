/*
 * The parser of step templates, `.turnkeel/steps/*.md`. It is the one file the
 * CLI parses itself: `turnkeel post-steps --template` turns a template into the body that
 * `post_test_steps` takes before anything is sent, and the server checks that body like
 * any other. A missing or
 * repeated `id`, or an unknown field, fails with the file and line.
 */

export interface TemplateStep {
  key: string;
  text: string;
  expect?: string;
}

export interface TemplateFeature {
  key: string;
  title: string;
  summary?: string;
  steps: TemplateStep[];
}

export interface StepTemplate {
  title: string | null;
  platform: string | null;
  features: TemplateFeature[];
}

export class TemplateError extends Error {
  override readonly name = 'TemplateError';
}

const fieldLine = /^-\s+([A-Za-z]+):\s*(.*)$/;

export function parseStepTemplate(file: string, text: string): StepTemplate {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const fail = (line: number, message: string): never => {
    throw new TemplateError(`${file}:${line}: ${message}`);
  };
  const template: StepTemplate = { title: null, platform: null, features: [] };
  let index = 0;
  if (lines[0]?.trim() === '---') {
    for (index = 1; index < lines.length; index += 1) {
      const line = lines[index] ?? '';
      if (line.trim() === '---') {
        index += 1;
        break;
      }
      if (line.trim() === '') continue;
      const match = /^([A-Za-z]+):\s*(.*)$/.exec(line);
      if (!match) fail(index + 1, 'The front matter takes lines of the form "name: value".');
      const [, name = '', value = ''] = match ?? [];
      if (name === 'title') template.title = value.trim();
      else if (name === 'platform') template.platform = value.trim();
      else fail(index + 1, `The front matter has no such field. It takes title and platform.`);
    }
  }

  type Open = {
    kind: 'feature' | 'step';
    line: number;
    fields: Map<string, string>;
    heading: string;
    body: string[];
    inFields: boolean;
  };
  let open: Open | null = null;
  const seen = new Map<string, number>();
  const close = () => {
    if (!open) return;
    const id = open.fields.get('id');
    if (!id) fail(open.line, `This heading has no id. Add a line "- id: …" under it.`);
    const body = open.body.join('\n').trim();
    if (open.kind === 'feature') {
      const key = `feature:${(id ?? '').toLowerCase()}`;
      if (seen.has(key))
        fail(open.line, `This id is used twice; it is also on line ${seen.get(key)}.`);
      seen.set(key, open.line);
      template.features.push({
        key: id ?? '',
        title: open.heading,
        ...(body ? { summary: body } : {}),
        steps: [],
      });
    } else {
      const feature = template.features[template.features.length - 1];
      if (!feature) fail(open.line, 'A step ("###") comes under a feature ("##").');
      const key = `step:${feature?.key.toLowerCase()}:${(id ?? '').toLowerCase()}`;
      if (seen.has(key))
        fail(
          open.line,
          `This id is used twice in this feature; it is also on line ${seen.get(key)}.`,
        );
      seen.set(key, open.line);
      const expect = open.fields.get('expect');
      feature?.steps.push({ key: id ?? '', text: open.heading, ...(expect ? { expect } : {}) });
    }
    open = null;
  };

  for (; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    const number = index + 1;
    const heading = /^(#{2,3})\s+(.*)$/.exec(line);
    if (heading) {
      close();
      open = {
        kind: heading[1] === '##' ? 'feature' : 'step',
        line: number,
        heading: (heading[2] ?? '').trim(),
        fields: new Map(),
        body: [],
        inFields: true,
      };
      continue;
    }
    if (!open) {
      if (line.trim() !== '')
        fail(number, 'Text outside a feature. A feature starts with a "##" heading.');
      continue;
    }
    const current: Open = open;
    if (current.inFields) {
      const match = fieldLine.exec(line);
      if (match) {
        const [, name = '', value = ''] = match;
        const allowed = current.kind === 'feature' ? ['id'] : ['id', 'expect'];
        if (!allowed.includes(name))
          fail(number, `A ${current.kind} has no such field. It takes ${allowed.join(' and ')}.`);
        current.fields.set(name, value.trim());
        continue;
      }
      if (line.trim() === '' && current.fields.size === 0) continue;
      current.inFields = false;
    }
    if (current.kind === 'step' && line.trim() !== '')
      fail(number, 'A step takes its text in its heading and nothing under its list.');
    current.body.push(line);
  }
  close();
  if (template.features.length === 0)
    fail(1, 'The template has no feature. A feature starts with a "##" heading.');
  return template;
}
