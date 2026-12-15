import type { BookDocument } from "../cli/book.d.ts";
import { notesByTarget } from "./notes.ts";

const sample = "../examples/sample-book.json";
const { default: doc }: { default: BookDocument } = await import(sample, { with: { type: "json" } });
const notes = notesByTarget(doc);
for (const [id, kinds] of Object.entries({ e: "批判,緊張", r2: "批判", g: "緊張", d: "" })) {
  const actual = (notes.get(id) ?? []).map(note => note.kind).join();
  if (actual !== kinds) throw new Error(id + " の指摘が異なります " + actual);
}
