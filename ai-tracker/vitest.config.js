import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/wire/**/*.test.js"],
    environment: "node",
  },
});
