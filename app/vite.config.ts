import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    modulePreload: false,
    chunkSizeWarningLimit: 5000,
    rollupOptions: {
      onwarn(warning, warn) {
        if (
          warning.code === 'PLUGIN_WARNING' &&
          typeof warning.message === 'string' &&
          warning.message.includes('dynamic import will not move module into another chunk')
        ) {
          return
        }
        warn(warning)
      }
    }
  },
  server: {
    port: 5173,
    watch: {
      ignored: [
        '**/_archive/**',
        '**/.archive/**',
        '**/src-tauri/target/**',
        '**/runtime/**',
        '**/dev_logs/**'
      ]
    }
  },
  optimizeDeps: {
    exclude: ['node-fetch'] // Just in case
  }
})



