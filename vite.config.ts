import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'
import fs from 'fs'

// ビルド時に src/version.ts から dist/version.json を自動生成するプラグイン
function emitVersionJsonPlugin(): Plugin {
  return {
    name: 'emit-version-json',
    generateBundle() {
      const versionFile = fs.readFileSync(path.resolve(__dirname, 'src/version.ts'), 'utf-8')
      const version = versionFile.match(/APP_VERSION\s*=\s*'([^']+)'/)?.[1] ?? 'v0.0.0'
      const buildDate = versionFile.match(/APP_BUILD_DATE\s*=\s*'([^']+)'/)?.[1] ?? ''
      const description = versionFile.match(/APP_DESCRIPTION\s*=\s*'([^']+)'/)?.[1] ?? ''

      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: JSON.stringify({ version, buildDate, description }, null, 2),
      })
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), emitVersionJsonPlugin()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
})
