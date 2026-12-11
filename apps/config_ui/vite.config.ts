import { defineConfig } from "vite";
import type { PluginOption } from "vite";
import preact from "@preact/preset-vite";

/**
 * `vite build` writes the page to <repo>/dist/ui/: index.html, one hashed JS file and one hashed CSS file
 * (ADR-0007 §15). `--mode mock` (dev:mock, preview:mock) adds the contract mock server; it runs in Vite's Node
 * process only and never enters the bundle.
 */
export default defineConfig(async ({ mode }) => {
  const plugins: PluginOption[] = [preact()];
  if (mode === "mock") {
    const { configUiMockPlugin } = await import("./tests/support/config_ui_api_fake.ts");
    plugins.push(configUiMockPlugin());
  }
  return {
    plugins,
    base: "/",
    build: {
      outDir: "../../dist/ui",
      emptyOutDir: true,
      assetsDir: "assets",
      cssCodeSplit: false,
      modulePreload: { polyfill: false },
      sourcemap: false,
      target: "es2022",
    },
    server: { host: "127.0.0.1", port: 5173, strictPort: false },
    preview: { host: "127.0.0.1", port: 4173, strictPort: false },
  };
});
