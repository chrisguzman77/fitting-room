import { defineConfig } from 'vitest/config'

// Worker tests run in Node with fake Cloudflare bindings, so the app's Vite plugins aren't loaded here.
// Front-end tests cover plain functions only, so they run in Node too.
export default defineConfig({
  test: {
    include: ['worker/**/*.test.ts', 'src/**/*.test.js'],
    environment: 'node',
  },
})
