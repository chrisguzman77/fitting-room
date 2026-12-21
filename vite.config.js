
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { cloudflare } from '@cloudflare/vite-plugin'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [
    react(),
    cloudflare(),
    VitePWA({
      registerType: 'autoUpdate',
      // The Worker answers /api/*, so the service worker must never serve the app page there.
      workbox: {
        navigateFallbackDenylist: [/^\/api\//],
        // Precache the fonts so they work offline (woff2 is not in the default pattern).
        // The manifest icons are added by the plugin already, so the rest of the art stays out.
        globPatterns: ['**/*.{js,css,html,woff2}'],
      },
      manifest: {
        name: 'The Fitting Room',
        short_name: 'Fitting Room',
        description: 'Your closet. Your forecast. Your aesthetic.',
        theme_color: '#f6dce8',
        background_color: '#fff8fb',
        display: 'standalone',
        start_url: '/',
        

icons: [
  // Custom pixel-art cat mascot for The Fitting Room.
  {
    src: '/pwa-192x192.png',
    sizes: '192x192',
    type: 'image/png',
    purpose: 'any'
  },
  {
    src: '/pwa-512x512.png',
    sizes: '512x512',
    type: 'image/png',
    purpose: 'any'
  }
]


      }
    })
  ]
})
