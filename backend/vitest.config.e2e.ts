import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    exclude: ['**/*-postgresql.e2e-spec.ts', '**/node_modules/**', '**/dist/**'],
  },
});
