import { defineConfig } from "vitest/config";

// Separate from vite.config.ts, whose root is the browser shell.
export default defineConfig({ test: { root: ".", include: ["test/**/*.test.{ts,tsx}"], testTimeout: 30_000, hookTimeout: 30_000 } });
