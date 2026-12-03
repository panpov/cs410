import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/wire/**/*.test.js", "tests/functions/**/*.test.js", "tests/share/**/*.test.js"],
    environment: "node",
  },
});
