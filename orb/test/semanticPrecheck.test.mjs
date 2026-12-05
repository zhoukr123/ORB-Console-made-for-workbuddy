import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { CODE, TASKS, HARD_GATES, createSemanticPrecheck } from "../semanticPrecheck.mjs";

const ORB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (name) => fs.readFileSync(path.join(ORB, name), "utf8");
const gates = { permissionOk: true, credentialOk: true, stopOk: true, artifactOk: true };

test("硬闸缺一即拒，judge 根本没有执行机会", async () => {
  let calls = 0;
  const p = createSemanticPrecheck({
    judge: () => { calls++; return { decision: "accept" }; },
  });
  for (const key of HARD_GATES) {
    const r = await p.evaluate({ task: TASKS.SEARCH_RERANK, gates: { ...gates, [key]: false } });
    assert.equal(r.code, CODE.HARD_GATE_BLOCKED);
    assert.deepEqual(r.blockedGates, [key]);
    assert.equal(r.judgeCalled, false);
  }
  const missing = await p.evaluate({ task: TASKS.SEARCH_RERANK, gates: {} });
  assert.equal(missing.code, CODE.HARD_GATE_BLOCKED);
  assert.equal(missing.blockedGates.length, HARD_GATES.length);
  assert.equal(calls, 0, "硬闸失败时 judge 不许执行");
});

test("白名单外的任务不进 judge", async () => {
  let calls = 0;
  const p = createSemanticPrecheck({ judge: () => { calls++; return { decision: "accept" }; } });
  const r = await p.evaluate({ task: "desktop.execute", gates });
  assert.equal(r.code, CODE.TASK_NOT_ALLOWED);
  assert.equal(calls, 0);
});

test("预算有界：超限后拒绝，不再调用 judge", async () => {
  let calls = 0;
  const audit = [];
  const p = createSemanticPrecheck({
    judge: () => { calls++; return { decision: "accept", reasonCode: "fresh" }; },
    maxCalls: 2, windowMs: 60_000, audit: (e) => audit.push(e),
  });
  const first = await p.evaluate({ task: TASKS.SEARCH_RERANK, gates });
  assert.equal(first.ok, true);
  assert.equal(first.advisoryOnly, true, "语义前置只给建议，不执行动作");
  assert.equal((await p.evaluate({ task: TASKS.SEARCH_RERANK, gates })).ok, true);
  const third = await p.evaluate({ task: TASKS.SEARCH_RERANK, gates });
  assert.equal(third.code, CODE.BUDGET_EXHAUSTED);
  assert.equal(calls, 2);
  assert.equal(audit.length, 3);
});

test("judge 异常 / 超时 / 坏回执全部 fail-closed", async () => {
  const throws = createSemanticPrecheck({ judge: () => { throw new Error("boom"); } });
  assert.equal((await throws.evaluate({ task: TASKS.NOTE_ROUTE, gates })).code, CODE.JUDGE_FAILED);

  const hangs = createSemanticPrecheck({
    judge: () => new Promise(() => {}), timeoutMs: 5,
  });
  assert.equal((await hangs.evaluate({ task: TASKS.NOTE_ROUTE, gates })).code, CODE.JUDGE_TIMEOUT);

  const bad = createSemanticPrecheck({ judge: () => ({ decision: "whatever" }) });
  assert.equal((await bad.evaluate({ task: TASKS.NOTE_ROUTE, gates })).code, CODE.BAD_JUDGE_RESULT);

  const none = createSemanticPrecheck({ judge: null });
  assert.equal((await none.evaluate({ task: TASKS.NOTE_ROUTE, gates })).code, CODE.NO_JUDGE);
});

test("审计只记元信息，候选原文不落事件", async () => {
  const events = [];
  const secret = "客户A-192.168.1.7-报错原文";
  const p = createSemanticPrecheck({
    judge: () => ({ decision: "reject", reasonCode: "irrelevant" }),
    audit: (e) => events.push(e),
  });
  const r = await p.evaluate({
    task: TASKS.SEARCH_RERANK, gates,
    candidates: [{ title: secret, snippet: secret }], context: { prompt: secret },
  });
  assert.equal(r.ok, false);
  assert.equal(r.code, CODE.JUDGE_FAILED);
  assert.equal(r.reasonCode, "irrelevant");
  assert.ok(!JSON.stringify(events).includes(secret));
  assert.ok(events.every((e) => e.rawOmitted === true));
});

test("桥接线：默认无 judge、审计走 logBus、ops 动作可调用", () => {
  const bridge = read("bridge.mjs");
  assert.match(bridge, /import \{ createSemanticPrecheck \} from "\.\/semanticPrecheck\.mjs"/);
  assert.match(bridge, /const semanticPrecheck = createSemanticPrecheck\(\{/);
  assert.match(bridge, /judge: null/);
  assert.match(bridge, /message: `semantic\.precheck task=/);
  assert.match(bridge, /case "semantic\.precheck": out\.data = await semanticPrecheck\.evaluate/);
  assert.match(bridge, /"semantic\.precheck", "descriptor\.validate"/);

  const pack = read("pack.cjs");
  assert.match(pack, /semanticPrecheck\.mjs/);
});
