import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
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
      // Apply strict public-only CSP on the built classics.html without blocking Vite dev HMR.
      name: "public-library-csp",
      apply: "build",
      transformIndexHtml: {
        order: "post",
        handler(html, ctx) {
          if (!ctx.filename.endsWith("classics.html")) return html;
          const csp = [
            "default-src 'none'",
            "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
            "font-src 'self' https://fonts.gstatic.com blob: data:",
            "img-src 'self' data: blob: https://raw.githubusercontent.com",
            "script-src 'self' 'wasm-unsafe-eval'",
            "worker-src 'self' blob:",
            "connect-src 'self' blob: https://raw.githubusercontent.com https://media.githubusercontent.com https://assets.openstax.org https://leanprover-community.github.io",
            "base-uri 'none'",
            "form-action 'none'",
          ].join("; ");
          return html.replace(
            '<meta name="referrer" content="no-referrer" />',
            `<meta name="referrer" content="no-referrer" />\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />`,
          );
        },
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
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        classics: fileURLToPath(new URL("./classics.html", import.meta.url)),
      },
      output: {
        codeSplitting: {
          groups: [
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
  optimizeDeps: { entries: ["index.html", "classics.html"] },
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
