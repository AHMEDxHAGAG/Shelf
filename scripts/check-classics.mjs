// Optional network audit for releases. Run with node scripts/check-classics.mjs.
// No book files, cookies or tokens are read or written.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const books = JSON.parse(await readFile(new URL("../public/classics.json", import.meta.url)));
const queue = [...books];
async function probe(url, range) {
  const response = await fetch(url, {
    redirect: "error", signal: AbortSignal.timeout(30000),
    headers: { Origin: "https://shelf-blush-tau.vercel.app", ...(range && { Range: "bytes=" + range }) },
  });
  assert.equal(response.status, range ? 206 : 200);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  return response;
}
async function audit(book) {
  const source = new URL(book.source);
  if (book.format === "pdf") {
    assert.ok(["assets.openstax.org", "leanprover-community.github.io", "media.githubusercontent.com"].includes(source.hostname));
    const first = await probe(source, "0-1023");
    assert.ok((await first.text()).startsWith("%PDF-"));
    assert.ok(first.headers.get("content-range").endsWith("/" + book.size));
    const last = await probe(source, (book.size - 1024) + "-" + (book.size - 1));
    assert.match(await last.text(), /%%EOF/);
  } else {
    assert.equal(source.hostname, "raw.githubusercontent.com");
    const metadata = await (await probe(book.evidence)).text();
    assert.match(metadata, /United States public domain/);
    assert.match(metadata, /CC0 1.0/);
    for (const chapter of book.chapters) assert.ok(metadata.includes('href="text/' + chapter + '.xhtml"'));
    assert.match(await (await probe(source,"0-1023")).text(), /<html/);
    const content = await (await probe(source)).text();
    assert.ok(content.replace(/<[^>]*>/g, "").trim().length > 900);
  }
}
let failures = 0;
async function worker() {
  while (queue.length) {
    const book = queue.shift();
    try { await audit(book); }
    catch (error) {
      failures++;
      console.error(book.title, error.message);
    }
  }
}
await Promise.all(Array.from({length:3}, worker));
console.log(books.length - failures, "passed,", failures, "failed");
if (failures) process.exitCode = 1;
