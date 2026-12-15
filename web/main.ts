import { loadShelf } from "./shelf.ts";
import { loadEdition } from "./edition.ts";
import type { BookDocument } from "../cli/book.d.ts";

type Book = BookDocument["book"];
const query = document.querySelector<HTMLInputElement>("#query")!;
const status = document.querySelector("#status")!;
const retry = document.querySelector<HTMLButtonElement>("#retry")!;
const books = document.querySelector("#books")!;
const dialog = document.querySelector("dialog")!;
const detail = document.querySelector("#detail")!;

function element(tag: string, text: string) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

async function openBook(book: Book) {
  document.querySelector("#title")!.textContent = book.title;
  const content = document.createElement("div");
  content.textContent = "読み込み中…";
  detail.replaceChildren(content);
  dialog.showModal();
  try {
    const edition = await loadEdition(book.id, book.version);
    content.replaceChildren(
      element("p", book.author + " ／ " + book.edition),
      element("p", edition.book.overview),
      element("h3", "中心命題"),
      element("p", edition.book.thesis),
    );
  } catch {
    content.textContent = "この版を読み込めませんでした。閉じてもう一度お試しください。";
  }
}

function cover(book: Book) {
  const button = document.createElement("button");
  button.append(element("small", book.categories.join(" ・ ")),
    element("strong", book.title), element("span", book.author), element("small", book.edition));
  if (book.cover) {
    const image = new Image();
    image.alt = "";
    image.onload = () => button.append(image);
    image.src = "/api/covers?key=" + encodeURIComponent(book.cover);
  }
  button.onclick = () => openBook(book);
  return button;
}

async function start() {
  retry.hidden = true;
  status.textContent = "読み込み中…";
  try {
    const search = await loadShelf();
    const covers = new Map(search("").map(book => [book, cover(book)]));
    const render = () => {
      const results = search(query.value);
      status.textContent = results.length + "冊";
      books.replaceChildren(...results.map(book => covers.get(book)!));
    };
    query.disabled = false;
    query.oninput = render;
    render();
  } catch {
    status.textContent = "本棚を読み込めませんでした。";
    retry.hidden = false;
  }
}

retry.onclick = start;
void start();
