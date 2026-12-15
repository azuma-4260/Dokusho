import type { BookDocument } from "../cli/book.d.ts";

export function notesByTarget(doc: BookDocument) {
  const notes = new Map<string, BookDocument["issues"]>();
  for (const issue of doc.issues) {
    for (const id of issue.targets) {
      const entries = notes.get(id) ?? [];
      entries.push(issue);
      notes.set(id, entries);
    }
  }
  return notes;
}
