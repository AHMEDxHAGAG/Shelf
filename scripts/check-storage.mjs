import { renderBrowser } from "../tests/browser-utils.mjs";
import { readFileSync } from "node:fs";

// Never log signed URLs or send storage credentials to Chromium.
const input = JSON.parse(readFileSync(0, "utf8"));
const origin = "https://readonshelf.vercel.app";
try {
  await renderBrowser({
    url: origin + "/licenses.txt",
    async onNavigate(send) {
      for (let i = 0; i < 100; i++) {
        const ready = await send("Runtime.evaluate", {
          expression:
            'location.href === "https://readonshelf.vercel.app/licenses.txt" && document.readyState === "complete"',
        });
        if (ready.result.value) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const result = await send("Runtime.evaluate", {
        expression:
          "(" + upload.toString() + ")(" + JSON.stringify(input) + ")",
        awaitPromise: true,
        returnByValue: true,
      });
      if (result.result.value !== true) throw new Error();
    },
  });
} catch {
  process.exitCode = 1;
}

async function upload({ url, required_headers, payload }) {
  if (
    location.href !== "https://readonshelf.vercel.app/licenses.txt" ||
    document.contentType !== "text/plain"
  )
    return false;
  const headers = new Headers({ "Content-Type": "application/pdf" });
  for (const [k, v] of Object.entries(required_headers)) {
    if (!/^(content-length|host)$/i.test(k)) headers.set(k, v[0]);
  }
  const res = await fetch(url, {
    method: "PUT",
    headers,
    body: payload,
    credentials: "omit",
    redirect: "error",
  });
  document.body.id = "browser-result";
  return res.ok && Boolean(res.headers.get("ETag"));
}
