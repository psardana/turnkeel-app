import { defineConnector } from '@turnkeel/connector-sdk';
import { z } from 'zod';
import { readme } from './readme.js';

/*
 * The `manual` connector. Every project has one install of it, named
 * `manual`, and the workspace one for Signals with no project. It takes the Signals that
 * agents post and the amounts uploaded by hand. It reaches no vendor.
 */
export default defineConnector({
  name: 'manual',
  title: 'Manual',
  description: 'Takes the amounts that agents post and that people upload by hand.',
  settings: z.object({}),
  secrets: z.object({}),
  schedule: 'none',
  live: false,
  readme,
  // Nothing to fetch: what this install holds is posted to it.
  poll: () => Promise.resolve({}),
});

export { readme };
