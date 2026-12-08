import { itemKeySchema } from '@turnkeel/protocol';

/**
 * Testing's URL:
 * `/w/<workspace>/testing?project=KEY&build=<build key>&feature=<feature key>`. The
 * project by its key, the build and the feature open by their keys.
 */
export interface TestingSearch {
  project?: string;
  build?: string;
  feature?: string;
}

/** Reads the URL. A value that does not fit is left out, never an error. */
export function parseTestingSearch(search: Record<string, unknown>): TestingSearch {
  const result: TestingSearch = {};
  if (typeof search.project === 'string' && /^[A-Za-z]{2,6}$/.test(search.project)) {
    result.project = search.project.toUpperCase();
  }
  for (const name of ['build', 'feature'] as const) {
    const value = search[name];
    if (typeof value === 'string' && itemKeySchema.safeParse(value).success) result[name] = value;
  }
  return result;
}
