import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type Chapter = {
  id: string;
  title?: string;
  parts: { section?: string; page?: string | null; text: string; flags?: string[] }[];
  revision?: string;
};

export type Block = {
  block: string;
  chapter: string;
  section: string;
  page: string | null;
  raw: string;
  clean: string;
  flags: string[];
};

export type Extraction = {
  claims: { id: string; text: string }[];
  relations: unknown[];
  terms: unknown[];
  unresolved: string[];
  coverage: {
    block: string;
    status: "採用" | "重複" | "余談" | "非本文" | "保留";
    ids?: string[];
    why?: string;
  }[];
};

type Input = { id: string; blocks: Block[]; extraction: Extraction };
export type Integration = {
  id: string;
  chapters: string[];
  revision?: string;
  run: (inputs: Input[]) => { result: unknown; unresolved: string[] };
};

function numbered(index: number) {
  return String(index + 1).padStart(2, "0");
}

function paragraphs(chapter: Chapter): Block[] {
  let section = 0;
  return chapter.parts.flatMap((part, index) => {
    if (index && chapter.parts[index - 1].section !== part.section) section++;
    const prefix = `${chapter.id}.s${numbered(section)}.p${numbered(index)}`;
    return part.text.split(/\r?\n(?:[ \t]*\r?\n)+/)
      .map(raw => raw.replace(/^\r?\n|\r?\n$/g, ""))
      .filter(raw => raw.trim())
      .map((raw, i) => ({
        block: `${prefix}.b${numbered(i)}`,
        chapter: chapter.title || "章なし",
        section: part.section || "節なし",
        page: part.page ?? null,
        raw, clean: raw.replace(/\r?\n/g, ""), flags: part.flags ?? [],
      }));
  });
}

function checkCoverage(blocks: Block[], extraction: Extraction) {
  const pending = new Set(blocks.map(b => b.block));
  for (const { block, status, ids, why } of extraction.coverage) {
    if (!pending.delete(block)) throw Error(`${block} の処置が重複しているか、章の範囲外です`);
    if (status !== "採用" && !why?.trim()) throw Error(`${block} の処置に理由が必要です`);
    if ((status === "重複" || status === "採用") && !ids?.some(id => id.trim())) {
      throw Error(`${block} の${status === "重複" ? "統合先" : "採用先"}が必要です`);
    }
  }
  if (pending.size) throw Error(`${[...pending].join(", ")} の処置がありません`);
}

function hash(text: string) {
  return createHash("sha256").update(text).digest("hex");
}

function save(path: string, text: string) {
  writeFileSync(path + ".tmp", text, { mode: 0o600 });
  renameSync(path + ".tmp", path);
}

function lines(rows: unknown[]) {
  return rows.map(row => JSON.stringify(row) + "\n").join("");
}

type Stage = {
  inputHash: string;
  upstream: Record<string, string>;
  outputHash: string;
  actor: string;
  executedAt: string;
  unresolved: string[];
};

function checkIds(items: { id: string }[]) {
  const seen = new Set<string>();
  for (const { id } of items) {
    if (!/^[a-zA-Z0-9_-]+$/.test(id) || seen.has(id.toLowerCase())) {
      throw Error(`ID が不正または重複しています（${id}）`);
    }
    seen.add(id.toLowerCase());
  }
}

export function structure(
  workDir: string,
  chapters: Chapter[],
  actor: string,
  extract: (id: string, blocks: Block[]) => Extraction,
  integrations: Integration[],
) {
  checkIds(chapters);
  checkIds(integrations);
  const ids = new Set(chapters.map(c => c.id));
  for (const job of integrations) {
    if (!job.chapters.length || job.chapters.some(id => !ids.has(id))) {
      throw Error(`${job.id} の統合対象の章が見つかりません`);
    }
  }

  const manifest = join(workDir, "manifest.json");
  const stages: Record<string, Stage> = existsSync(manifest)
    ? JSON.parse(readFileSync(manifest, "utf8")).stages : {};
  const current: Record<string, Stage> = {};
  const record = (complete: boolean) =>
    save(manifest, JSON.stringify({ complete, stages: complete ? current : stages }, null, 2));

  function stage(file: string, input: unknown, upstream: Stage["upstream"], produce: () => string,
    unresolved: (text: string) => string[] = () => []) {
    const path = join(workDir, file);
    const inputHash = hash(JSON.stringify([input, upstream]));
    const prior = stages[file];
    if (prior?.inputHash === inputHash && existsSync(path)) {
      const text = readFileSync(path, "utf8");
      if (hash(text) === prior.outputHash) {
        current[file] = prior;
        return text;
      }
    }
    const text = produce();
    save(path, text);
    current[file] = stages[file] = {
      inputHash, upstream, outputHash: hash(text), actor,
      executedAt: new Date().toISOString(), unresolved: unresolved(text),
    };
    record(false);
    return text;
  }

  mkdirSync(join(workDir, "chapters"), { recursive: true });
  mkdirSync(join(workDir, "integrations"), { recursive: true });
  record(false);
  const raw = chapters.flatMap(c => c.parts.map(p => p.text)).join("");
  stage("raw.txt", raw, {}, () => raw);
  const grouped = chapters.map(paragraphs);
  stage("blocks.jsonl", grouped, { raw: current["raw.txt"].outputHash }, () => lines(grouped.flat()));

  const inputs = new Map<string, Input>();
  const issues = (text: string) => JSON.parse(text).unresolved;
  const chapterHashes = (ids: string[]) =>
    Object.fromEntries(ids.map(id => [id, current[`chapters/${id}.json`].outputHash]));
  chapters.forEach(({ id, revision }, index) => {
    const blocks = grouped[index];
    const text = stage(`chapters/${id}.json`, revision, { blocks: hash(lines(blocks)) }, () => {
      const extraction = extract(id, structuredClone(blocks));
      checkCoverage(blocks, extraction);
      return JSON.stringify(extraction);
    }, issues);
    inputs.set(id, { id, blocks, extraction: JSON.parse(text) });
  });

  stage("coverage.jsonl", [...ids], chapterHashes([...ids]),
    () => lines([...inputs.values()].flatMap(i => i.extraction.coverage)));
  for (const job of integrations) {
    const selected = job.chapters.map(id => inputs.get(id)!);
    const source = selected.map(i => current[`chapters/${i.id}.json`].upstream.blocks);
    stage(`integrations/${job.id}.json`, [job.revision, job.chapters, source], chapterHashes(job.chapters),
      () => JSON.stringify(job.run(structuredClone(selected))), issues);
  }
  record(true);
}
