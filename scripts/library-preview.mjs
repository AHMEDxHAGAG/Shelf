import { readFileSync, writeFileSync } from "node:fs";

// Link preview crawlers read the initial HTML before the SPA starts.
const page = readFileSync("dist/index.html", "utf8");
const title = "Midnight Shelf · Explore a 3D library";
const description = "Browse 800 books across 14 subjects. Take a seat and start reading without an account.";
const image = "https://readonshelf.vercel.app/og-image-1200x630.png";
const preview = page
  .replace(/<title>.*?<\/title>/, `<title>${title}</title>`)
  .replace(/<meta property="og:title"[^>]*>/, `<meta property="og:title" content="${title}" />`)
  .replace(/<meta property="og:description"[^>]*>/, `<meta property="og:description" content="${description}" />`)
  .replace("</head>", `  <meta property="og:url" content="https://readonshelf.vercel.app/library" />
    <meta name="twitter:title" content="${title}" />
    <meta name="twitter:description" content="${description}" />
    <meta name="twitter:image" content="${image}" />
  </head>`);
writeFileSync("dist/library.html", preview);
