type BrowserGlobals = keyof typeof globalThis;
type HasProcess = "process" extends BrowserGlobals ? true : false;
false satisfies HasProcess;

const href: Location["href"] = "https://example.org/books/choice";
if (new URL(href).pathname !== "/books/choice") {
  throw new Error("書籍の URL からパスを取得できませんでした");
}
