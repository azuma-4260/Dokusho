import type { BookDocument } from "../cli/book.d.ts";
import { connections } from "./reading.ts";

const sample = "../examples/sample-book.json";
const { default: doc }: { default: BookDocument } = await import(sample, { with: { type: "json" } });

const shared = connections(doc, "i");
if (shared.upper.join() !== "b,c") {
  throw new Error("共有命題 i から上位の b と c の両方に戻れません");
}
if (shared.premises.join() !== "h" || shared.conclusions.join() !== "j,m") {
  throw new Error("共有命題 i から前提 h または結論 j、m に進めません");
}
if (connections(doc, "h").conclusions.join() !== "i" ||
    shared.conclusions.some(id => !connections(doc, id).premises.includes("i"))) {
  throw new Error("前提や結論から共有命題 i に戻れません");
}
