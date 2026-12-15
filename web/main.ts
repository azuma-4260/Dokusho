import { Offline, prepare, storage, request, monitor, logout } from "./offline.ts";
import { flushPositions, openPosition } from "./position.ts";
import { memo, showPending } from "./memo.ts";
import { element, origins, markOrigin, evidence, excerpts, type Evidence } from "./evidence.ts";
import { reader } from "./reader.ts";
import { inferences } from "./inferences.ts";
import { indexShelf, loadShelf } from "./shelf.ts";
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

const key = (book: Book) => "book:" + book.id + ":" + book.version;
const shell = navigator.serviceWorker?.register("/sw.js")
  .then(() => navigator.serviceWorker.ready).catch(() => undefined);

async function openBook(selected: Book, node?: string) {
  document.querySelector("#title")!.textContent = selected.title;
  const content = document.createElement("div");
  content.textContent = "読み込み中…";
  detail.replaceChildren(content);
  dialog.showModal();
  try {
    let edition: BookDocument;
    const notice = element("p", "");
    try {
      edition = await loadEdition(selected.id, selected.version, request);
    } catch (error) {
      if (!(error instanceof Offline) || !storage) throw error;
      const saved = await storage.get<BookDocument>(key(selected));
      if (!saved) {
        content.textContent = "未取得です。接続後に再取得が必要です。";
        return;
      }
      edition = saved;
      notice.textContent = "オフライン・保存済み";
    }
    const {book} = edition;
    if (content.isConnected) document.querySelector("#title")!.textContent = book.title;
    if (node && !edition.nodes.some(item => item.id === node)) {
      content.textContent = "リンク先の命題が見つかりません。";
      return;
    }
    const sync = await openPosition(book.id, book.version, innerWidth, request, storage).catch(() => undefined);
    if (storage && !notice.textContent) {
      try {
        if (!await Promise.race([shell, new Promise(resolve => setTimeout(resolve, 5000))])) throw Error();
        await storage.put(key(book), edition);
        notice.textContent = "保存完了・オフラインで読めます";
      } catch {
        notice.textContent = "保存できませんでした。空き容量を確認し、再取得が必要です。";
      }
    }
    const overview = document.createElement("details");
    const pending = document.createElement("details");
    pending.hidden = true;
    if (navigator.onLine) void showPending(book, pending);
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
      notice, overview,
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

function cover(book: Book, offline: boolean, saved: boolean) {
  const button = document.createElement("button");
  button.append(element("small", book.categories.join(" ・ ")),
    element("strong", book.title), element("span", book.author), element("small", book.edition));
  if (offline) button.append(element("small", saved ? "保存済み" : "未取得"));
  if (!offline && book.cover) {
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
    if (!await prepare()) return;

    let offline = false;
    let list: Book[];
    try {
      list = (await loadShelf(request))("");
    } catch (error) {
      if (!(error instanceof Offline) || !storage) throw error;
      offline = true;
      list = await storage.get<Book[]>("shelf") ?? [];
    }
    const keys = new Set(await storage?.keys());

    if (storage && !offline) {
      const catalog = list.map(book => ({...book, overview: "", thesis: "", cover: null}));
      await storage.put("shelf", catalog).catch(() => {});
      void syncPositions(false);
    }
    if (offline) {
      for (const entry of keys) {
        if (!entry.startsWith("book:")) continue;
        const [, id, version] = entry.split(":");
        if (list.some(book => key(book) === entry)) continue;
        const old = (await storage?.get<BookDocument>(entry))?.book;
        if (old && old.id === id && old.version === Number(version)) {
          list.push(old);
        }
      }
    }
    if (offline && !list.length) throw Error();
    const search = indexShelf(list);
    const covers = new Map(list.map(book => [book, cover(book, offline, keys.has(key(book)))]));
    const render = () => {
      const results = search(query.value);
      status.textContent = (offline ? "オフライン・" : "") + results.length + "冊";
      books.replaceChildren(...results.map(book => covers.get(book)!));
    };
    if (storage) exit.before("開いた本をこの端末に保存します。");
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
    status.textContent = navigator.onLine ? "本棚を読み込めませんでした。" :
      "オフラインで利用できる本棚がありません。接続後に再取得が必要です。";
    retry.hidden = false;
  }
}

async function syncPositions(checkSession = true) {
  try {
    if (storage) {
      if (checkSession && !(await request("/api/session")).ok) return;
      await flushPositions(storage, request);
    }
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : "位置を同期できませんでした。";
  }
}

monitor(syncPositions);
const exit = element("button", "ログアウト");
exit.onclick = () => void logout().catch(() => {
  status.textContent = "接続後にログアウトを再試行します。";
});
document.querySelector("header")!.append(exit);
retry.onclick = start;
void start();
