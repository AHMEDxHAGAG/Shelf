import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { configDefaults, defineConfig } from "vitest/config";

const referenceDirectories = [
  "beui-bookshelf",
  "vanilla-javascript-and-css-library",
  "3d-book-browsing",
  "3d-book-browsing v2",
];
const referencePaths = referenceDirectories.map((directory) =>
  fileURLToPath(new URL(`./${directory}`, import.meta.url)),
);

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "shelf-license-notices",
      apply: "build",
      generateBundle() {
        const fileName = "THIRD_PARTY_NOTICES.md";
        const source = readFileSync(new URL(fileName, import.meta.url), "utf8");
        this.emitFile({ type: "asset", fileName, source });
      },
    },
  ],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  optimizeDeps: { entries: ["index.html"] },
  server: {
    proxy: { "/api": "http://127.0.0.1:8080" },
    watch: {
      ignored: [
        "**/.vercel/**",
        ...referencePaths.flatMap((path) => [path, `${path}/**`]),
      ],
    },
    fs: {
      deny: [
        ".env",
        ".env.*",
        "*.{crt,pem,key,p12,pfx,cer,der}",
        ".npmrc",
        ".yarnrc.yml",
        "**/.git/**",
        ...referencePaths.map((path) => `${path}/**`),
      ],
    },
  },
  test: {
    environment: "jsdom",
    exclude: [...configDefaults.exclude, ...referenceDirectories.map((path) => `${path}/**`)],
  },
});
