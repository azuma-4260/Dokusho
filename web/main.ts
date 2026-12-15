import { reader } from "./reader.ts";
import { inferences } from "./inferences.ts";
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

const origins = {
  explicit: "著者の明示",
  paraphrase: "言い換え",
  synthesis: "統合",
  implicit: "AIが補った暗黙の前提",
  interpretation: "AI独自の解釈",
};

function inferenceView({ edge, parents, target, sources, joint }: ReturnType<typeof inferences>[number]) {
  const row = element("details", "");
  row.className = "inference";
  const summary = element("summary", "");
  const premises = element("span", "");
  premises.className = joint ? "joint" : "single";
  const arrow = element("span", edge.kind);
  arrow.className = "arrow";
  if (joint) arrow.prepend(element("b", "AND"));
  arrow.append(element("small", origins[edge.origin]));

  function claim(node: typeof target) {
    const label = element("span", node.title);
    if (node.origin === "implicit" || node.origin === "interpretation") {
      label.append(element("small", origins[node.origin]));
    }
    return label;
  }

  premises.append(...parents.map(claim));
  summary.append(premises, arrow, claim(target));
  row.append(summary, element("h4", "接続理由"), element("p", edge.reason), element("h4", "出典"));
  for (const source of sources) {
    const location = [source.chapter, source.section, source.page && source.page + "頁", source.block];
    row.append(element("small", location.filter(Boolean).join(" ／ ")), element("blockquote", source.quote));
  }
  return row;
}

async function openBook(book: Book) {
  document.querySelector("#title")!.textContent = book.title;
  const content = document.createElement("div");
  content.textContent = "読み込み中…";
  detail.replaceChildren(content);
  dialog.showModal();
  try {
    const edition = await loadEdition(book.id, book.version);
    const overview = document.createElement("details");
    overview.open = matchMedia("(min-width: 42rem)").matches;
    overview.append(element("summary", "概要"), element("p", edition.book.overview));
    content.replaceChildren(
      element("p", book.author + " ／ " + book.edition),
      overview,
      element("h3", "中心命題"),
      element("p", edition.book.thesis),
      element("h3", "命題の展開"),
      reader(edition, origins),
      element("h3", "論証"),
      element("p", "AND は、複数の前提を一緒に使うことを示します。矢印を選ぶと接続理由と出典が開きます。"),
      ...inferences(edition).map(inferenceView),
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
