import type { BookDocument } from "../cli/book.d.ts";

type Book = BookDocument["book"];
type Target = "book" | `node/${string}` | `edge/${string}` | `term/${string}`;
type Draft = {revision: number; body: string; update: string};

function button(label: string, action: () => void) {
  const control = document.createElement("button");
  control.textContent = label;
  control.onclick = action;
  return control;
}

export function memo(book: Book, target: Target, label: string) {
  return button(label, () => void edit(book, target, label));
}

type Pending = {version: number} & (
  {kind: "book"; target: null} | {kind: "node" | "edge" | "term"; target: string}
);

export async function showPending(book: Book, panel: HTMLDetailsElement) {
  try {
    const response = await fetch(`/api/pending/${book.id}/${book.version}`);
    if (!response.ok) throw Error();
    const pending: Pending[] = await response.json();
    if (!pending.length) return;
    const summary = document.createElement("summary");
    summary.textContent = `移行を保留したメモ（${pending.length}件）`;
    panel.append(summary);
    const labels = {book: "書籍", node: "命題", edge: "接続", term: "用語"};
    for (const {version, kind, target} of pending) {
      const row = document.createElement("p");
      const link = document.createElement("a");
      link.href = `?book=${book.id}&version=${version}` + (kind === "node" ? "&node=" + target : "");
      link.textContent = `第${version}版を開く`;
      link.target = "_blank";
      link.rel = "noopener";
      const label = `第${version}版の${labels[kind]}${target ? "「" + target + "」" : ""}のメモ`;
      row.append(link, "　", memo({...book, version}, kind === "book" ? "book" : `${kind}/${target}`, label));
      panel.append(row);
    }
    panel.hidden = false;
  } catch {
    const summary = document.createElement("summary");
    summary.textContent = "保留中のメモを取得できませんでした。本を開き直してください。";
    panel.replaceChildren(summary);
    panel.hidden = false;
  }
}

async function edit(book: Book, target: Target, label: string) {
  const path = `/api/memos/${book.id}/${book.version}/${target}`;
  const dialog = document.createElement("dialog");
  dialog.className = "memo";
  dialog.setAttribute("aria-label", label);
  const title = document.createElement("h3");
  title.textContent = label;
  const status = document.createElement("p");
  status.role = "status";
  status.textContent = "読み込み中…";
  const variants = document.createElement("div");
  const input = document.createElement("textarea");
  input.setAttribute("aria-label", "Markdown");
  input.rows = 9;
  const links = document.createElement("div");
  const save = button("保存", submit);
  const close = button("閉じる", () => dialog.requestClose());
  dialog.append(title, variants, input, links, status, save, close);
  if (target === "book" || target.startsWith("node/")) {
    const node = target === "book" ? "" : "/" + target.slice(5);
    const hint = document.createElement("p");
    hint.textContent = `別のメモに貼るリンク　[${book.title}](book:${book.id}/${book.version}${node})`;
    dialog.append(hint);
  }
  document.body.append(dialog);
  dialog.showModal();
  let current: Draft | undefined;
  let update = crypto.randomUUID();
  let dirty = false;
  dialog.oncancel = event => {
    if (dirty && (save.disabled || !confirm("未同期の変更を破棄しますか？"))) event.preventDefault();
  };
  dialog.onclose = () => dialog.remove();

  function preview() {
    links.replaceChildren();
    for (const match of input.value.matchAll(/\[([^\]\n]+)\]\(book:([a-z][a-z0-9_-]{0,63})\/([1-9]\d{0,9})(?:\/([a-z][a-z0-9_-]{0,63}))?\)/g)) {
      const [, name, id, version, node] = match;
      const link = document.createElement("a");
      link.textContent = name;
      link.href = `?book=${id}&version=${version}` + (node ? "&node=" + node : "");
      link.target = "_blank";
      link.rel = "noopener";
      links.append(link);
    }
  }

  function display(drafts: Draft[], selected = drafts[0]) {
    current = selected;
    input.value = selected?.body ?? "";
    dirty = false;
    input.disabled = false;
    save.disabled = true;
    variants.replaceChildren();
    if (drafts.length > 1) {
      variants.append("競合した文章をすべて保存しました。編集する案を選んでください。");
      drafts.forEach((draft, index) => {
        const choice = button("案 " + (index + 1), () => {
          if (!dirty || confirm("未同期の変更を破棄しますか？")) display(drafts, draft);
        });
        choice.disabled = selected === draft;
        variants.append(choice);
      });
    }
    status.textContent = "同期済み";
    preview();
  }

  input.oninput = () => {
    update = crypto.randomUUID();
    dirty = true;
    save.disabled = false;
    status.textContent = "未同期";
    preview();
  };

  async function submit() {
    save.disabled = input.disabled = variants.inert = true;
    status.textContent = "未同期（送信中）";
    try {
      const session = await fetch("/api/session");
      if (!session.ok) throw new Error();
      const {csrf} = await session.json();
      const response = await fetch(path, {
        method: "POST",
        headers: {"Content-Type": "application/json", "X-CSRF-Token": csrf},
        body: JSON.stringify({body: input.value, base: current?.revision ?? null, update}),
      });
      if (!response.ok) throw new Error();
      const drafts: Draft[] = await response.json();
      display(drafts, drafts.find(draft => draft.update === update));
    } catch {
      status.textContent = "未同期。保存を確認できませんでした。もう一度保存してください。";
      input.disabled = save.disabled = false;
    } finally {
      variants.inert = false;
    }
  }

  input.disabled = save.disabled = true;
  try {
    const response = await fetch(path);
    if (!response.ok) throw new Error();
    display(await response.json());
  } catch {
    status.textContent = "メモを取得できませんでした。閉じてもう一度お試しください。";
  }
}
