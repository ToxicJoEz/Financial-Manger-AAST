import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5175,
    // Lets a temporary Cloudflare tunnel (https://….trycloudflare.com) open the local app on a phone.
    allowedHosts: ['.trycloudflare.com'],
    proxy: { '/api': { target: 'http://localhost:5000', changeOrigin: true } },
  },
  // phone_preview.bat: the built app on port 4175, reached from a phone through a Cloudflare tunnel.
  preview: {
    port: 4175,
    allowedHosts: ['.trycloudflare.com'],
    proxy: { '/api': { target: 'http://localhost:5000', changeOrigin: true } },
  },
})
