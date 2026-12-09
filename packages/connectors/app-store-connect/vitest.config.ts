import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'connector-app-store-connect',
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
