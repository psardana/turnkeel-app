import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'connector-manual',
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
