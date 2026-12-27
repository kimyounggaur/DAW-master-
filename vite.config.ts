import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

const repoName = process.env.GITHUB_REPOSITORY?.split("/").pop() ?? "DAW-master-";

export default defineConfig(({ command }) => ({
  base: command === "build" && !process.env.VERCEL ? `/${repoName}/` : "/",
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
    },
  },
  server: {
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    },
  },
  worker: {
    format: "es",
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          "react-vendor": ["react", "react-dom", "react-dom/client"],
          "state-vendor": ["zustand", "immer"],
          "archive-vendor": ["fflate"],
          "icon-vendor": ["lucide-react"],
        },
      },
    },
  },
}));
