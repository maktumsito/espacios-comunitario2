import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig, type Plugin} from 'vite';

// Resolve by the importing file as well as the specifier: sharedSnapshot and
// authClient import their siblings as './gateway' and './config'. All browser
// consumers must receive the same HTTP adapter and database descriptor.
function browserFirebaseModules(): Plugin {
  const directory = path.resolve(__dirname, 'src/firebase');
  return {
    name: 'browser-firebase-modules',
    enforce: 'pre',
    resolveId(source, importer) {
      if (!importer || !source.startsWith('.')) return null;
      const resolved = path.resolve(path.dirname(importer.split('?')[0]), source);
      for (const name of ['gateway', 'config']) {
        const target = path.join(directory, name);
        if (resolved === target || resolved === `${target}.ts`) {
          return path.join(directory, `${name}.browser.ts`);
        }
      }
      return null;
    },
  };
}

export default defineConfig(() => {
  return {
    plugins: [browserFirebaseModules(), react(), tailwindcss()],
    resolve: {
      alias: [
        { find: '@', replacement: path.resolve(__dirname, '.') },
      ],
    },
    build: {
      chunkSizeWarningLimit: 500,
      rollupOptions: {
        output: {
          onlyExplicitManualChunks: true,
          manualChunks(id) {
            const normalizedId = id.replace(/\\/g, '/');
            if (normalizedId.includes('node_modules/react/') || normalizedId.includes('node_modules/react-dom/') || normalizedId.includes('node_modules/scheduler/')) {
              return 'vendor-react';
            }
            if (normalizedId.includes('node_modules/@firebase/firestore') || normalizedId.includes('node_modules/firebase/firestore')) {
              return 'vendor-firebase-firestore';
            }
            if (normalizedId.includes('node_modules/firebase') || normalizedId.includes('node_modules/@firebase')) {
              return 'vendor-firebase-core';
            }
            if (normalizedId.includes('node_modules/d3') || normalizedId.includes('node_modules/d3-')) {
              return 'vendor-d3';
            }
            if (normalizedId.includes('node_modules/jspdf') || normalizedId.includes('node_modules/jspdf-autotable')) {
              return 'vendor-pdf';
            }
            if (normalizedId.includes('node_modules/sonner')) return 'vendor-feedback';
            if (normalizedId.includes('node_modules/lucide-react')) {
              return 'vendor-lucide';
            }
            if (normalizedId.includes('node_modules/date-fns')) {
              return 'vendor-date-fns';
            }
            if (normalizedId.includes('node_modules/zod') || normalizedId.includes('node_modules/fuse.js') || normalizedId.includes('node_modules/@tanstack/react-virtual')) {
              return 'vendor-helpers';
            }
            if (normalizedId.includes('src/components/ReservationModal') || normalizedId.includes('src/components/ReservationStep')) {
              return 'chunk-reservation-modal';
            }
            if (normalizedId.includes('src/components/ReservationDetailModal')) {
              return 'chunk-detail-modal';
            }
            if (normalizedId.includes('src/components/GlobalCommandPalette')) {
              return 'chunk-command-palette';
            }
            if (normalizedId.includes('src/components/AdminView')) {
              return 'chunk-admin';
            }
            if (normalizedId.includes('src/components/AnalyticsView')) {
              return 'chunk-analytics';
            }
            if (normalizedId.includes('src/components/D3AnalyticsCharts')) {
              return 'chunk-d3-analytics';
            }
          },
        },
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modifyâfile watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
