import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// 網頁跑在 4310；/api 開頭的請求轉給後端（4311）
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 4310,
    strictPort: true,
    proxy: { '/api': 'http://127.0.0.1:4311' },
  },
});
