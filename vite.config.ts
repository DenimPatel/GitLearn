import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  base: '/GitLearn/',
  build: {
    rollupOptions: {
      output: {
        manualChunks: { react: ['react', 'react-dom'] },
      },
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    globals: true,
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'html'],
      reportsDirectory: 'coverage',
      exclude: ['src/**/__tests__/**', 'src/**/*.test.*', 'src/main.tsx', 'src/vite-env.d.ts'],
      // IMP-246: at/below the documented baselines (BASELINE_TESTS.md:
      // 73.79% statements/lines, 78.49% branches, 81.38% functions) so
      // `npm run coverage` fails on regression. Measured 2026-12-09 after
      // the persistence tests: 86.74 / 86.74 / 82.15 / 81.14.
      thresholds: { statements: 73, lines: 73, branches: 77, functions: 79 },
    },
  },
});
