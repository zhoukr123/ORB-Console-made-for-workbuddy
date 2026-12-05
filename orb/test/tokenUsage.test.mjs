/* token 显示回归锁（2026-11-21）。
 * 用户报「token 显示始终为 0」。根因有两个：
 *   ① 面板主数值读的 tokSnapshot 来自「本次任务」账，tokBegin 每单清零；
 *   ② CLI 不回吐 usage 时没有兜底，账本一直空。
 * 这里锁死：累计账不随任务清零、估算兜底生效、三条出口都记账。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.join(import.meta.dirname, "..");
const bridge = fs.readFileSync(path.join(ROOT, "bridge.mjs"), "utf8");
const panel = fs.readFileSync(path.join(ROOT, "desktop", "panel.html"), "utf8");

/* 只抽账本这一段纯逻辑，不跑整座桥。 */
const from = bridge.indexOf("const TOK = {");
const to = bridge.indexOf("/* ---------------- 智能接管", from);
assert.ok(from > 0 && to > from, "账本区块定位失败");
const block = bridge.slice(from, to);
const ledger = new Function(block + `
  return { tokBegin, tokAddRun, tokAddTask, tokAddPersona, tokEnd, tokSnapshot,
           tokFillTaskEstimate, tokFillRunEstimate, roughTokens };
`)();

test("tokSnapshot 读累计账，tokBegin 不再把面板主数值清零", () => {
  ledger.tokBegin("cli", "m1");
  ledger.tokAddTask({ input_tokens: 10, output_tokens: 5 });
  ledger.tokEnd(true);
  assert.equal(ledger.tokSnapshot().total, 15);

  /* 开第二个任务：任务账清零，但「本次运行」累计账必须继续涨。 */
  ledger.tokBegin("cli", "m2");
  assert.equal(ledger.tokSnapshot().total, 15, "开新任务不能回 0");
  ledger.tokAddTask({ input_tokens: 7, output_tokens: 3 });
  ledger.tokEnd(true);
  assert.equal(ledger.tokSnapshot().total, 25);

  /* 台词那笔迟到，也要进同一份累计账。 */
  ledger.tokAddPersona({ input_tokens: 2, output_tokens: 1 });
  assert.equal(ledger.tokSnapshot().total, 28);
  assert.equal(ledger.tokSnapshot().persona, 3);
});

test("CLI 未回吐 usage 时按文本长度估算，账本不再恒 0", () => {
  assert.ok(ledger.roughTokens("你好，世界") > 0);
  assert.ok(ledger.roughTokens("hello world") > 0);
  assert.equal(ledger.roughTokens(""), 0);

  ledger.tokBegin("cli", "estimate");
  ledger.tokFillTaskEstimate("请总结这段话", "这是一段回答");
  assert.ok(ledger.tokSnapshot().total > 0, "估算兜底必须落在累计账上");

  const before = ledger.tokSnapshot().total;
  ledger.tokFillTaskEstimate("重复调用不应二次叠加", "相同答案");
  assert.equal(ledger.tokSnapshot().total, before, "没有新 usage 不得重复叠加估算");
});

test("三条派发出口都进累计账", () => {
  /* 后台任务：收尾统一补估算，真实 usage 已由 spawnOnceStream 入账。 */
  assert.match(bridge, /tokFillTaskEstimate\(curTask, jobTextOf\(r\)\)/);
  /* 伙伴 CLI：真实 usage / 估算都只进累计账，不污染任务槽位。 */
  assert.match(bridge, /if \(streamUsage\) tokAddRun\(streamUsage\)/);
  assert.match(bridge, /else tokFillRunEstimate\(sysFull \+ "\\n" \+ prompt, scrub\.text\)/);
  /* 自定义模型：非流式与流式两条都补账，以前整笔漏掉。 */
  assert.match(bridge, /if \(r && r\.usage\) tokAddRun\(r\.usage\);\s*else tokFillRunEstimate\(pText, guarded\.text\)/);
  assert.equal((bridge.match(/tokFillRunEstimate\(pText, guarded\.text\)/g) || []).length, 2);
});

test("面板主数值仍只读 tokCurrent.total", () => {
  assert.match(panel, /function tokenShown\(d\)[\s\S]{0,160}d\.tokCurrent && d\.tokCurrent\.total/);
  assert.match(panel, /creditVal'\)\.textContent = fmtTok\(shown\)/);
});
