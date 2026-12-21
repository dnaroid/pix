import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { sandboxEngines } from "./sandbox-engines.vite.ts";

export default defineConfig({
  plugins: [tailwindcss(), svelte(), sandboxEngines()],
  clearScreen: false,
  server: {
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  test: {
    alias: { "vitest-environment-client-runes": fileURLToPath(new URL("./src/app/client-runes-environment.ts", import.meta.url)) },
    include: ["src/**/*.test.ts"],
  },
});
