import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { fixture } from "../.agents/skills/book-review/scripts/fixture.mjs";
import { read, save } from "../.agents/skills/book-review/scripts/jobs.mjs";

test("Codexなしで担当を交代し、完了した作業を保ったまま再開する", (t) => {
  const cwd = fixture();
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const root = cwd + "/books/20261216_架空/work/demo/v1/reviews/";
  function run(...args) {
    const r = spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("book-review.mjs", import.meta.url)),
        "架空",
        ...args,
      ],
      {
        cwd,
        encoding: "utf8",
        env: { ...process.env, PATH: cwd + ":/usr/bin:/bin" },
      },
    );
    assert.doesNotMatch(r.stdout + r.stderr, /寒さ|青い種/);
    return r;
  }
  const preview = run("--estimate");
  assert.equal(preview.status, 0);
  assert.ok(!("fullCalls" in JSON.parse(preview.stdout)));
  assert.notEqual(run("--lean").status, 0);
  assert.equal(run().status, 0);
  const dir = cwd + "/" + read(root + "status.json").dir + "/";
  const tasks = () => read(dir + "progress.json").tasks;
  const service = {
    authorized: true,
    available: true,
    version: "1",
    destination: "fixture",
  };
  const roster = { codex: service, claude: service, antigravity: service };
  save(dir + "availability.json", roster);
  const invoke = (cli, role, ...args) =>
    run("--cli", cli, "--role", role, ...args);
  const consent = ["--consent", "本人が架空の試験で代替に同意"];
  for (const cli of ["claude", "agy"])
    writeFileSync(
      cwd + "/" + cli,
      `#!${process.execPath}
const fs=require('fs'), args=process.argv.slice(2);
if(args.includes('--version')){console.log("1");process.exit()}
fs.appendFileSync(${JSON.stringify(cwd + "/calls")},'x');
const files=fs.readdirSync('.');
const a=files.includes('source.json');
if(a===files.includes('graph.json'))process.exit(3);
if(a && files.some(x=>x.endsWith('.png')))process.exit(4);
const t=JSON.parse(fs.readFileSync('task.json'));
const result=JSON.stringify({completed:true,summary:"架空",
...(t.role==='extract'?{claims:Object.fromEntries(t.blocks.map(b=>[b,'主張']))}:{answers:['a','b','c','d']})});
if(args.includes('--log-file')){
fs.writeFileSync(args[args.indexOf('--log-file')+1],'Propagating selected model override to backend: label="fixture-agy"');
console.log(JSON.stringify({event:'result',result:{conversation_id:t.input,status:'SUCCESS',response:result}}));
}else console.log(JSON.stringify({session_id:t.input,modelUsage:{fixture:{}},result,is_error:false}));
`,
      { mode: 0o700 },
    );
  assert.notEqual(invoke("claude", "extract").status, 0);
  save(dir + "availability.json", {
    ...roster,
    claude: { ...service, authorized: false },
  });
  assert.notEqual(invoke("claude", "extract", ...consent).status, 0);
  assert.ok(!existsSync(cwd + "/calls"));
  save(dir + "availability.json", roster);
  assert.equal(invoke("claude", "extract", ...consent).status, 0);
  const original = tasks()[0].output;
  assert.ok(original);
  assert.equal(read(dir + tasks()[0].file).cli, "claude");
  assert.deepEqual(
    tasks()
      .filter((task) => task.role === "reading")
      .map(({ stage, chapter }) => [stage, chapter]),
    [["skeleton", "skeleton"]],
  );
  assert.equal(invoke("agy", "reading").status, 0);
  assert.equal(read(dir + tasks()[1].file).model, "fixture-agy");
  assert.equal(tasks()[0].output, original);
  assert.equal(tasks().filter((x) => x.output).length, 2);
  assert.equal(readFileSync(cwd + "/calls", "utf8"), "xx");
});

test("1回の独立レビューと修正だけでCodexなし完走し、混在を拒否する", (t) => {
  const cwd = fixture();
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const base = cwd + "/books/20261216_架空/";
  const work = base + "work/demo/v1/";
  const root = work + "reviews/";
  const run = (...args) =>
    spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("book-review.mjs", import.meta.url)),
        "架空",

        ...args,
      ],
      {
        cwd,
        encoding: "utf8",
        env: { ...process.env, PATH: cwd + ":/usr/bin:/bin" },
      },
    );
  assert.equal(run().status, 0);
  const status = () => read(root + "status.json");
  const dir = cwd + "/" + status().dir + "/";
  const progress = () => read(dir + "progress.json");
  const service = {
    authorized: true,
    available: true,
    version: "1",
    destination: "fixture",
  };
  save(dir + "availability.json", {
    codex: { ...service, available: false },
    claude: service,
    antigravity: service,
  });
  for (const cli of ["claude", "agy"])
    writeFileSync(
      cwd + "/" + cli,
      `#!${process.execPath}
const fs=require('fs'), args=process.argv.slice(2);
if(args.includes('--version')){console.log("1");process.exit()}
const t=JSON.parse(fs.readFileSync('task.json'));
const body={completed:true,summary:"架空"};
if(t.role==='extract') body.claims=Object.fromEntries(t.blocks.map(b=>[b,'主張']));
else if(t.role==='reading') body.answers=['1','2','3','4'];
else {
  body.sourceChecked=true;
  body.mainArgumentsChecked=true;
  body.unchecked=[];
  body.checks=(t.watchItems||[]).map(id=>({id,verdict:'ok',block:'c0.s01.p01.b01',quoteRange:[0,3],note:'照合済み'}));
  body.findings=t.role==='codex'&&t.stage==='skeleton'
    ? [{id:'A-skeleton-1',severity:'major',target:'n0',blocks:['c0.s01.p01.b01'],finding:'見出し不足',evidence:'寒さに強い',fix:'耐寒性へ修正'}]
    : [];
  if(t.role==='reader'){
    body.grades=['正確','正確','原著に例なし','正確'];
    body.misattributed=0;
  }
}
if(t.role==='claude'){
  if(!t.extraContext.length){
    console.log(JSON.stringify({session_id:t.input,modelUsage:{fixture:{}},result:JSON.stringify({completed:false,needBlocks:['c0.s01.p01.b01']}),is_error:false}));
    process.exit();
  }
  if(!fs.readFileSync('blocks.jsonl','utf8').includes('c1.s01.p01.b01'))process.exit(4);
}
const wrapped='以下が照合結果です。\\n\`\`\`json\\n'+JSON.stringify(body)+'\\n\`\`\`\\n以上です。';
if(args.includes('--log-file')){
  fs.writeFileSync(args[args.indexOf('--log-file')+1],'Propagating selected model override to backend: label="fixture-agy"');
  console.log(JSON.stringify({event:'result',result:{conversation_id:t.input,status:'SUCCESS',response:wrapped}}));
}else{
  console.log(JSON.stringify({session_id:t.input,modelUsage:{'fixture-claude':{}},result:wrapped,is_error:false}));
}
`,
      { mode: 0o700 },
    );
  const consent = ["--consent", "本人が代替に同意-1"];
  const drive = (onlyRoles = null) => {
    for (let guard = 0; guard < 40; guard++) {
      const p = progress();
      const next = p.tasks.find(
        (x) =>
          p.missing.includes(x.file) &&
          (!onlyRoles || onlyRoles.includes(x.role)),
      );
      if (!next) break;
      const cli =
        next.role === "antigravity" ||
        next.role === "reading" ||
        next.role === "reader"
          ? "agy"
          : "claude";
      const extra = ["extract", "codex"].includes(next.role) ? consent : [];
      let res = run("--cli", cli, "--role", next.role, ...extra);
      if (next.role === "claude") {
        assert.equal(res.status, 1);
        assert.match(res.stderr, /追加原文/);
        assert.ok(progress().missing.includes(next.file));
        res = run("--cli", cli, "--role", next.role, ...extra);
      }
      assert.equal(res.status, 0, res.stderr + res.stdout);
    }
  };
  drive(["extract"]);
  assert.equal(status().state, "独立レビュー実施中");
  drive(["reading"]);
  assert.deepEqual(
    progress().tasks
      .filter(({ role }) => role !== "extract")
      .map(({ role, stage, chapter }) => [role, stage, chapter])
      .sort(),
    ["antigravity", "claude", "codex", "reader", "reading"].map((role) => [
      role,
      "skeleton",
      "skeleton",
    ]),
  );
  const roster = read(dir + "availability.json");
  save(dir + "availability.json", {
    ...roster,
    codex: { ...roster.codex, replacement: "claude", consent: consent[1] },
  });
  const wrongReviewer = run("--cli", "agy", "--role", "codex", ...consent);
  const wrongConsent = run(
    "--cli", "claude", "--role", "codex", "--consent", "別の同意",
  );
  for (const rejection of [wrongReviewer, wrongConsent]) {
    assert.equal(rejection.status, 1);
    assert.match(rejection.stderr, /照合担当の混在は承認できません/);
  }
  assert.equal(run("--cli", "claude", "--role", "codex", ...consent).status, 0);
  drive();
  assert.equal(status().state, "修正待ち");
  const book = read(work + "book.json");
  book.nodes[0].title = "耐寒性";
  const coverage = readFileSync(work + "coverage.jsonl", "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  save(dir + "r0/decision.json", {
    key: status().key,
    editor: "editor-r0",
    rationale: "原文に照らして見出しを修正",
    sourceChecked: true,
    warningsChecked: true,
    mappingChecked: true,
    unresolved: [],
    items: [
      {
        id: "A-skeleton-1",
        severity: "major",
        action: "accept",
        reason: "原文の要点に合わせる",
        diff: "種 -> 耐寒性",
        affected: ["n0", "n1", "e"],
      },
    ],
    next: { book, coverage },
  });
  assert.equal(run().status, 0);
  assert.equal(status().state, "登録可");
  assert.match(status().round, /\/r1$/);
  const ready = read(base + "review-ready.json");
  assert.equal(ready.reviewScope, "skeleton");
  assert.equal(ready.round, status().round);
  assert.equal(read(root + "approval.json").reviewScope, "skeleton");
  const finalBook = read(cwd + "/" + ready.round + "/book.json");
  assert.equal(finalBook.nodes[0].title, "耐寒性");
});

test("隔離オプション、環境変数除去、--effort指定、検証失敗時のavailability.json復元", (t) => {
  const cwd = fixture();
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const root = cwd + "/books/20261216_架空/work/demo/v1/reviews/";
  const run = (extraEnv, ...args) =>
    spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("book-review.mjs", import.meta.url)),
        "架空",
        ...args,
      ],
      {
        cwd,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: cwd + ":/usr/bin:/bin",
          CLAUDECODE: "1",
          ANTIGRAVITY_AGENT: "1",
          ANTIGRAVITY_CONVERSATION_ID: "parent-conv",
          ANTIGRAVITY_ROOT_CONVERSATION_ID: "parent-root",
          ANTIGRAVITY_TRAJECTORY_ID: "parent-traj",
          ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:9999",
          ANTIGRAVITY_CSRF_TOKEN: "secret-token",
          ANTIGRAVITY_PROJECT_ID: "parent-proj",
          ANTIGRAVITY_SOURCE_METADATA: "parent-meta",
          ...extraEnv,
        },
      },
    );
  assert.equal(run({}).status, 0);
  const dir = cwd + "/" + read(root + "status.json").dir + "/";
  const service = {
    authorized: true,
    available: true,
    version: "1",
    destination: "fixture",
  };
  const initialRoster = {
    codex: service,
    claude: service,
    antigravity: service,
  };
  save(dir + "availability.json", initialRoster);
  for (const cli of ["claude", "agy"])
    writeFileSync(
      cwd + "/" + cli,
      `#!${process.execPath}
const fs=require('fs'), args=process.argv.slice(2);
if(args.includes('--version')){console.log("1");process.exit()}
fs.appendFileSync(${JSON.stringify(cwd + "/invocations.jsonl")}, JSON.stringify({
  cli:${JSON.stringify(cli)},
  args,
  leaked: Object.keys(process.env).filter(k=>k==='CLAUDECODE'||/^ANTIGRAVITY_(AGENT|CONVERSATION_ID|ROOT_CONVERSATION_ID|TRAJECTORY_ID|LS_ADDRESS|CSRF_TOKEN|PROJECT_ID|SOURCE_METADATA)$/.test(k))
})+'\\n');
const t=JSON.parse(fs.readFileSync('task.json'));
const fail=fs.existsSync(${JSON.stringify(cwd + "/bad-result")});
const body=fail
  ? {completed:true,summary:"不正",blocks:t.blocks,ids:t.ids,sourceChecked:false,mainArgumentsChecked:true,unchecked:[],findings:[]}
  : t.role==='extract'
    ? {completed:true,summary:"架空",claims:Object.fromEntries(t.blocks.map(b=>[b,'主張']))}
    : t.role==='reading'
      ? {completed:true,summary:"架空",answers:['1','2','3','4']}
      : {completed:true,summary:"架空",sourceChecked:true,mainArgumentsChecked:true,unchecked:[],checks:(t.watchItems||[]).map(id=>({id,verdict:'ok',block:'c0.s01.p01.b01',quoteRange:[0,3],note:'照合済み'})),findings:[],grades:['正確','正確','原著に例なし','正確'],misattributed:0};
const text=JSON.stringify(body);
if(args.includes('--log-file')){
  fs.writeFileSync(args[args.indexOf('--log-file')+1],'Propagating selected model override to backend: label="fixture-agy"');
  console.log(JSON.stringify({event:'result',result:{conversation_id:t.input,status:'SUCCESS',response:text}}));
}else{
  console.log(JSON.stringify({session_id:t.input,modelUsage:{fixture:{}},result:text,is_error:false}));
}
`,
      { mode: 0o700 },
    );
  assert.notEqual(
    run({}, "--cli", "agy", "--role", "reading", "--effort", "invalid").status,
    0,
  );
  assert.notEqual(
    run({}, "--cli", "claude", "--role", "reading", "--effort", "none").status,
    0,
  );
  assert.equal(
    run(
      {},
      "--cli",
      "claude",
      "--role",
      "extract",
      "--consent",
      "同意",
      "--effort",
      "medium",
    ).status,
    0,
  );
  assert.equal(run({}, "--cli", "agy", "--role", "reading").status, 0);
  assert.equal(
    run({}, "--cli", "agy", "--role", "reader", "--effort", "high").status,
    0,
  );
  assert.equal(
    run({}, "--cli", "claude", "--role", "claude").status,
    0,
  );
  const invocations = readFileSync(cwd + "/invocations.jsonl", "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(invocations.length, 4);
  for (const inv of invocations) assert.deepEqual(inv.leaked, []);
  assert.ok(invocations[0].args.includes("--restricted"));
  assert.equal(
    invocations[0].args[invocations[0].args.indexOf("--effort") + 1],
    "medium",
  );
  assert.ok(!invocations[1].args.includes("--effort"));
  assert.equal(
    invocations[2].args[invocations[2].args.indexOf("--effort") + 1],
    "high",
  );
  assert.ok(!invocations[3].args.includes("--effort"));
  const doneTasks = read(dir + "progress.json").tasks.filter((x) => x.output);
  const efforts = doneTasks.map((x) => read(dir + x.file).effort);
  assert.deepEqual(efforts.sort(), ["default", "default", "high", "medium"]);

  writeFileSync(cwd + "/bad-result", "1");
  const beforeRoster = read(dir + "availability.json");
  assert.notEqual(
    run({}, "--cli", "claude", "--role", "codex", "--consent", "同意").status,
    0,
  );
  assert.deepEqual(read(dir + "availability.json"), beforeRoster);
});

test("骨格の照合用入力は対象データを保ちつつ行数を抑え、全件確認を指示する", (t) => {
  const cwd = fixture();
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const root = cwd + "/books/20261216_架空/work/demo/v1/reviews/";
  const run = (...args) =>
    spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("book-review.mjs", import.meta.url)),
        "架空",
        ...args,
      ],
      {
        cwd,
        encoding: "utf8",
        env: { ...process.env, PATH: cwd + ":/usr/bin:/bin" },
      },
    );
  assert.equal(run().status, 0);
  const status = () => read(root + "status.json");
  const dir = cwd + "/" + status().dir + "/";
  const service = {
    authorized: true,
    available: true,
    version: "1",
    destination: "fixture",
  };
  save(dir + "availability.json", {
    codex: { ...service, available: false },
    claude: service,
    antigravity: service,
  });
  for (const cli of ["claude", "agy"])
    writeFileSync(
      cwd + "/" + cli,
      `#!${process.execPath}
const fs=require('fs'), args=process.argv.slice(2);
if(args.includes('--version')){console.log("1");process.exit()}
const t=JSON.parse(fs.readFileSync('task.json','utf8'));
const prompt=args[args.indexOf('-p')+1];
const record={
  role:t.role,
  chapter:t.chapter,
  taskLines:fs.readFileSync('task.json','utf8').trim().split('\\n').length,
  bookLines:fs.existsSync('book.json')?fs.readFileSync('book.json','utf8').trim().split('\\n').length:null,
  bookParsed:fs.existsSync('book.json')?JSON.parse(fs.readFileSync('book.json','utf8')):null,
  prompt,
};
fs.appendFileSync(${JSON.stringify(cwd + "/inspected.jsonl")}, JSON.stringify(record)+'\\n');
const body={completed:true,summary:"架空"};
if(t.role==='extract') body.claims=Object.fromEntries(t.blocks.map(b=>[b,'主張']));
else if(t.role==='reading') body.answers=['1','2','3','4'];
else { body.sourceChecked=true; body.mainArgumentsChecked=true; body.unchecked=[]; body.checks=(t.watchItems||[]).map(id=>({id,verdict:'ok',block:'c0.s01.p01.b01',quoteRange:[0,3],note:'照合済み'})); body.findings=[]; if(t.role==='reader'){body.grades=['正確','正確','原著に例なし','正確'];body.misattributed=0;} }
const text=JSON.stringify(body);
if(args.includes('--log-file')){
  fs.writeFileSync(args[args.indexOf('--log-file')+1],'Propagating selected model override to backend: label="fixture-agy"');
  console.log(JSON.stringify({event:'result',result:{conversation_id:t.input,status:'SUCCESS',response:text}}));
}else{
  console.log(JSON.stringify({session_id:t.input,modelUsage:{fixture:{}},result:text,is_error:false}));
}
`,
      { mode: 0o700 },
    );
  const consent = ["--consent", "本人が代替に同意"];
  for (let guard = 0; guard < 30; guard++) {
    const p = read(dir + "progress.json");
    if (p.tasks.some((x) => x.role === "codex" && x.output)) break;
    const next = p.tasks.find((x) => p.missing.includes(x.file));
    if (!next) break;
    const cli =
      next.role === "antigravity" || next.role === "extract" || next.role === "codex"
        ? "agy"
        : "claude";
    const extra = ["extract", "codex"].includes(next.role) ? consent : [];
    assert.equal(run("--cli", cli, "--role", next.role, ...extra).status, 0);
  }
  const records = readFileSync(cwd + "/inspected.jsonl", "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const codexSkeleton = records.find(
    (r) => r.role === "codex" && r.chapter === "skeleton",
  );
  const readingRec = records.find((r) => r.role === "reading");
  const originalBook = read(cwd + "/" + status().round + "/book.json");
  const originalBookLines = readFileSync(
    cwd + "/" + status().round + "/book.json",
    "utf8",
  )
    .trim()
    .split("\n").length;
  assert.deepEqual(codexSkeleton.bookParsed.nodes, originalBook.nodes);
  assert.deepEqual(codexSkeleton.bookParsed.edges, originalBook.edges);
  assert.deepEqual(codexSkeleton.bookParsed.terms, originalBook.terms);
  assert.deepEqual(codexSkeleton.bookParsed.issues, originalBook.issues);
  assert.ok(
    codexSkeleton.bookLines < originalBookLines,
    `expected compact book.json (${codexSkeleton.bookLines} < ${originalBookLines})`,
  );
  assert.ok(
    codexSkeleton.taskLines <= 16,
    `expected compact task.json (${codexSkeleton.taskLines} <= 16)`,
  );
  assert.match(codexSkeleton.prompt, /先頭から末尾まで/);
  assert.match(codexSkeleton.prompt, /全件書き写しは不要/);
  assert.match(codexSkeleton.prompt, /checks配列/);
  assert.match(readingRec.prompt, /findingsは出力しない/);
});

test("--model 指定を claude と agy にそのまま引き渡す", (t) => {
  const cwd = fixture();
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const root = cwd + "/books/20261216_架空/work/demo/v1/reviews/";
  const run = (...args) =>
    spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("book-review.mjs", import.meta.url)),
        "架空",
        ...args,
      ],
      {
        cwd,
        encoding: "utf8",
        env: { ...process.env, PATH: cwd + ":/usr/bin:/bin" },
      },
    );
  assert.equal(run().status, 0);
  const dir = cwd + "/" + read(root + "status.json").dir + "/";
  const service = {
    authorized: true,
    available: true,
    version: "1",
    destination: "fixture",
  };
  save(dir + "availability.json", {
    codex: { ...service, available: false },
    claude: service,
    antigravity: service,
  });
  for (const cli of ["claude", "agy"])
    writeFileSync(
      cwd + "/" + cli,
      `#!${process.execPath}
const fs=require('fs'), args=process.argv.slice(2);
if(args.includes('--version')){console.log("1");process.exit()}
fs.appendFileSync(${JSON.stringify(cwd + "/models.jsonl")}, JSON.stringify({cli:${JSON.stringify(cli)}, args})+'\\n');
const t=JSON.parse(fs.readFileSync('task.json','utf8'));
const body={completed:true,summary:"架空",...(t.role==='extract'?{claims:Object.fromEntries(t.blocks.map(b=>[b,'主張']))}:{answers:['1','2','3','4']})};
const text=JSON.stringify(body);
if(args.includes('--log-file')){
  fs.writeFileSync(args[args.indexOf('--log-file')+1],'Propagating selected model override to backend: label="fixture-agy"');
  console.log(JSON.stringify({event:'result',result:{conversation_id:t.input,status:'SUCCESS',response:text}}));
}else{
  console.log(JSON.stringify({session_id:t.input,modelUsage:{fixture:{}},result:text,is_error:false}));
}
`,
      { mode: 0o700 },
    );
  assert.equal(
    run(
      "--cli",
      "agy",
      "--role",
      "extract",
      "--consent",
      "同意",
      "--model",
      "claude-opus-5-5-medium",
    ).status,
    0,
  );
  assert.equal(
    run("--cli", "claude", "--role", "reading", "--model", "opus").status,
    0,
  );
  const calls = readFileSync(cwd + "/models.jsonl", "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(calls.length, 2);
  assert.equal(
    calls[0].args[calls[0].args.indexOf("--model") + 1],
    "claude-opus-5-5-medium",
  );
  assert.equal(calls[1].args[calls[1].args.indexOf("--model") + 1], "opus");
});

test("--all で章グループごとの抽出を再開し、一冊の骨格で初読と照合を行う", (t) => {
  const cwd = fixture();
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const base = cwd + "/books/20261216_架空/";
  const texts = [
    "青い種は\n寒さに強い。" + "あ".repeat(6000),
    "寒い畑には青い種をまく。" + "い".repeat(6000),
    "東の丘では麦を育てる。" + "う".repeat(6000),
    "南の島では赤い花を育てる。",
  ];
  const put = (name, value) =>
    writeFileSync(
      base + name,
      typeof value === "string" ? value : JSON.stringify(value),
    );
  const map = texts.map((text, i) => {
    const source = i + 1 + ".png";
    put("PNG/" + source, source);
    const sha256 = createHash("sha256").update(source).digest("hex");
    put("OCR/checked/" + sha256 + ".json", {
      source,
      sha256,
      text,
      notes: [],
      corrections: [],
      unresolved: [],
      status: "checked",
    });
    const start = texts.slice(0, i).reduce((s, x) => s + x.length, 0);
    return { source, sha256, start, end: start + text.length };
  });
  put("OCR/text.txt", texts.join(""));
  put("OCR/source-map.json", map);
  put("map.json", {
    id: "demo",
    version: 2,
    chapters: map.map(({ start }, i) => ({ id: "c" + i, parts: [{ start }] })),
  });
  const structRun = () =>
    spawnSync(
      process.execPath,
      [
        fileURLToPath(
          new URL(
            "../.agents/skills/book-structure/scripts/run.mjs",
            import.meta.url,
          ),
        ),
        "架空",
      ],
      { cwd, encoding: "utf8" },
    );
  const work = "work/demo/v2";
  structRun();
  const saveDraft = (file, data) =>
    put(work + "/" + file + ".json", {
      input: read(base + work + "/pending.json")[file],
      ...data,
    });
  for (const [i, text] of texts.entries()) {
    const block = "c" + i + ".s01.p01.b01";
    const hasDetail = i === 3;
    const claim = {
      id: "n" + i,
      text,
      title: "主張" + i,
      origin: "explicit",
      children: hasDetail ? ["n4"] : [],
      refs: ["s" + i],
    };
    saveDraft("c" + i, {
      claims: hasDetail
        ? [claim, { ...claim, id: "n4", title: "詳細", children: [] }]
        : [claim],
      relations: [],
      terms: [],
      issues: [],
      unresolved: [],
      sources: [
        {
          id: "s" + i,
          chapter: "章なし",
          section: "節なし",
          page: null,
          block,
          quote: text,
        },
      ],
      coverage: [
        { block, status: "採用", ids: hasDetail ? ["n3", "n4"] : [claim.id] },
      ],
    });
  }
  structRun();
  saveDraft("merge", {
    book: {
      id: "demo",
      version: 2,
      title: "架空",
      author: "架空",
      edition: "改訂版",
      categories: ["農業"],
      overview: "種と花",
      thesis: "種と花",
      fictional: true,
      cover: null,
    },
    roots: ["n0", "n1", "n2", "n3"],
    edges: [
      {
        id: "e",
        scope: "root",
        kind: "手段",
        parents: ["n0"],
        target: "n1",
        origin: "interpretation",
        reason: "寒さに備える",
        refs: ["s0", "s1"],
      },
    ],
    unresolved: [],
    previous: [],
  });
  assert.equal(structRun().status, 0);

  const root = base + work + "/reviews/";
  const run = (...args) =>
    spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("book-review.mjs", import.meta.url)),
        "架空",
        ...args,
      ],
      {
        cwd,
        encoding: "utf8",
        env: { ...process.env, PATH: cwd + ":/usr/bin:/bin" },
      },
    );
  assert.notEqual(run("--estimate", "--all").status, 0);
  assert.notEqual(run("--reuse-extract", "v1", "--all").status, 0);
  assert.notEqual(run("--all").status, 0);
  assert.equal(run().status, 0);
  const status = () => read(root + "status.json");
  const dir = cwd + "/" + status().dir + "/";
  const progress = () => read(dir + "progress.json");
  const service = {
    authorized: true,
    available: true,
    version: "1",
    destination: "fixture",
  };
  save(dir + "availability.json", {
    codex: { ...service, available: false },
    claude: service,
    antigravity: service,
  });
  for (const cli of ["claude", "agy"])
    writeFileSync(
      cwd + "/" + cli,
      `#!${process.execPath}
const fs=require('fs'), args=process.argv.slice(2);
if(args.includes('--version')){console.log("1");process.exit()}
const t=JSON.parse(fs.readFileSync('task.json','utf8'));
const files=fs.readdirSync('.').sort();
const snap={role:t.role,chapter:t.chapter,input:t.input,blocks:t.blocks,files};
if(fs.existsSync('graph.json')){
  const g=JSON.parse(fs.readFileSync('graph.json','utf8'));
  snap.graphNodes=g.nodes.map(x=>x.id);
}
if(fs.existsSync('book.json')){
  const b=JSON.parse(fs.readFileSync('book.json','utf8'));
  snap.bookNodes=b.nodes.map(x=>x.id);
  snap.evidence=fs.readFileSync('blocks.jsonl','utf8').trim().split('\\n').filter(Boolean).map(l=>JSON.parse(l).block);
  snap.coverage=fs.readFileSync('coverage.jsonl','utf8').trim().split('\\n').filter(Boolean).map(l=>JSON.parse(l).block);
}
fs.appendFileSync(${JSON.stringify(cwd + "/slices.jsonl")}, JSON.stringify(snap)+'\\n');
if(t.role==='extract' && t.chapter==='c2-c3' && fs.existsSync(${JSON.stringify(cwd + "/fail-extract")})) process.exit(2);
const body={completed:true,summary:"架空"};
if(t.role==='extract') body.claims=Object.fromEntries(t.blocks.map(b=>[b,'主張']));
else if(t.role==='reading') body.answers=['1','2','3','4'];
else if(t.role==='antigravity' && !t.extraContext.length){body.completed=false;body.needBlocks=['c3.s01.p01.b01'];}
else { body.sourceChecked=true; body.mainArgumentsChecked=true; body.unchecked=[]; body.checks=(t.watchItems||[]).map(id=>({id,verdict:'ok',block:'c0.s01.p01.b01',quoteRange:[0,3],note:'照合済み'})); body.findings=[]; if(t.role==='reader'){body.grades=['正確','正確','原著に例なし','正確'];body.misattributed=0;} }
const text=JSON.stringify(body);
if(args.includes('--log-file')){
  fs.writeFileSync(args[args.indexOf('--log-file')+1],'Propagating selected model override to backend: label="fixture-agy"');
  console.log(JSON.stringify({event:'result',result:{conversation_id:t.input,status:'SUCCESS',response:text}}));
}else{
  console.log(JSON.stringify({session_id:t.input,modelUsage:{fixture:{}},result:text,is_error:false}));
}
`,
      { mode: 0o700 },
    );
  const consent = ["--consent", "本人が代替に同意"];
  const snapshots = () =>
    readFileSync(cwd + "/slices.jsonl", "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
  const extract = ["--cli", "agy", "--role", "extract", ...consent, "--all"];
  writeFileSync(cwd + "/fail-extract", "1");
  assert.equal(run(...extract).status, 1);
  const [firstGroup, secondGroup] = progress().tasks.filter(
    (x) => x.role === "extract",
  );
  assert.ok(existsSync(dir + firstGroup.file + ".sha256.json"));
  assert.deepEqual(progress().missing, [secondGroup.file]);
  rmSync(cwd + "/fail-extract");
  assert.equal(run(...extract).status, 0);
  const extracts = snapshots().filter((s) => s.role === "extract");
  assert.deepEqual(extracts.map((s) => s.chapter), ["c0-c1", "c2-c3", "c2-c3"]);
  assert.notEqual(extracts[0].input, extracts[1].input);
  assert.equal(extracts[1].input, extracts[2].input);
  assert.deepEqual(extracts[0].blocks, [
    "c0.s01.p01.b01",
    "c1.s01.p01.b01",
  ]);
  assert.deepEqual(extracts[2].blocks, [
    "c2.s01.p01.b01",
    "c3.s01.p01.b01",
  ]);

  assert.equal(run("--cli", "agy", "--role", "reading", "--all").status, 0);
  assert.equal(run("--cli", "agy", "--role", "codex", ...consent).status, 0);
  const antigravity = ["--cli", "agy", "--role", "antigravity", "--all"];
  const requested = run(...antigravity);
  assert.equal(requested.status, 1);
  assert.match(requested.stderr, /追加原文を要求しました/);
  assert.equal(run(...antigravity).status, 0);
  const beforeNoop = snapshots().length;
  const noop = run(...antigravity);
  assert.equal(noop.status, 0);
  assert.match(noop.stdout, /この段階で実行できる未完了分はありません/);
  assert.equal(snapshots().length, beforeNoop);

  const reading = snapshots().find((s) => s.role === "reading");
  const codex = snapshots().find((s) => s.role === "codex");
  const [firstReview, extraReview] = snapshots().filter(
    (s) => s.role === "antigravity",
  );
  assert.deepEqual(reading.files, ["graph.json", "task.json"]);
  assert.deepEqual(reading.graphNodes.sort(), ["n0", "n1", "n2", "n3"]);
  assert.deepEqual(codex.bookNodes.sort(), ["n0", "n1", "n2", "n3"]);
  assert.deepEqual(codex.evidence, texts.map((_, i) => `c${i}.s01.p01.b01`));
  assert.deepEqual(codex.coverage, []);
  assert.ok(codex.files.includes("claims.json"));
  assert.equal(
    codex.files.filter((file) => /^c\d+/.test(file)).length,
    0,
  );
  assert.deepEqual(firstReview.files.filter((file) => file.endsWith(".png")), []);
  assert.deepEqual(extraReview.files.filter((file) => file.endsWith(".png")), [
    "4.png",
  ]);
});

test("トークン最適化: clean重複除去、claudeの軽量単一ターン起動、原稿を引数に載せない", (t) => {
  const cwd = fixture();
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const root = cwd + "/books/20261216_架空/work/demo/v1/reviews/";
  const run = (...args) =>
    spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("book-review.mjs", import.meta.url)),
        "架空",
        ...args,
      ],
      {
        cwd,
        encoding: "utf8",
        env: { ...process.env, PATH: cwd + ":/usr/bin:/bin" },
      },
    );
  assert.equal(run().status, 0);
  const status = () => read(root + "status.json");
  const dir = cwd + "/" + status().dir + "/";
  const service = {
    authorized: true,
    available: true,
    version: "1",
    destination: "fixture",
  };
  save(dir + "availability.json", {
    codex: { ...service, available: false },
    claude: service,
    antigravity: service,
  });
  for (const cli of ["claude", "agy"])
    writeFileSync(
      cwd + "/" + cli,
      `#!${process.execPath}
const fs=require('fs'), args=process.argv.slice(2);
if(args.includes('--version')){console.log("1");process.exit()}
const t=JSON.parse(fs.readFileSync('task.json','utf8'));
const stdin=fs.readFileSync(0,'utf8');
const prompt=args[args.indexOf('-p')+1];
const record={
  cli:${JSON.stringify(cli)},
  role:t.role,
  chapter:t.chapter,
  args,
  prompt,
  stdin,
  blocks:fs.existsSync('blocks.jsonl')?fs.readFileSync('blocks.jsonl','utf8').trim().split('\\n').map(l=>JSON.parse(l)):null,
  source:fs.existsSync('source.json')?JSON.parse(fs.readFileSync('source.json','utf8')):null,
  bookSources:fs.existsSync('book.json')?JSON.parse(fs.readFileSync('book.json','utf8')).sources.map(s=>s.id):null,
};
fs.appendFileSync(${JSON.stringify(cwd + "/opt.jsonl")}, JSON.stringify(record)+'\\n');
const body={completed:true,summary:"架空"};
if(t.role==='extract') body.claims=Object.fromEntries(t.blocks.map(b=>[b,'主張']));
else if(t.role==='reading') body.answers=['1','2','3','4'];
else { body.sourceChecked=true; body.mainArgumentsChecked=true; body.unchecked=[]; body.checks=(t.watchItems||[]).map(id=>({id,verdict:'ok',block:'c0.s01.p01.b01',quoteRange:[0,3],note:'照合済み'})); body.findings=[]; if(t.role==='reader'){body.grades=['正確','正確','原著に例なし','正確'];body.misattributed=0;} }
const text=JSON.stringify(body);
if(args.includes('--log-file')){
  fs.writeFileSync(args[args.indexOf('--log-file')+1],'Propagating selected model override to backend: label="fixture-agy"');
  console.log(JSON.stringify({event:'result',result:{conversation_id:t.input,status:'SUCCESS',response:text}}));
}else{
  console.log(JSON.stringify({session_id:t.input,modelUsage:{fixture:{}},result:text,is_error:false}));
}
`,
      { mode: 0o700 },
    );
  const consent = ["--consent", "本人が代替に同意"];
  assert.equal(
    run("--cli", "claude", "--role", "extract", ...consent).status,
    0,
  );
  assert.equal(run("--cli", "claude", "--role", "reading").status, 0);
  assert.equal(run("--cli", "claude", "--role", "claude").status, 0);
  assert.equal(run("--cli", "agy", "--role", "codex", ...consent).status, 0);

  const recs = readFileSync(cwd + "/opt.jsonl", "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  const claudeExtract = recs.find(
    (r) => r.cli === "claude" && r.role === "extract",
  );
  const claudeReading = recs.find(
    (r) => r.cli === "claude" && r.role === "reading",
  );
  const claudeVerify = recs.find(
    (r) => r.cli === "claude" && r.role === "claude",
  );
  const agyCodex = recs.find((r) => r.cli === "agy" && r.role === "codex");

  for (const r of [claudeExtract, claudeReading, claudeVerify]) {
    assert.ok(
      r.args.includes("--safe-mode"),
      "expected --safe-mode for " + r.role,
    );
    assert.ok(
      r.args.includes("--system-prompt"),
      "expected --system-prompt for " + r.role,
    );
  }
  assert.equal(
    claudeExtract.args[claudeExtract.args.indexOf("--tools") + 1],
    "",
  );
  assert.equal(
    claudeReading.args[claudeReading.args.indexOf("--tools") + 1],
    "",
  );
  assert.equal(claudeVerify.args[claudeVerify.args.indexOf("--tools") + 1], "");

  assert.match(claudeReading.prompt + claudeReading.stdin, /graph\.json/);
  assert.match(claudeReading.prompt + claudeReading.stdin, /"nodes"/);
  assert.match(claudeVerify.prompt + claudeVerify.stdin, /--- blocks\.jsonl ---/);
  assert.doesNotMatch(claudeVerify.stdin.split("--- task.json ---")[1], /"blocks"|"ids"|"quotes"/);
  assert.ok(
    claudeVerify.stdin.indexOf("--- book.json ---") <
      claudeVerify.stdin.indexOf("--- task.json ---"),
    "shared book.json must precede task.json for prompt cache",
  );
  assert.ok(
    claudeVerify.stdin.indexOf("--- blocks.jsonl ---") <
      claudeVerify.stdin.indexOf("--- task.json ---"),
    "shared blocks.jsonl must precede task.json for prompt cache",
  );
  assert.doesNotMatch(agyCodex.prompt, /"nodes"/);
  assert.doesNotMatch(claudeReading.prompt, /"nodes"/);
  assert.doesNotMatch(claudeExtract.prompt, /青い種/);

  const b0 = claudeExtract.source.blocks.find(
    (b) => b.block === "c0.s01.p01.b01",
  );
  const b1 = claudeExtract.source.blocks.find(
    (b) => b.block === "c1.s01.p01.b01",
  );
  assert.ok("clean" in b0, "c0 has newline so clean !== raw and must be kept");
  assert.ok(!("clean" in b1), "c1 has clean === raw so clean must be omitted");
  assert.ok(!("flags" in b1), "empty flags must be omitted");

  assert.deepEqual(claudeVerify.bookSources.sort(), ["s0", "s1"]);
});

test("96KB超のテキスト専用入力はclaudeへstdin経由で渡し、agyは引数膨張を避けてファイル参照に留める", (t) => {
  const cwd = fixture();
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const base = cwd + "/books/20261216_架空/";
  const work = "work/demo/v2";
  const big = "あ".repeat(36000);
  const put = (name, value) =>
    writeFileSync(
      base + name,
      typeof value === "string" ? value : JSON.stringify(value),
    );
  const sha256 = createHash("sha256").update("1.png").digest("hex");
  rmSync(base + "PNG/2.png");
  put("PNG/1.png", "1.png");
  put("OCR/checked/" + sha256 + ".json", {
    source: "1.png",
    sha256,
    text: big,
    notes: [],
    corrections: [],
    unresolved: [],
    status: "checked",
  });
  put("OCR/text.txt", big);
  put("OCR/source-map.json", [
    { source: "1.png", sha256, start: 0, end: big.length },
  ]);
  put("map.json", {
    id: "demo",
    version: 2,
    chapters: [{ id: "c0", parts: [{ start: 0 }] }],
  });
  const structRun = () =>
    spawnSync(
      process.execPath,
      [
        fileURLToPath(
          new URL(
            "../.agents/skills/book-structure/scripts/run.mjs",
            import.meta.url,
          ),
        ),
        "架空",
      ],
      { cwd, encoding: "utf8" },
    );
  structRun();
  const saveDraft = (file, data) =>
    put(work + "/" + file + ".json", {
      input: read(base + work + "/pending.json")[file],
      ...data,
    });
  const block = "c0.s01.p01.b01";
  saveDraft("c0", {
    claims: [
      {
        id: "n0",
        text: big,
        title: "主張",
        origin: "paraphrase",
        children: [],
        refs: ["s0"],
      },
      {
        id: "n1",
        text: "別の主張",
        title: "補足",
        origin: "paraphrase",
        children: [],
        refs: ["s0"],
      },
    ],
    relations: [
      {
        id: "e0",
        scope: "root",
        kind: "根拠",
        parents: ["n0"],
        target: "n1",
        origin: "synthesis",
        reason: "支持",
        refs: ["s0"],
      },
    ],
    terms: [],
    issues: [],
    unresolved: [],
    sources: [
      {
        id: "s0",
        chapter: "章なし",
        section: "節なし",
        page: null,
        block,
        quote: "あああああ",
      },
    ],
    coverage: [{ block, status: "採用", ids: ["n0", "n1"] }],
  });
  structRun();
  saveDraft("merge", {
    book: {
      id: "demo",
      version: 2,
      title: "架空",
      author: "架空",
      edition: "改訂版",
      categories: ["試験"],
      overview: "長文",
      thesis: "長文",
      fictional: true,
      cover: null,
    },
    roots: ["n0", "n1"],
    unresolved: [],
    previous: [],
  });
  assert.equal(structRun().status, 0);

  const root = base + work + "/reviews/";
  const run = (...args) =>
    spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("book-review.mjs", import.meta.url)),
        "架空",
        ...args,
      ],
      {
        cwd,
        encoding: "utf8",
        env: { ...process.env, PATH: cwd + ":/usr/bin:/bin" },
      },
    );
  assert.equal(run().status, 0);
  const dir = cwd + "/" + read(root + "status.json").dir + "/";
  const service = {
    authorized: true,
    available: true,
    version: "1",
    destination: "fixture",
  };
  save(dir + "availability.json", {
    codex: { ...service, available: false },
    claude: service,
    antigravity: service,
  });
  for (const cli of ["claude", "agy"])
    writeFileSync(
      cwd + "/" + cli,
      `#!${process.execPath}
const fs=require('fs'), args=process.argv.slice(2);
if(args.includes('--version')){console.log("1");process.exit()}
const t=JSON.parse(fs.readFileSync('task.json','utf8'));
const stdin=fs.readFileSync(0,'utf8');
const prompt=args[args.indexOf('-p')+1];
fs.appendFileSync(${JSON.stringify(cwd + "/big.jsonl")}, JSON.stringify({
  cli:${JSON.stringify(cli)}, role:t.role, chapter:t.chapter,
  promptBytes:Buffer.byteLength(prompt), stdinBytes:Buffer.byteLength(stdin),
  tools: args.includes('--tools') ? args[args.indexOf('--tools')+1] : null
})+'\\n');
const body={completed:true,summary:"架空"};
if(t.role==='extract') body.claims=Object.fromEntries(t.blocks.map(b=>[b,'主張']));
else if(t.role==='reading') body.answers=['1','2','3','4'];
else { body.sourceChecked=true; body.mainArgumentsChecked=true; body.unchecked=[]; body.checks=(t.watchItems||[]).map(id=>({id,verdict:'ok',block:'c0.s01.p01.b01',quoteRange:[0,3],note:'照合済み'})); body.findings=[]; if(t.role==='reader'){body.grades=['正確','正確','原著に例なし','正確'];body.misattributed=0;} }
const text=JSON.stringify(body);
if(args.includes('--log-file')){
  fs.writeFileSync(args[args.indexOf('--log-file')+1],'Propagating selected model override to backend: label="fixture-agy"');
  console.log(JSON.stringify({event:'result',result:{conversation_id:t.input,status:'SUCCESS',response:text}}));
}else{
  console.log(JSON.stringify({session_id:t.input,modelUsage:{fixture:{}},result:text,is_error:false}));
}
`,
      { mode: 0o700 },
    );
  const consent = ["--consent", "本人が代替に同意"];
  assert.equal(run("--cli", "agy", "--role", "extract", ...consent).status, 0);
  assert.equal(run("--cli", "claude", "--role", "reading").status, 0);
  assert.equal(run("--cli", "claude", "--role", "claude").status, 0);
  assert.equal(run("--cli", "agy", "--role", "codex", ...consent).status, 0);
  const recs = readFileSync(cwd + "/big.jsonl", "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  const c = recs.find((r) => r.cli === "claude" && r.role === "claude");
  const a = recs.find((r) => r.cli === "agy" && r.role === "codex");
  assert.equal(c.tools, "");
  assert.ok(
    c.promptBytes < 4000,
    `expected short -p for claude >96KB, got ${c.promptBytes}`,
  );
  assert.ok(
    c.stdinBytes > 96 * 1024,
    `expected >96KB stdin for claude, got ${c.stdinBytes}`,
  );
  assert.ok(
    a.promptBytes < 4000,
    `expected short -p for agy >96KB, got ${a.promptBytes}`,
  );
  assert.equal(a.stdinBytes, 0);
});

test("Unit 1: needBlocks要求は上限1回まで許可し、2回目の要求は上限超過で保留する", (t) => {
  const cwd = fixture();
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const root = cwd + "/books/20261216_架空/work/demo/v1/reviews/";
  const run = (...args) =>
    spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("book-review.mjs", import.meta.url)),
        "架空",
        ...args,
      ],
      {
        cwd,
        encoding: "utf8",
        env: { ...process.env, PATH: cwd + ":/usr/bin:/bin" },
      },
    );
  assert.equal(run().status, 0);
  const status = () => read(root + "status.json");
  const dir = cwd + "/" + status().dir + "/";
  const service = {
    authorized: true,
    available: true,
    version: "1",
    destination: "fixture",
  };
  save(dir + "availability.json", {
    codex: { ...service, available: false },
    claude: service,
    antigravity: service,
  });
  for (const cli of ["claude", "agy"])
    writeFileSync(
      cwd + "/" + cli,
      `#!${process.execPath}
const fs=require('fs'), args=process.argv.slice(2);
if(args.includes('--version')){console.log("1");process.exit()}
const t=JSON.parse(fs.readFileSync('task.json','utf8'));
let body;
if(t.role==='extract') body={completed:true,summary:"架空",claims:Object.fromEntries(t.blocks.map(b=>[b,'主張']))};
else if(t.role==='reading') body={completed:true,summary:"架空",answers:['1','2','3','4']};
else if(t.role==='claude'){
  body={completed:false,needBlocks:[t.extraContext.length?'c1.s01.p01.b01':'c0.s01.p01.b01']};
} else body={completed:true,summary:"架空",sourceChecked:true,mainArgumentsChecked:true,unchecked:[],checks:(t.watchItems||[]).map(id=>({id,verdict:'ok',block:'c0.s01.p01.b01',quoteRange:[0,3],note:'照合済み'})),findings:[]};
const text=JSON.stringify(body);
if(args.includes('--log-file')){
  fs.writeFileSync(args[args.indexOf('--log-file')+1],'Propagating selected model override to backend: label="fixture-agy"');
  console.log(JSON.stringify({event:'result',result:{conversation_id:t.input,status:'SUCCESS',response:text}}));
}else{
  console.log(JSON.stringify({session_id:t.input,modelUsage:{fixture:{}},result:text,is_error:false}));
}
`,
      { mode: 0o700 },
    );
  const consent = ["--consent", "本人が代替に同意"];
  for (let guard = 0; guard < 10; guard++) {
    const p = read(dir + "progress.json");
    if (p.tasks.some((x) => x.role === "claude" && p.missing.includes(x.file)))
      break;
    const next = p.tasks.find((x) => p.missing.includes(x.file));
    const cli = next.role === "extract" ? "agy" : "claude";
    const extra = next.role === "extract" ? consent : [];
    assert.equal(run("--cli", cli, "--role", next.role, ...extra).status, 0);
  }
  const first = run("--cli", "claude", "--role", "claude");
  assert.equal(first.status, 1);
  assert.match(first.stderr, /追加原文を要求しました/);
  const second = run("--cli", "claude", "--role", "claude");
  assert.equal(second.status, 1);
  assert.match(second.stderr, /追加原文の要求上限（1回）を超えました/);
});

test("機械化エンドツーエンド: --probe/--init-availability/--route/quoteRange自動算出/--triage/--apply-decisionで完走し、--with-imagesでPNG添付を切り替えられる", (t) => {
  const cwd = fixture();
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const base = cwd + "/books/20261216_架空/";
  const work = base + "work/demo/v1/";
  const root = work + "reviews/";
  const run = (...args) =>
    spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("book-review.mjs", import.meta.url)),
        ...args,
      ],
      {
        cwd,
        encoding: "utf8",
        env: { ...process.env, PATH: cwd + ":/usr/bin:/bin" },
      },
    );
  for (const cli of ["claude", "agy"])
    writeFileSync(
      cwd + "/" + cli,
      `#!${process.execPath}
const fs=require('fs'), args=process.argv.slice(2);
if(args.includes('--version')){console.log("2.0.0");process.exit()}
const t=JSON.parse(fs.readFileSync('task.json','utf8'));
const files=fs.readdirSync('.').sort();
fs.appendFileSync(${JSON.stringify(cwd + "/e2e.jsonl")}, JSON.stringify({
  cli:${JSON.stringify(cli)}, role:t.role, files,
  taskKeys: Object.keys(t).sort(),
  effort: args.includes('--effort') ? args[args.indexOf('--effort')+1] : null,
  tools: args.includes('--tools') ? args[args.indexOf('--tools')+1] : null,
})+'\\n');
const body={completed:true,summary:"架空"};
if(t.role==='extract') body.claims=Object.fromEntries(t.blocks.map(b=>[b,'主張']));
else if(t.role==='reading') body.answers=['1','2','3','4'];
else {
  body.sourceChecked=true;
  body.mainArgumentsChecked=true;
  body.unchecked=[];
  body.checks=(t.watchItems||[]).map(id=>({id,verdict:'ok',block:'c0.s01.p01.b01',quote:'寒さに強い',note:'原文一致'}));
  body.findings=t.role==='codex'
    ? [{id:'A-skel-1',severity:'major',target:'n0',blocks:['c0.s01.p01.b01'],finding:'見出し改善',evidence:'寒さに強い',fix:'耐寒性に変更'}]
    : [];
  if(t.role==='reader'){
    body.grades=['正確','正確','原著に例なし','正確'];
    body.misattributed=0;
  }
}
const text=JSON.stringify(body);
if(args.includes('--log-file')){
  fs.writeFileSync(args[args.indexOf('--log-file')+1],'Propagating selected model override to backend: label="fixture-agy"');
  console.log(JSON.stringify({event:'result',result:{conversation_id:t.input,status:'SUCCESS',response:text,num_turns:1,duration_seconds:1.2,usage:{input_tokens:100,cache_read_tokens:20,output_tokens:50,thinking_tokens:10,total_tokens:150}}}));
}else{
  console.log(JSON.stringify({session_id:t.input,modelUsage:{'fixture-claude':{}},result:text,is_error:false,num_turns:1,duration_ms:500,usage:{input_tokens:10,cache_creation_input_tokens:200,cache_read_input_tokens:0,output_tokens:40,output_tokens_details:{thinking_tokens:5}}}));
}
`,
      { mode: 0o700 },
    );

  const probed = run("--probe");
  assert.equal(probed.status, 0, probed.stderr);
  const probeData = JSON.parse(probed.stdout);
  assert.equal(probeData.claude.available, true);
  assert.equal(probeData.antigravity.available, true);
  assert.equal(probeData.claude.version, "2.0.0");

  const init = run("架空", "--init-availability", "--authorize", "claude,agy");
  assert.equal(init.status, 0, init.stderr);
  const dir = cwd + "/" + read(root + "status.json").dir + "/";
  const roster = read(dir + "availability.json");
  assert.equal(roster.claude.authorized, true);
  assert.equal(roster.antigravity.authorized, true);
  assert.equal(roster.codex.authorized, false);

  const routed = run(
    "架空",
    "--route",
    "extract=claude,reading=agy,codex=claude,claude=claude,antigravity=agy,reader=agy",
    "--effort-map",
    "extract=low,reading=low,default=medium",
    "--consent",
    "本人が一括代替に同意",
  );
  assert.equal(routed.status, 0, routed.stderr + routed.stdout);
  assert.equal(read(root + "status.json").state, "修正待ち");

  const calls = readFileSync(cwd + "/e2e.jsonl", "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.equal(calls.length, 6);
  const extCall = calls.find((c) => c.role === "extract");
  assert.equal(extCall.effort, "low");
  assert.equal(extCall.tools, "");
  assert.deepEqual(extCall.files.filter((f) => f.endsWith(".png")), []);
  const claudeCall = calls.find((c) => c.role === "claude");
  assert.equal(claudeCall.effort, "medium");
  assert.ok(!claudeCall.taskKeys.includes("ids"));
  assert.ok(!claudeCall.taskKeys.includes("blocks"));
  assert.ok(!claudeCall.taskKeys.includes("quotes"));

  const usageLines = readFileSync(dir + "usage.jsonl", "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.equal(usageLines.length, 6);
  assert.ok(usageLines.every((u) => u.payloadBytes > 0 && u.usage.outputTokens > 0));

  const triageRes = run("架空", "--triage");
  assert.equal(triageRes.status, 0, triageRes.stderr);
  assert.doesNotMatch(triageRes.stdout, /寒さ|青い種/);
  const triageMeta = JSON.parse(triageRes.stdout.trim().split("\n").at(-1));
  assert.equal(triageMeta.findingsCount, 1);

  const book = read(work + "book.json");
  const patchFile = cwd + "/patch.json";
  writeFileSync(
    patchFile,
    JSON.stringify({
      editor: "editor-auto",
      rationale: "原文と照合し見出しを修正",
      sourceChecked: true,
      warningsChecked: true,
      mappingChecked: true,
      unresolved: [],
      items: [
        {
          id: "A-skel-1",
          severity: "major",
          action: "accept",
          reason: "原文の表現に合わせる",
          diff: "n0.title を修正",
          affected: ["n0"],
        },
      ],
      patch: {
        upsert: {
          nodes: [{ ...book.nodes[0], title: "耐寒性" }],
        },
      },
    }),
  );
  const applied = run("架空", "--apply-decision", patchFile);
  assert.equal(applied.status, 0, applied.stderr + applied.stdout);
  assert.equal(read(root + "status.json").state, "登録可");
  const ready = read(base + "review-ready.json");
  assert.equal(read(cwd + "/" + ready.round + "/book.json").nodes[0].title, "耐寒性");
});

test("--with-images を指定した extract は PNG を添付し、claude に --tools Read を渡す", (t) => {
  const cwd = fixture();
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const root = cwd + "/books/20261216_架空/work/demo/v1/reviews/";
  const run = (...args) =>
    spawnSync(
      process.execPath,
      [fileURLToPath(new URL("book-review.mjs", import.meta.url)), ...args],
      { cwd, encoding: "utf8", env: { ...process.env, PATH: cwd + ":/usr/bin:/bin" } },
    );
  assert.equal(run("架空").status, 0);
  const dir = cwd + "/" + read(root + "status.json").dir + "/";
  const service = { authorized: true, available: true, version: "1", destination: "fixture" };
  save(dir + "availability.json", { codex: service, claude: service, antigravity: service });
  writeFileSync(
    cwd + "/claude",
    `#!${process.execPath}
const fs=require('fs'), args=process.argv.slice(2);
if(args.includes('--version')){console.log("1");process.exit()}
const t=JSON.parse(fs.readFileSync('task.json','utf8'));
fs.writeFileSync(${JSON.stringify(cwd + "/img-check.json")}, JSON.stringify({
  pngs: fs.readdirSync('.').filter(f => f.endsWith('.png')).sort(),
  tools: args[args.indexOf('--tools')+1],
}));
const result=JSON.stringify({completed:true,summary:"架空",claims:Object.fromEntries(t.blocks.map(b=>[b,'主張']))});
console.log(JSON.stringify({session_id:t.input,modelUsage:{fixture:{}},result,is_error:false}));
`,
    { mode: 0o700 },
  );
  assert.equal(
    run("架空", "--cli", "claude", "--role", "extract", "--consent", "同意", "--with-images").status,
    0,
  );
  const rec = read(cwd + "/img-check.json");
  assert.deepEqual(rec.pngs, ["1.png", "2.png"]);
  assert.equal(rec.tools, "Read");
});
