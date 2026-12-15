const limit = 64 * 1024 * 1024;
const chunkSize = 256 * 1024;

function boundedBytes(stream: ReadableStream<Uint8Array>, maximum: number) {
  let total = 0;
  const bounded = stream.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(bytes, controller) {
      total += bytes.length;
      if (total > maximum) throw new Error("書籍のサイズが上限を超えました");
      controller.enqueue(bytes);
    },
  }));
  return new Response(bounded).arrayBuffer();
}

export async function loadEdition(id: string, version: number, request: typeof fetch = fetch) {
  const base = "/api/books/" + encodeURIComponent(id) + "/versions/" + version;
  const response = await request(base + "/manifest");
  if (!response.ok) throw new Error("版の情報を取得できませんでした");
  const {compressedBytes, parts, digest} = await response.json();
  if (!Number.isSafeInteger(compressedBytes) || compressedBytes < 1 || compressedBytes > limit ||
      parts !== Math.ceil(compressedBytes / chunkSize) || !/^[a-f0-9]{64}$/.test(digest)) {
    throw new Error("版の情報が不正です");
  }

  const chunks: ArrayBuffer[] = [];
  for (let i = 0; i < parts; i++) {
    const part = await request(base + "/chunks/" + i);
    if (!part.ok || !part.body) throw new Error("書籍の一部を取得できませんでした");
    const expected = Math.min(chunkSize, compressedBytes - i * chunkSize);
    const chunk = await boundedBytes(part.body, expected);
    if (chunk.byteLength !== expected) throw new Error("書籍のサイズが一致しません");
    chunks.push(chunk);
  }

  const stream = new Blob(chunks).stream().pipeThrough(new DecompressionStream("gzip"));
  const bytes = await boundedBytes(stream, limit);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const hex = Array.from(hash, b => b.toString(16).padStart(2, "0")).join("");
  if (hex !== digest) throw new Error("書籍のハッシュが一致しません");
  const doc = JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(bytes));
  if (doc.book.id !== id || doc.book.version !== version) throw new Error("指定した版と異なります");
  return doc;
}
