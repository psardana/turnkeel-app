import { assistantFeaturesBuilt, tabSections, viewIds } from '@turnkeel/protocol';
import { describe, expect, it } from 'vitest';

describe('the copy of the assistant', () => {
  it.each(assistantFeaturesBuilt)(
    'the built feature %s says what it does and where, never its raw id',
    (feature) => {
      const said = messages.assistant.features[feature];
      expect(said).toEqual(expect.any(String));
      expect(said).not.toContain(feature);
    },
  );
});

describe('the names of views', () => {
  it('knows the views and the sections of the protocol, which the build cannot import here', () => {
    expect(viewOrder).toEqual(viewIds);
    expect(sectionsOfTabs).toEqual(tabSections);
  });

  it('names a tab once when all its sections are in the set', () => {
    expect(viewNames(['launch', 'testing', 'listings', 'assets', 'posts', 'analytics'])).toEqual([
      'Launch',
      'Testing',
      'Store listings',
      'Marketing',
    ]);
    expect(viewNames(['assets', 'posts'])).toEqual(['Assets', 'Posts']);
    expect(viewNames(['links', 'posts'])).toEqual(['Posts', 'Links']);
  });
});
