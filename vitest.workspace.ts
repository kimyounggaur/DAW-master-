import path from "node:path";
import { defineWorkspace } from "vitest/config";

const alias = { "@": path.resolve(__dirname, "src") };

export default defineWorkspace([
  {
    resolve: { alias },
    test: {
      name: "unit",
      environment: "node",
      include: ["tests/unit/**/*.test.ts"],
    },
  },
  {
    resolve: { alias },
    test: {
      name: "dom",
      environment: "happy-dom",
      include: ["tests/dom/**/*.test.{ts,tsx}"],
    },
  },
]);
