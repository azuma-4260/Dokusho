import { loadEdition } from "./edition.ts";

const doc = {book: {id: "choice", version: 2, title: "架空の本"}};
const bytes = new TextEncoder().encode(JSON.stringify(doc));
const compressed = await new Response(new Blob([bytes]).stream()
  .pipeThrough(new CompressionStream("gzip"))).arrayBuffer();
const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
const digest = Array.from(hash, b => b.toString(16).padStart(2, "0")).join("");
const manifest = {compressedBytes: compressed.byteLength, parts: 1, digest};

function read(info = manifest, chunk = new Response(compressed), version = 2) {
  return loadEdition("choice", version, async url => {
    const root = "/api/books/choice/versions/" + version;
    if (url === root + "/manifest") return Response.json(info);
    if (url === root + "/chunks/0") return chunk;
    throw new Error("要求先が違います");
  });
}

if (JSON.stringify(await read()) !== JSON.stringify(doc)) throw new Error("選んだ版と異なります");

async function rejectInvalid(result: Promise<unknown>) {
  try {
    await result;
  } catch {
    return;
  }
  throw new Error("不正な版を受け入れました");
}

await rejectInvalid(read({...manifest, digest: "0".repeat(64)}));
await rejectInvalid(read({...manifest, compressedBytes: compressed.byteLength + 1}));
await rejectInvalid(read({...manifest, compressedBytes: 64 * 1024 * 1024 + 1, parts: 257}));
await rejectInvalid(read({...manifest, parts: 2}));
await rejectInvalid(read(manifest, new Response(null, {status: 404})));
await rejectInvalid(read(manifest, new Response(compressed), 1));
