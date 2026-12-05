import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  CODE, ADOPTION, decide, stopReceipt, pending, withVerdict, selfTest,
} from "../executionVerdict.mjs";

const ORB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (name) => fs.readFileSync(path.join(ORB, name), "utf8");

test("反例自检：该失败时必须失败", () => {
  const st = selfTest();
  assert.deepEqual([...st.failed], []);
  assert.equal(st.ok, true);
});

test("三段互不复代：命令成功但控件没点上，不报成功", () => {
  const r = decide({ commandOk: true, controlOk: false, businessOk: true });
  assert.equal(r.commandOk, true);
  assert.equal(r.controlOk, false);
  assert.equal(r.businessOk, true);
  assert.equal(r.ok, false);
  assert.equal(r.adoption, ADOPTION.NOT_ADOPTED);
  assert.equal(r.reasonCode, CODE.CONTROL_FAILED);
  assert.match(r.verdictText, /未采纳/);

  const b = decide({ commandOk: true, controlOk: true, businessOk: false });
  assert.equal(b.reasonCode, CODE.BUSINESS_FAILED);
  const c = decide({ commandOk: false, controlOk: true, businessOk: true });
  assert.equal(c.reasonCode, CODE.COMMAND_FAILED);
});

test("缺证据 fail-closed；pending 永不等于成功", () => {
  const empty = decide({});
  assert.deepEqual([empty.commandOk, empty.controlOk, empty.businessOk], [false, false, false]);
  assert.equal(empty.reasonCode, CODE.COMMAND_FAILED);
  const p = pending();
  assert.equal(p.ok, false);
  assert.equal(p.adoption, ADOPTION.PENDING);
  assert.equal(p.reasonCode, CODE.PENDING);
});

test("stop 回执：业务段本来为真也写已作废/未采纳", () => {
  for (const flag of [{ stopped: true }, { aborted: true }, { stale: true }]) {
    const r = stopReceipt({ ...flag, commandOk: true, controlOk: true, businessOk: true, stopReason: "急停" });
    assert.equal(r.commandOk, true, "三段要如实反映已观测到的事实");
    assert.equal(r.controlOk, true);
    assert.equal(r.businessOk, true);
    assert.equal(r.ok, false, "但被停的结果不能采纳");
    assert.equal(r.adoption, ADOPTION.NOT_ADOPTED);
    assert.equal(r.reasonCode, CODE.STOPPED_NOT_ADOPTED);
    assert.match(r.verdictText, /已作废\/未采纳/);
  }
});

test("证据归一化：exitCode / signals / ok 都能映射，且只认显式真值", () => {
  assert.equal(decide({ commandEvidence: { exitCode: 0 } }).commandOk, true);
  assert.equal(decide({ commandEvidence: { exitCode: 1 } }).commandOk, false);
  assert.equal(decide({ controlEvidence: { signals: [true, true] } }).controlOk, true);
  assert.equal(decide({ controlEvidence: { signals: [true, false] } }).controlOk, false);
  assert.equal(decide({ businessEvidence: { ok: true } }).businessOk, true);
});

test("withVerdict：嵌套 verdict 是权威，顶层三段字段同份回执可见", () => {
  const v = decide({ commandOk: true, controlOk: true, businessOk: true });
  const j = withVerdict({ id: "1", status: "done" }, v);
  assert.equal(j.verdict, v);
  assert.equal(j.commandOk, true);
  assert.equal(j.controlOk, true);
  assert.equal(j.businessOk, true);
  assert.equal(j.adoption, ADOPTION.ADOPTED);
  assert.equal(j.status, "done");
});

test("桥接线：开工 pending、完成贴 verdict、停单/清队走 stopReceipt", () => {
  const bridge = read("bridge.mjs");
  assert.match(bridge, /import \* as executionVerdict from "\.\/executionVerdict\.mjs"/);
  assert.match(bridge, /const initialVerdict = executionVerdict\.pending\(\)/);
  assert.match(bridge, /function verdictEvidenceOf\(next, opts = \{\}\)/);
  assert.match(bridge, /executionVerdict\.decide\(ev\)/);
  assert.match(bridge, /const verdict = executionVerdict\.stopReceipt\(\{ stopReason \}\)/,
    "手动停单必须写统一 stop 回执");
  assert.match(bridge, /withVerdict\(base, executionVerdict\.stopReceipt\(\{ stopReason: reason \}\)\)/,
    "急停清队也必须写统一 stop 回执");
  assert.match(bridge, /不再新建任务[\s\S]{0,600}verdict: executionVerdict\.stopReceipt/,
    "急停期间拒新工单也要带三段回执");
  assert.ok((bridge.match(/executionVerdict\.withVerdict\(/g) || []).length >= 4,
    "done / error / abort / 清队都要贴同一份回执");
  assert.match(bridge, /staleGen[\s\S]{0,1200}executionVerdict\.stopReceipt/,
    "陈旧结果必须先判 stale 再写 not-adopted");
});

test("面板接线：verdict 判停优先于 status done，三段失败不触发成功收尾", () => {
  const panel = read("desktop/panel.html");
  assert.match(panel, /v\.stopped === true \|\| v\.reasonCode === 'stopped-not-adopted'/);
  assert.match(panel, /v && v\.ok === false && v\.reasonCode && v\.reasonCode !== 'pending'/);
  const src = read("test/taskOutcome.test.mjs");
  assert.match(src, /stopped-not-adopted/, "面板 outcome 测试必须覆盖统一 stop 回执");
});
