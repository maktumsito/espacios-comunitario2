import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  return {
    plugins: [react(), tailwindcss()],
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
            if (normalizedId.includes('node_modules/read-excel-file')) {
              return 'vendor-excel';
            }
            if (normalizedId.includes('node_modules/sonner')) return 'vendor-feedback';
            if (normalizedId.includes('node_modules/motion') || normalizedId.includes('node_modules/framer-motion')) {
              return 'vendor-motion';
            }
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
            if (normalizedId.includes('src/components/GmailDispatchModal')) {
              return 'chunk-gmail-dispatch';
            }
            if (normalizedId.includes('src/components/ImportExportModal')) {
              return 'chunk-import-export';
            }
            if (normalizedId.includes('src/components/PrintScheduleModal')) {
              return 'chunk-print-schedule';
            }
            if (normalizedId.includes('src/components/ConflictResolutionModal')) {
              return 'chunk-conflicts';
            }
            if (normalizedId.includes('src/components/AdminRecurringView')) {
              return 'chunk-admin-recurring';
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
