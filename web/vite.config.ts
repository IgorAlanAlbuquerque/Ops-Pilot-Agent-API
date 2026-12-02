import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'
import { resolvePagesBasePath } from './src/config/pages-base.ts'

// https://vite.dev/config/
export default defineConfig({
  base: resolvePagesBasePath(
    process.env.GITHUB_ACTIONS === 'true',
    process.env.GITHUB_REPOSITORY,
  ),
  plugins: [react()],
  test: {
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
  },
})
