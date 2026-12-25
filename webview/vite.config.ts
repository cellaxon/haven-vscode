import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const root = import.meta.dirname

// 사이드바와 상세 패널은 같은 빌드의 두 입력이다(공용 컴포넌트·토큰을 나눈다).
// 확장이 파일 이름으로 찾으므로 해시를 붙이지 않는다.
export default defineConfig({
  root,
  base: './',
  plugins: [react()],
  build: {
    outDir: resolve(root, '../dist/webview'),
    emptyOutDir: true,
    target: 'es2023',
    cssCodeSplit: true,
    rollupOptions: {
      input: {
        sidebar: resolve(root, 'src/sidebar/main.tsx'),
        detail: resolve(root, 'src/detail/main.tsx'),
      },
      output: {
        // 두 화면이 함께 쓰는 것(React, 공용 컴포넌트·토큰 CSS)은 이름이 정해진 한 청크로 모은다.
        // 확장의 HTML이 shared.css를 직접 연결하므로 이름이 바뀌면 안 된다.
        manualChunks: (id) => (id.includes('/src/sidebar/') || id.includes('/src/detail/') ? undefined : 'shared'),
        entryFileNames: '[name].js',
        chunkFileNames: '[name].js',
        assetFileNames: (info) =>
          info.names.some((name) => name.endsWith('.css')) ? '[name].css' : 'assets/[name][extname]',
      },
    },
  },
})
