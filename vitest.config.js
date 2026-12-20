import { defineConfig } from 'vitest/config'

// Worker tests run in Node with fake Cloudflare bindings, so the app's Vite plugins aren't loaded here.
export default defineConfig({
  test: {
    include: ['worker/**/*.test.ts'],
    environment: 'node',
  },
})
