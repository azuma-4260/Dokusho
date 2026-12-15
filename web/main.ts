import { openPosition } from "./position.ts";
import { memo, showPending } from "./memo.ts";
import { element, origins, markOrigin, evidence, excerpts, type Evidence } from "./evidence.ts";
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

function inferenceView({ edge, parents, target, sources, joint }: ReturnType<typeof inferences>[number], details: Evidence, book: Book) {
  const row = element("details", "");
  row.className = "inference";
  const summary = element("summary", "");
  const premises = element("span", "");
  premises.className = joint ? "joint" : "single";
  const arrow = element("span", edge.kind);
  arrow.className = "arrow";
  if (joint) arrow.prepend(element("b", "AND"));
  markOrigin(arrow, edge.origin);
  arrow.append(element("small", origins[edge.origin]));

  function claim(node: typeof target) {
    const label = element("span", node.title);
    markOrigin(label, node.origin);
    if (node.origin === "implicit" || node.origin === "interpretation") {
      label.append(element("small", origins[node.origin]));
    }
    return label;
  }

  premises.append(...parents.map(claim));
  summary.append(premises, arrow, claim(target));
  row.append(summary, element("h4", "接続理由"), element("p", edge.reason),
    excerpts(sources), details.annotations(edge.id), memo(book, `edge/${edge.id}`, "接続のメモ"));
  return row;
}

async function openBook(selected: Book, node?: string) {
  document.querySelector("#title")!.textContent = selected.title;
  const content = document.createElement("div");
  content.textContent = "読み込み中…";
  detail.replaceChildren(content);
  dialog.showModal();
  try {
    const edition: BookDocument = await loadEdition(selected.id, selected.version);
    const {book} = edition;
    if (content.isConnected) document.querySelector("#title")!.textContent = book.title;
    if (node && !edition.nodes.some(item => item.id === node)) {
      content.textContent = "リンク先の命題が見つかりません。";
      return;
    }
    const sync = await openPosition(book.id, book.version, innerWidth).catch(() => undefined);
    const overview = document.createElement("details");
    const pending = document.createElement("details");
    pending.hidden = true;
    void showPending(book, pending);
    const wide = matchMedia("(min-width: 42rem)").matches;
    overview.open = wide && !sync?.saved;
    overview.append(element("summary", "概要"), element("p", edition.book.overview));
    const details = evidence(edition);
    const toggle = document.createElement("input");
    toggle.type = "checkbox";
    toggle.onchange = () => content.classList.toggle("show-criticism", toggle.checked);
    const label = document.createElement("label");
    label.className = "criticism-toggle";
    label.append(toggle, "AIの批判を表示");
    overview.append(element("h3", "中心命題"), element("p", edition.book.thesis));
    content.replaceChildren(
      element("p", book.author + " ／ " + book.edition),
      overview,
      memo(book, "book", "書籍のメモ"),
      pending,
      reader(edition, details, wide, node, sync),
      label,
      element("p", "破線は、AIが補った暗黙の前提やAI独自の解釈を示します。"),
      element("h3", "論証"),
      element("p", "AND は、複数の前提を一緒に使うことを示します。矢印を選ぶと接続理由と出典が開きます。"),
      ...inferences(edition).map(row => inferenceView(row, details, book)),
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
    const params = new URLSearchParams(location.search);
    if (params.has("book")) {
      const book = search("").find(item => item.id === params.get("book"));
      const version = Number(params.get("version"));
      if (book && Number.isSafeInteger(version) && version > 0) {
        await openBook({...book, version}, params.get("node") || undefined);
      } else status.textContent = "リンク先の書籍が見つかりません。";
    }
  } catch {
    status.textContent = "本棚を読み込めませんでした。";
    retry.hidden = false;
  }
}

retry.onclick = start;
void start();
