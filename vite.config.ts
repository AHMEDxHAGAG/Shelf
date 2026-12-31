import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { configDefaults, defineConfig } from "vitest/config";

const referenceDirectories = [
  "folio",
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
      name: "shelf-offline-shell",
      apply: "build",
      writeBundle(options, bundle) {
        const root = options.dir ?? "dist";
        // The API embeds the same catalog as the browser. Ship only the JSON.
        const goSource = join(root, "midnight.go");
        if (existsSync(goSource)) unlinkSync(goSource);
        const assets = new Set(["index.html", "manifest.webmanifest", "icon-192.png", "icon-512.png", "icon.svg"]);
        const include = (name: string) => {
          if (assets.has(name)) return;
          const asset = bundle[name];
          if (!asset) return;
          assets.add(name);
          if (asset.type === "chunk") asset.imports.forEach(include);
        };
        // Keep the navigation fallback available without installing the entire reader.
        for (const [name, asset] of Object.entries(bundle)) {
          if ((asset.type === "chunk" && asset.isEntry) || /^assets\/index-.*\.css$/.test(name)) include(name);
        }
        const core = [...assets].map(name => "/" + name);
        for (const name of Object.keys(bundle)) {
          if (
              /^assets\/(PrivatePdfReaderModal|FolioBookView|privateEpub|BoardEditor|pdf\.|index-)/.test(name) ||
              /^assets\/(roundRect-|file-open-|file-save-|directory-open-|vendor-excalidraw-)/.test(name) ||
              name.endsWith(".woff2") || name.startsWith("pdfjs/")) include(name);
        }
        for (const file of readdirSync(join(root, "folio"), { recursive: true })) {
          const name = join("folio", String(file));
          if (statSync(join(root, name)).isFile()) assets.add(name);
        }
        const worker = readFileSync(new URL("scripts/offline-worker.js", import.meta.url), "utf8");
        const version = createHash("sha256").update(worker).update(JSON.stringify(core));
        const paths = [...assets].sort().map(name => {
          version.update(name).update(readFileSync(join(root, name)));
          return "/" + name.replaceAll("\\", "/");
        });
        const cache = "shelf-shell-" + version.digest("hex").slice(0, 16);
        writeFileSync(join(root, "sw.js"),
          `const CACHE = ${JSON.stringify(cache)}, CORE = ${JSON.stringify(core)}, SHELL = ${JSON.stringify(paths)};\n` + worker);
      },
    },
    {
      name: "shelf-license-notices",
      apply: "build",
      generateBundle() {
        const fileName = "THIRD_PARTY_NOTICES.md";
        const source = readFileSync(new URL(fileName, import.meta.url), "utf8");
        this.emitFile({ type: "asset", fileName, source });
      },
    },
    {
      name: "shelf-excalidraw-assets",
      configureServer(server) {
        const root = fileURLToPath(
          new URL("./node_modules/@excalidraw/excalidraw/dist/prod/fonts", import.meta.url),
        );
        server.middlewares.use("/excalidraw/fonts", (req, res, next) => {
          const rawPath = (req.url ?? "").split("?")[0] ?? "";
          if (!/^\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(rawPath)) {
            next();
            return;
          }
          const target = join(root, rawPath.slice(1));
          if (!existsSync(target) || !statSync(target).isFile()) {
            next();
            return;
          }
          if (target.endsWith(".woff2")) res.setHeader("Content-Type", "font/woff2");
          else if (target.endsWith(".css")) res.setHeader("Content-Type", "text/css");
          else res.setHeader("Content-Type", "application/octet-stream");
          res.end(readFileSync(target));
        });
      },
      generateBundle() {
        const root = fileURLToPath(
          new URL("./node_modules/@excalidraw/excalidraw/dist/prod/fonts", import.meta.url),
        );
        if (!existsSync(root)) return;
        for (const family of readdirSync(root)) {
          // Skip the 12+ MB CJK font bundle so deploys stay compact.
          if (family === "Xiaolai") continue;
          const familyDir = join(root, family);
          if (!statSync(familyDir).isDirectory()) continue;
          for (const entry of readdirSync(familyDir)) {
            const fullPath = join(familyDir, entry);
            if (!statSync(fullPath).isFile()) continue;
            this.emitFile({
              type: "asset",
              fileName: `excalidraw/fonts/${family}/${entry}`,
              source: readFileSync(fullPath),
            });
          }
        }
      },
    },
    {
      name: "shelf-pdfjs-assets",
      configureServer(server) {
        const root = fileURLToPath(new URL("./node_modules/pdfjs-dist", import.meta.url));
        server.middlewares.use("/pdfjs", (req, res, next) => {
          const rawPath = (req.url ?? "").split("?")[0] ?? "";
          if (!/^\/(cmaps|standard_fonts|wasm)\/[A-Za-z0-9._-]+$/.test(rawPath)) {
            next();
            return;
          }
          const target = join(root, rawPath.slice(1));
          if (!existsSync(target) || !statSync(target).isFile()) {
            next();
            return;
          }
          if (target.endsWith(".wasm")) res.setHeader("Content-Type", "application/wasm");
          else if (target.endsWith(".mjs") || target.endsWith(".js")) res.setHeader("Content-Type", "application/javascript");
          else res.setHeader("Content-Type", "application/octet-stream");
          res.end(readFileSync(target));
        });
      },
      generateBundle() {
        const root = fileURLToPath(new URL("./node_modules/pdfjs-dist", import.meta.url));
        for (const dir of ["cmaps", "standard_fonts", "wasm"]) {
          const fullDir = join(root, dir);
          if (!existsSync(fullDir)) continue;
          for (const entry of readdirSync(fullDir)) {
            const fullPath = join(fullDir, entry);
            if (!statSync(fullPath).isFile()) continue;
            this.emitFile({
              type: "asset",
              fileName: `pdfjs/${dir}/${entry}`,
              source: readFileSync(fullPath),
            });
          }
        }
      },
    },
  ],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            // Shared dynamic imports must not pull the whiteboard into the entry chunk.
            { name: "preload-helper", test: /preload-helper/, priority: 60 },
            { name: "vendor-react", test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 30 },
            { name: "vendor-ui", test: /node_modules[\\/](lucide-react|motion|framer-motion)[\\/]/, priority: 25 },
            { name: "vendor-three-core", test: /node_modules[\\/]three[\\/]build[\\/]three\.core\.js/, priority: 24 },
            { name: "vendor-three-addons", test: /node_modules[\\/]three[\\/]examples[\\/]/, priority: 23 },
            { name: "vendor-three", test: /node_modules[\\/]three[\\/]/, priority: 20 },
            { name: "vendor-pdfjs", test: /node_modules[\\/]pdfjs-dist[\\/]/, priority: 20 },
            { name: "vendor-excalidraw", test: /node_modules[\\/](@excalidraw|roughjs|perfect-freehand)[\\/]/, priority: 20 },
          ],
        },
      },
    },
  },
  optimizeDeps: { entries: ["index.html"] },
  preview: {
    proxy: { "/api": "http://127.0.0.1:8080" },
  },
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
    testTimeout: 25_000,
    exclude: [...configDefaults.exclude, ...referenceDirectories.map((path) => `${path}/**`)],
  },
});
