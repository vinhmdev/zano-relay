import { defineConfig } from "vitest/config";
import preact from "@preact/preset-vite";

export default defineConfig({
  plugins: [preact({ prefreshEnabled: false, devToolsEnabled: false })],
  test: {
    environment: "jsdom",
    include: ["tests/**/*_test.ts", "tests/**/*_test.tsx"],
    restoreMocks: true,
    css: false,
  },
});
