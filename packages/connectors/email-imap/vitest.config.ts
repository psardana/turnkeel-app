import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'connector-email-imap',
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
