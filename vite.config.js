import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

function emitPrecacheManifest() {
  return {
    name: 'emit-precache-manifest',
    apply: 'build',
    generateBundle(_options, bundle) {
      const assets = Object.keys(bundle)
        .filter((file) => /\.(js|css)$/.test(file))
        .map((file) => `/${file}`);
      this.emitFile({
        type: 'asset',
        fileName: 'precache-manifest.json',
        source: JSON.stringify(assets),
      });
    },
  };
}

// New Taipei City open-data API has no CORS headers.
// Proxy dev requests through Vite so the browser can fetch it.
// Production deployments on Vercel use the equivalent rewrites in vercel.json.
export default defineConfig({
  plugins: [react(), emitPrecacheManifest()],
  server: {
    proxy: {
      '/api/ntpc': {
        target: 'https://data.ntpc.gov.tw',
        changeOrigin: true,
        secure: true,
        rewrite: (path) => path.replace(/^\/api\/ntpc/, ''),
      },
      '/api/taipei': {
        target: 'https://data.taipei',
        changeOrigin: true,
        secure: true,
        rewrite: (path) => path.replace(/^\/api\/taipei/, ''),
      },
      '/api/geocode': {
        target: 'https://nominatim.openstreetmap.org',
        changeOrigin: true,
        secure: true,
        rewrite: (path) => path.replace(/^\/api\/geocode/, ''),
        headers: {
          // Nominatim policy requires identifying User-Agent
          'User-Agent': 'tw-truck-map-dev/1.0',
        },
      },
    },
  },
})
