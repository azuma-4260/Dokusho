import type { BookDocument } from "../cli/book.d.ts";

type Book = BookDocument["book"];

function isText(value: unknown): value is string {
  return typeof value === "string" && /\S/.test(value);
}

function isBook(value: unknown): value is Book {
  if (!value || typeof value !== "object") return false;
  const book = value as Partial<Book>;
  return isText(book.id) && /^[a-z][a-z0-9_-]{0,63}$/.test(book.id) &&
    typeof book.version === "number" && Number.isSafeInteger(book.version) && book.version > 0 &&
    [book.title, book.author, book.edition, book.overview, book.thesis].every(isText) &&
    Array.isArray(book.categories) && book.categories.length > 0 && book.categories.every(isText) &&
    (book.cover === null || typeof book.cover === "string") && typeof book.fictional === "boolean";
}

function normalize(text: string) {
  return text.normalize("NFKC").toLowerCase();
}

export async function loadShelf(request: typeof fetch = fetch) {
  const response = await request("/api/shelf");
  if (!response.ok) throw new Error("本棚を取得できませんでした");
  const books: unknown = await response.json();
  if (!Array.isArray(books) || !books.every(isBook)) throw new Error("書誌情報が不正です");

  return indexShelf(books);
}

export function indexShelf(books: Book[]) {
  const index = books.map(book => {
    const { title, author, edition, categories, overview, thesis } = book;
    const fields = [title, author, edition, ...categories, overview, thesis].map(normalize);
    return { book, fields };
  });
  return (query: string) => {
    const terms = normalize(query).split(/\s+/).filter(Boolean);
    return index.filter(({ fields }) => terms.every(term => fields.some(field => field.includes(term))))
      .map(({ book }) => book);
  };
}
