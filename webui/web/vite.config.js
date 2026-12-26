import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import ui from "@nuxt/ui/vite";
import { uiTheme } from "./src/theme/ui.js";

export default defineConfig({
  plugins: [
    vue(),
    ui({
      ui: uiTheme,
      // store/theme.js owns light/dark (it also drives data-theme, which the
      // tokens key on), so Nuxt UI's own color-mode storage stays off.
      colorMode: false,
      // JS project: no .d.ts output to maintain.
      dts: false,
      // Every lucide icon named in the source is bundled at build time. The CSP
      // (server.mjs) allows no third-party host, and an air-gapped install
      // could not reach the Iconify API anyway.
      icon: { clientBundle: { scan: { globInclude: ["src/**/*.{vue,js}"], globExclude: ["src/tests/**"] } } },
      theme: { colors: ["primary", "secondary", "success", "info", "warning", "error"] },
      experimental: { componentDetection: true },
    }),
  ],
  server: {
    port: 5274,
    proxy: {
      "/api": { target: "http://127.0.0.1:4200", changeOrigin: true },
      "/agui": { target: "http://127.0.0.1:4200", changeOrigin: true },
      "/audit/stream": { target: "http://127.0.0.1:4200", changeOrigin: true },
      "/runtime-config.js": { target: "http://127.0.0.1:4200", changeOrigin: true },
    },
  },
  build: { outDir: "dist", emptyOutDir: true },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/tests/setup.js"],
  },
});
