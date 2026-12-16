import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'connector-webhook-publisher',
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
