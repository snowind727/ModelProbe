import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, normalizePath } from "vite";

const root = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(root, "..");
const sharedRoot = path.join(repoRoot, "shared");
const middleware = process.env.VITE_MIDDLEWARE === "1";
const fs = {
  strict: true,
  allow: [root, sharedRoot, path.join(repoRoot, "node_modules")],
  deny: [
    ".env",
    ".env.*",
    "*.{crt,pem}",
    "**/.git/**",
    ...["server", "data", "cases", "scripts"].map((dir) => `${normalizePath(path.join(repoRoot, dir))}/**`),
  ],
};

export default defineConfig({
  base: "./",
  plugins: [react()],
  resolve: {
    alias: {
      "@shared": sharedRoot,
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return;
          if (id.includes("/react/") || id.includes("/react-dom/") || id.includes("/scheduler/")) {
            return "react-vendor";
          }
          if (
            id.includes("react-markdown") ||
            id.includes("remark-") ||
            id.includes("micromark") ||
            id.includes("mdast") ||
            id.includes("hast") ||
            id.includes("unist") ||
            id.includes("vfile") ||
            id.includes("property-information")
          ) {
            return "markdown-vendor";
          }
          if (id.includes("lucide-react") || id.includes("html-to-image")) {
            return "ui-vendor";
          }
        },
      },
    },
  },
  server: middleware
    ? {
        middlewareMode: true,
        fs,
      }
    : {
        port: 5173,
        strictPort: true,
        fs,
        proxy: {
          "/api": {
            target: "http://127.0.0.1:3456",
            changeOrigin: true,
            timeout: 0,
            proxyTimeout: 0,
            configure: (proxy) => {
              proxy.on("proxyRes", (proxyRes) => {
                const contentType = String(proxyRes.headers["content-type"] ?? "");
                if (contentType.includes("text/event-stream")) {
                  proxyRes.headers["cache-control"] = "no-cache, no-transform";
                  proxyRes.headers["x-accel-buffering"] = "no";
                  proxyRes.headers["connection"] = "keep-alive";
                }
              });
            },
          },
        },
      },
});
