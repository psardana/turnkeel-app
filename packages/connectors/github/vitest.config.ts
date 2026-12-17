import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'connector-github',
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
