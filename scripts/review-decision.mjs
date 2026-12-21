import { ok, deepStrictEqual as same } from "node:assert";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { context, slimBlocks } from "./review-evidence.mjs";
import {
  read,
  save,
  text,
} from "../.agents/skills/book-review/scripts/jobs.mjs";

const rows = (file) =>
  readFileSync(file, "utf8")
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));

export function resolveCheckQuoteRanges(checks, blockRawMap) {
  if (!Array.isArray(checks)) return checks;
  return checks.map((check) => {
    if (!check || typeof check !== "object" || check.verdict === "unchecked") {
      return check;
    }
    const raw = blockRawMap.get(check.block);
    ok(typeof raw === "string", `unknown block in check: ${check.block}`);
    if (Array.isArray(check.quoteRange) && check.quoteRange.length === 2) {
      const [start, end] = check.quoteRange;
      ok(
        Number.isSafeInteger(start) &&
          Number.isSafeInteger(end) &&
          start >= 0 &&
          start < end &&
          end <= raw.length,
      );
      if (check.quote !== undefined) {
        same(raw.slice(start, end), check.quote);
      }
      return check;
    }
    ok(text(check.quote), `missing quote or quoteRange for check: ${check.id}`);
    const start = raw.indexOf(check.quote);
    ok(start >= 0, `quote not found in block ${check.block} for check ${check.id}`);
    return {
      ...check,
      quoteRange: [start, start + check.quote.length],
    };
  });
}

const ENTITY_KEYS = ["nodes", "edges", "terms", "issues", "sources"];

export function buildTriage(round) {
  const findingsFile = join(round, "findings.json");
  ok(existsSync(findingsFile), "findings.json がありません");
  const { key, stage, findings } = read(findingsFile);
  const book = read(join(round, "book.json"));
  const blocks = rows(join(round, "blocks.jsonl"));
  const coverage = rows(join(round, "coverage.jsonl"));
  const validateFile = join(round, "validate.json");
  const warnings = existsSync(validateFile)
    ? (read(validateFile).diagnostics ?? "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
    : [];

  const targetIds = new Set(findings.map((f) => f.target).filter(text));
  const entityMap = new Map(
    ENTITY_KEYS.flatMap((k) => book[k].map((item) => [item.id, item])),
  );
  const citedIds = new Set();
  const blockIds = new Set();
  for (const f of findings) {
    for (const b of f.blocks ?? []) blockIds.add(b);
  }
  for (const id of targetIds) {
    const item = entityMap.get(id);
    if (!item) continue;
    citedIds.add(id);
    for (const ref of item.refs ?? []) citedIds.add(ref);
    for (const dep of [
      ...(item.parents ?? []),
      item.target,
      ...(item.stages ?? []),
      ...(item.targets ?? []),
    ]) {
      if (dep && entityMap.has(dep)) citedIds.add(dep);
    }
  }
  for (const id of citedIds) {
    const item = entityMap.get(id);
    if (item?.block) blockIds.add(item.block);
    for (const ref of item?.refs ?? []) {
      const src = entityMap.get(ref);
      if (src) {
        citedIds.add(ref);
        if (src.block) blockIds.add(src.block);
      }
    }
  }

  const validBlocks = new Set(blocks.map((b) => b.block));
  const requestedBlocks = [...blockIds].filter((b) => validBlocks.has(b));
  const citedBlocks = requestedBlocks.length
    ? context(blocks, requestedBlocks)
    : [];
  const citedBlockSet = new Set(citedBlocks.map((b) => b.block));
  const citedEntities = Object.fromEntries(
    ENTITY_KEYS.map((k) => [
      k,
      book[k].filter((item) => citedIds.has(item.id)),
    ]),
  );
  const citedCoverage = coverage.filter((c) => citedBlockSet.has(c.block));

  const triage = {
    key,
    stage,
    warnings,
    findings,
    citedEntities,
    citedBlocks: slimBlocks(citedBlocks),
    citedCoverage,
  };
  const file = join(round, "triage.json");
  save(file, triage);
  return {
    key,
    stage,
    findingsCount: findings.length,
    warningsCount: warnings.length,
    citedEntitiesCount: ENTITY_KEYS.reduce(
      (n, k) => n + citedEntities[k].length,
      0,
    ),
    citedBlocksCount: citedBlocks.length,
    file,
  };
}

export function applyDecisionPatch(round, patchFile) {
  const { key, findings } = read(join(round, "findings.json"));
  const spec = read(patchFile);
  ok(spec && typeof spec === "object" && !Array.isArray(spec));
  const { patch, next: explicitNext, ...rest } = spec;
  const decision = {
    ...rest,
    key,
  };
  ok(Array.isArray(decision.items));
  same(
    decision.items.map((x) => x.id).sort(),
    findings.map((f) => f.id).sort(),
  );
  const acceptedCount = decision.items.filter((x) => x.action === "accept").length;
  const openCount = decision.items.filter((x) =>
    ["hold", "retain"].includes(x.action),
  ).length;
  const rejectedCount = decision.items.filter((x) => x.action === "reject").length;

  if (acceptedCount > 0) {
    if (explicitNext) {
      ok(!patch);
      decision.next = explicitNext;
    } else {
      ok(patch && typeof patch === "object" && !Array.isArray(patch));
      const book = read(join(round, "book.json"));
      const coverage = rows(join(round, "coverage.jsonl"));
      if (patch.book) {
        const nextMeta = { ...book.book, ...patch.book };
        same(nextMeta.id, book.book.id);
        same(nextMeta.version, book.book.version);
        same(nextMeta.fictional, book.book.fictional);
        book.book = nextMeta;
      }
      if (patch.roots) {
        ok(Array.isArray(patch.roots));
        book.roots = patch.roots;
      }
      if (patch.remove) {
        for (const k of ENTITY_KEYS) {
          const ids = patch.remove[k];
          if (!ids?.length) continue;
          const del = new Set(ids);
          book[k] = book[k].filter((item) => !del.has(item.id));
        }
      }
      if (patch.upsert) {
        for (const k of ENTITY_KEYS) {
          const items = patch.upsert[k];
          if (!items?.length) continue;
          for (const item of items) {
            ok(text(item?.id));
            const idx = book[k].findIndex((x) => x.id === item.id);
            if (idx >= 0) book[k][idx] = item;
            else book[k].push(item);
          }
        }
      }
      if (patch.coverage) {
        ok(Array.isArray(patch.coverage));
        for (const row of patch.coverage) {
          ok(text(row?.block));
          const idx = coverage.findIndex((x) => x.block === row.block);
          if (idx >= 0) coverage[idx] = row;
          else coverage.push(row);
        }
      }
      decision.next = { book, coverage };
    }
  } else {
    ok(!patch && !explicitNext);
  }

  const decisionFile = join(round, "decision.json");
  save(decisionFile, decision);
  return {
    decisionFile,
    key,
    acceptedCount,
    openCount,
    rejectedCount,
  };
}
