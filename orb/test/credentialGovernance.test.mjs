import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  CODE, redactText, sanitizeReceipt, findCredentials, validateCliArgs, selfTest,
} from "../credentialGovernance.mjs";
import { createLogBus } from "../logBus.mjs";
import { createCredentialProvider } from "../searchCredentials.mjs";

const ORB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("脱敏守卫反例自检：原值消失、安全参数不被误杀", () => {
  const st = selfTest();
  assert.equal(st.ok, true);
  assert.equal(st.leaks.ok, true);
  assert.equal(st.cliBad, true);
  assert.equal(st.cliGood, true);
});

test("redactText：apiKey/password/token/sk-/Bearer 三类位置全部脱敏", () => {
  const src = [
    "日志 apiKey=sk-abcdef123456 token=SECRET123",
    "文档 password: \"hunter2\"；Bearer abcdef123456",
    "回执 {\"apiKey\":\"sk-abcdef123456\"}",
  ];
  const out = src.map(redactText);
  for (const secret of ["sk-abcdef123456", "SECRET123", "hunter2", "abcdef123456"]) {
    assert.ok(!out.join("\n").includes(secret), "原值不得出现在脱敏后文本: " + secret);
  }
  assert.ok(out.every((s) => s.includes("[redact:")));
  assert.equal(findCredentials(out).ok, true);
  assert.equal(redactText("普通文本没有问题"), "普通文本没有问题");
});

test("sanitizeReceipt：敏感键整键替换，普通字段保留，深层对象也脱敏", () => {
  const receipt = {
    ok: true,
    model: "sage-A1.5",
    apiKey: "sk-abcdef123456",
    nested: { password: "hunter2", message: "token=SECRET123", keep: "visible" },
    list: [{ token: "Bearer abcdef123456" }, "ok"],
  };
  const out = sanitizeReceipt(receipt);
  assert.equal(out.ok, true);
  assert.equal(out.model, "sage-A1.5");
  assert.match(out.apiKey, /^\[redact:/);
  assert.match(out.nested.password, /^\[redact:/);
  assert.match(out.nested.message, /^\[redact:/, "整段 token=VALUE 被摘要，和 logBus 口径一致");
  assert.equal(out.nested.keep, "visible");
  assert.match(out.list[0].token, /^\[redact:/);
  assert.equal(findCredentials([JSON.stringify(out)]).ok, true);
  assert.deepEqual(sanitizeReceipt({ a: [1, 2] }), { a: [1, 2] });
});

test("findCredentials：命中只报类型与位置，不回显原值", () => {
  const r = findCredentials(["token=SECRET123", "token=ANOTHER_SECRET"]);
  assert.equal(r.ok, false);
  assert.equal(r.code, CODE.LEAK);
  assert.ok(r.hits.length >= 2);
  assert.ok(r.hits.every((h) => !("value" in h)));
  assert.ok(!JSON.stringify(r).includes("SECRET123"));
  assert.ok(!JSON.stringify(r).includes("ANOTHER_SECRET"));
});

test("validateCliArgs：拒绝 argv 里的凭据，放行模型/路径参数", () => {
  assert.equal(validateCliArgs(["-p", "--model", "sage-A1.5", "--no-session-persistence"]).ok, true);
  assert.equal(validateCliArgs(["--system-prompt-file=/etc/passwd"]).ok, true);
  assert.equal(validateCliArgs(["--api-key", "sk-abcdef123456"]).code, CODE.CLI_ARG);
  assert.equal(validateCliArgs(["--token=SECRET123"]).ok, false);
  assert.equal(validateCliArgs(["Authorization: Bearer abcdef123456"]).ok, false);
  const blocked = validateCliArgs(["--api-key", "sk-abcdef123456"]);
  assert.ok(!JSON.stringify(blocked).includes("sk-abcdef123456"));
  /* 连续调用不能被全局正则的 lastIndex 带偏。 */
  assert.equal(validateCliArgs(["--password=hunter2"]).ok, false);
  assert.equal(validateCliArgs(["--model", "sage-A1.5"]).ok, true);
});

test("三处位置：日志 / 文档 / 回执都查得到泄漏、遮得住原值", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orb-cred-gov-"));
  try {
    const rawLog = "login apiKey=sk-abcdef123456 password: \"hunter2\" token=SECRET123";
    const bus = createLogBus({ dir, now: () => 1000 });
    assert.equal(bus.write({ category: "task", level: "info", message: rawLog }).ok, true);
    await bus.flush();
    const logText = fs.readFileSync(path.join(dir, "19700101.task.jsonl"), "utf8");

    const docText = redactText("# 配置\napiKey: sk-abcdef123456\npassword: hunter2");
    const receiptText = JSON.stringify(sanitizeReceipt({ token: "SECRET123", sk: "sk-abcdef123456" }));

    assert.equal(findCredentials([rawLog, docText.replace(/^#.*$/gm, ""), receiptText]).ok, false,
      "原始样本必须能被抓到，否则守卫是假的");
    for (const secret of ["sk-abcdef123456", "hunter2", "SECRET123"]) {
      assert.ok(!logText.includes(secret), "日志残留: " + secret);
      assert.ok(!docText.includes(secret), "文档残留: " + secret);
      assert.ok(!receiptText.includes(secret), "回执残留: " + secret);
    }
    assert.ok(logText.includes("[redact:"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("凭据来源 describe 不回显 key，运行时没有把 key 拼进命令行的新路径", () => {
  const src = fs.readFileSync(path.join(ORB, "searchCredentials.mjs"), "utf8");
  assert.match(src, /dshCredentialUsed: false/);
  const withKey = createCredentialProvider({
    enabled: true, source: "env", env: { ORB_SEARCH_API_KEY: "sk-abcdef123456" },
  });
  assert.equal(withKey.resolve().hasKey, true);
  assert.ok(!JSON.stringify(withKey.describe()).includes("sk-abcdef123456"));

  const bridge = fs.readFileSync(path.join(ORB, "bridge.mjs"), "utf8");
  const bg = fs.readFileSync(path.join(ORB, "backgroundEngine.mjs"), "utf8");
  for (const [name, code] of [["bridge", bridge], ["backgroundEngine", bg]]) {
    assert.doesNotMatch(code, /--api[-_]?key|--token\b|--password\b/, name + " 不许新增命令行凭据参数");
  }
});

test("生产接线：日志 / 文档 / 回执 / argv 四处真的 import 并调用统一口径", () => {
  const read = (f) => fs.readFileSync(path.join(ORB, f), "utf8");
  const logBus = read("logBus.mjs");
  assert.match(logBus, /import \{ redactText \} from "\.\/credentialGovernance\.mjs"/);
  assert.match(logBus, /let s = redactText\(text\)/);

  const doc = read("searchOrchestrator.mjs");
  assert.match(doc, /import \{ redactText \} from "\.\/credentialGovernance\.mjs"/);
  assert.match(doc, /markdown: redactText\(renderMarkdown\(/);

  const kinds = read("actionKinds.mjs");
  assert.match(kinds, /import \{ redactText \} from "\.\/credentialGovernance\.mjs"/);
  assert.match(kinds, /return redactText\('没做成'/);

  const bridge = read("bridge.mjs");
  assert.match(bridge, /import \{ validateCliArgs \} from "\.\/credentialGovernance\.mjs"/);
  assert.match(bridge, /const guard = validateCliArgs\(argv\)/);
});

test("行为：文档产物与回执正文不再把原值带出去", async () => {
  const { buildSearchDoc } = await import("../searchOrchestrator.mjs");
  const { receiptText } = await import("../actionKinds.mjs");
  const doc = buildSearchDoc("apiKey=sk-doc123456", {
    ok: true,
    results: [{
      url: "https://example.com/article",
      title: "token=SECRET-DOC",
      snippet: "password: hunter2doc",
      source: "example.com",
    }],
  });
  assert.equal(doc.ok, true, "样本必须真的生成产物，否则这条测试是空的");
  for (const secret of ["sk-doc123456", "SECRET-DOC", "hunter2doc"]) {
    assert.ok(!doc.markdown.includes(secret), "文档残留: " + secret);
  }
  const receipt = receiptText("tab.open", { dispatched: false, code: "token=SECRET-RECEIPT" });
  assert.ok(!receipt.includes("SECRET-RECEIPT"), "回执残留了外部错误码里的 key");
});

test("行为：日志总线接上统一口径后，GitHub / 套件 token 也不再原样落盘", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orb-cred-gov-log-"));
  try {
    const bus = createLogBus({ dir, now: () => 1000 });
    const raw = "git ghp_abcdefghijklmnopqrstuvwxyz bearer sk-logsecret123456";
    assert.equal(bus.write({ category: "task", level: "info", message: raw }).ok, true);
    await bus.flush();
    const text = fs.readFileSync(path.join(dir, "19700101.task.jsonl"), "utf8");
    assert.ok(!text.includes("ghp_abcdefghijklmnopqrstuvwxyz"));
    assert.ok(!text.includes("sk-logsecret123456"));
    assert.ok(text.includes("[redact:"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
