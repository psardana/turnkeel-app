import { describe, expect, it } from 'vitest';
import { sourceFileUrl } from './launch';

describe('a gate’s source file in the repository', () => {
  const file = '.turnkeel/gates/app store.md';

  it('links the file on the default branch of a GitHub, GitLab or Bitbucket repository', () => {
    expect(sourceFileUrl('https://github.com/acme/app', file)).toBe(
      'https://github.com/acme/app/blob/HEAD/.turnkeel/gates/app%20store.md',
    );
    expect(sourceFileUrl('https://github.com/acme/app.git/', file)).toBe(
      'https://github.com/acme/app/blob/HEAD/.turnkeel/gates/app%20store.md',
    );
    expect(sourceFileUrl('https://gitlab.com/acme/group/app', file)).toBe(
      'https://gitlab.com/acme/group/app/-/blob/HEAD/.turnkeel/gates/app%20store.md',
    );
    expect(sourceFileUrl('https://bitbucket.org/acme/app', file)).toBe(
      'https://bitbucket.org/acme/app/src/HEAD/.turnkeel/gates/app%20store.md',
    );
  });

  it('gives nothing to link without a repository, on another host, or for an address that is not a repository', () => {
    expect(sourceFileUrl(null, file)).toBeNull();
    expect(sourceFileUrl('https://code.example.com/acme/app', file)).toBeNull();
    expect(sourceFileUrl('https://github.com/acme', file)).toBeNull();
    expect(sourceFileUrl('not a url', file)).toBeNull();
  });
});
