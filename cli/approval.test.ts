import assert from "node:assert/strict";
import test from "node:test";
import { checkApproval } from "./approval.ts";

const hashes = { book: "a".repeat(64), blocks: "b".repeat(64), coverage: "c".repeat(64) };
const checked = { completed: true, mainArgumentsChecked: true };
const reviews = { codex: checked, claude: checked, antigravity: checked };
const record = { hashes, sourceChecked: true, reviews, findings: [] };
const finding = { id: "rev01", severity: "minor", state: "open", reason: "表記の差だけなので残す" };

test("原文の確認と全担当の検査完了、主要論証の確認を要求する", () => {
  assert.throws(() => checkApproval({ ...record, sourceChecked: false }, hashes), /原文/);
  for (const role of Object.keys(reviews)) {
    for (const result of [undefined, { ...checked, completed: false }, { ...checked, mainArgumentsChecked: "true" }]) {
      assert.throws(() => checkApproval({ ...record, reviews: { ...reviews, [role]: result } }, hashes), new RegExp(role));
    }
  }
});

test("承認した書籍、原文、段落台帳のどれが変わっても拒否する", () => {
  for (const key of Object.keys(hashes)) {
    assert.throws(() => checkApproval(record, { ...hashes, [key]: "d".repeat(64) }), /ハッシュ/);
  }
});

test("重大な指摘は解決済みに限り、軽微な指摘は残す理由があれば受け入れる", () => {
  checkApproval(record, hashes);
  checkApproval({ ...record, findings: [finding] }, hashes);
  for (const severity of ["critical", "major"]) {
    const issue = { ...finding, severity };
    assert.throws(() => checkApproval({ ...record, findings: [issue] }, hashes), /rev01/);
    checkApproval({ ...record, findings: [{ ...issue, state: "resolved", reason: "修正を再確認した" }] }, hashes);
  }
});

test("承認記録の欠落や不正な指摘を拒否する", () => {
  assert.throws(() => checkApproval(null, hashes), /承認/);
  for (const findings of [undefined, {}, [null], [{ ...finding, reason: " " }],
    [{ ...finding, severity: "unknown" }], [{ ...finding, state: "unknown" }]]) {
    assert.throws(() => checkApproval({ ...record, findings }, hashes), /指摘/);
  }
});
