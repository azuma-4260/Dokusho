import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

const output = "work/web/";
rmSync(output, { recursive: true, force: true });
const files = ["index.html", "shelf.css", "app.webmanifest", "icon.svg"];
const emitted = execFileSync("tsc", ["-p", "web/tsconfig.build.json", "--listEmittedFiles"], {
  encoding: "utf8",
});
for (const file of files) copyFileSync("web/" + file, output + file);
for (const line of emitted.split(/\r?\n/)) {
  if (line.startsWith("TSFILE: ")) files.push(basename(line));
}
const worker = readFileSync("web/sw.js", "utf8");
const version = createHash("sha256").update(worker);
for (const file of files.sort()) version.update(file).update(readFileSync(output + file));
const shell = { cacheName: "dokusho-shell-" + version.digest("hex"), assets: files };
writeFileSync(output + "sw.js", `const shell = ${JSON.stringify(shell)};\n${worker}`);
