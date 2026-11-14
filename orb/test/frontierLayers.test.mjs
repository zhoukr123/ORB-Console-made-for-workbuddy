/* frontierLayers.test.mjs — 2026-11-13 补齐层的回归锁
 *
 * 锁四件事：
 *  FL-1..FL-3  Phase 0 三项修复（精确授权 / 运行期闸门 / 保真度诚实）
 *  FL-4..FL-7  原生插件底座与 10 维能力（hook 链、PIS、预算、只读边界）
 *  FL-8..FL-9  伙伴态电脑操纵七层风控与逐项授权路线
 *  FL-10       跨文件接线结构（少一行就测挂）
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createPluginHost } from "../pluginHost.mjs";
import { createPluginHooks, HOOKS } from "../pluginHooks.mjs";
import {
  companionPluginDefs, createProspectiveIntentPlugin,
  createObservationBudgetPlugin, createScreenTextStructPlugin,
} from "../companionPlugins.mjs";
import { createDesktopAgent, sanitizeAction, DESKTOP_OPS } from "../desktopAgent.mjs";
import { buildEcosystemPack, verifyPack, createEcosystemReplay, sanitizeManifest, PACK_FORMAT } from "../ecosystemReplay.mjs";
import { createCompanionMode, MODE, STATE, SINKS } from "../companionMode.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");

function legal(id, extra = {}) {
  return {
    id, name: id, level: "A", capabilities: [],
    origin: { kind: "builtin", sourceHash: "sha256:test-" + id },
    spec: { what: "测试插件", entry: "test/" + id, how: [{ name: "ok", expect: "ok" }] },
    run: () => ({ ok: true, value: 1 }),
    ...extra,
  };
}

/* ------------------------------------------------------------------ */
/* Phase 0                                                             */
/* ------------------------------------------------------------------ */

test("FL-1 P1：授权无关 op 不再顺带打开插件注册闸门", () => {
  const cm = createCompanionMode({});
  cm.setMode(MODE.COMPANION);
  const host = createPluginHost({
    admissionContext: () => ({
      readOnly: cm.getState() === STATE.FREEZE ||
        (cm.isCompanion() && !cm.has("sink:api_call_register") && !cm.has("op:plugin.register")),
    }),
  });
  const r0 = host.register(legal("p1-a"));
  assert.equal(r0.ok, false);
  assert.match(String(r0.error), /capability-read-only/);

  cm.grant("op:plugin.market.install");       // 与注册能力无关的授权
  assert.equal(cm.isReadOnly(), false, "内核派生值确实翻了 false（这正是旧缺陷的来源）");
  assert.equal(host.register(legal("p1-b")).ok, false, "但注册闸门必须仍然关着");

  cm.grant("sink:api_call_register");
  assert.equal(host.register(legal("p1-c")).ok, true, "只有显式授权注册类 token 才放行");
});

test("FL-2 P2：运行期闸门区分内置只读插件与外部插件", () => {
  const cm = createCompanionMode({});
  cm.setMode(MODE.COMPANION);
  const host = createPluginHost({
    invocationPolicy: (id, p) => {
      if (cm.getState() === STATE.FREEZE) return { ok: false, code: "companion-frozen" };
      if (!cm.isCompanion()) return { ok: true };
      const harmless = !p || !Array.isArray(p.capabilities) || p.capabilities.length === 0;
      if (p && p.fidelity === "executable" && harmless) return { ok: true };
      return cm.has("op:plugin.run") ? { ok: true } : { ok: false, code: "companion-needs-grant:op:plugin.run" };
    },
  });
  assert.equal(host.register(legal("native", { fidelity: "executable", __orbNative: true })).ok, true);
  assert.equal(host.register(legal("external", { fidelity: "declarative" })).ok, true);
  assert.equal(host.run("native").ok, true, "hook 链用的原生只读插件要能跑");
  assert.equal(host.run("external").ok, false, "外部插件在伙伴态默认不能跑");
  cm.grant("op:plugin.run");
  assert.equal(host.run("external").ok, true, "显式授权后可以跑");
});

test("FL-3 P3：fidelity 是能力事实，不是标签", () => {
  const host = createPluginHost({});
  host.register(legal("not-native", { fidelity: "executable" }));
  host.register(legal("native", { fidelity: "executable", __orbNative: true }));
  const list = host.list().plugins;
  assert.equal(list.find((p) => p.id === "not-native").fidelity, "declarative");
  assert.equal(list.find((p) => p.id === "native").fidelity, "executable");
  assert.doesNotMatch(read("pluginAdapters.mjs"), /executed:\s*true/);
  assert.doesNotMatch(read("pluginEcosystem.mjs"), /hasScripts\s*\?\s*FIDELITY\.EXECUTABLE/);
  assert.match(read("pluginAdapters.mjs"), /executed:\s*false/);
});

/* ------------------------------------------------------------------ */
/* 插件底座与能力                                                       */
/* ------------------------------------------------------------------ */

test("FL-4 9 个原生插件全部注册成功，三条 hook 链可跑且留影子账", () => {
  const host = createPluginHost({});
  const hooks = createPluginHooks({ host });
  const rows = hooks.registerBuiltins(companionPluginDefs({ now: () => 100000 }));
  assert.equal(rows.length, 9);
  assert.ok(rows.every((r) => r.ok), "全部注册成功：" + JSON.stringify(rows));

  const recall = hooks.invoke(HOOKS.RECALL, { text: "上次说的那件事", docsCount: 5, at: 100000 }, { ok: true, shouldRecall: true, k: 4 });
  assert.equal(recall.ok, true);
  const rp = recall.results.find((r) => r.id === "recall-policy").result;
  assert.equal(rp.shouldRecall, true);
  assert.equal(rp.k, 6, "回溯线索触发更大 k");

  const tick = hooks.invoke(HOOKS.TICK, {
    at: 100000, budget: { allowed: true },
    traces: [{ kind: "fact", isCurrent: false }],
    events: [{ event: "time.tick", value: 0.4 }],
  }, null);
  assert.ok(tick.results.length >= 4, "预算 / 意图 / 加工 / 信号四件都要跑");
  assert.equal(tick.results.find((r) => r.id === "ambient-signal-source").result.events.length, 1);

  const grounding = hooks.invoke(HOOKS.GROUNDING, { persona: "genki", pack: "boundaries" }, null);
  assert.equal(grounding.results[0].result.asData, true);
  assert.equal(grounding.results[0].result.injectAsInstruction, false);

  const snap = hooks.snapshot();
  assert.ok(snap.shadowTail.length > 0);
  assert.equal(snap.persistent, false);
});

test("FL-5 PIS：动作只能落表达面，预算不足不假装核验，生命周期全在代码里", () => {
  const run = createProspectiveIntentPlugin().plugin.run;
  assert.equal(run({ op: "form", phi: { type: "time" }, alpha: { kind: "shell", text: "rm" }, at: 0 }).ok, false);
  const f = run({ op: "form", phi: { type: "time", value: "deploy" }, alpha: { kind: "express", text: "提一下" }, dueAt: 1000, at: 0 });
  assert.equal(f.ok, true);
  assert.equal(f.intent.sigma, "armed");

  const skipped = run({ op: "tick", at: 2000, budget: { allowed: false } });
  assert.equal(skipped.budgetSkipped, true);
  assert.equal(skipped.due.length, 0, "预算不足就这一轮不核验，不编造已核实");

  const due = run({ op: "tick", at: 2000, budget: { allowed: true } });
  assert.equal(due.due.length, 1);
  assert.equal(due.verified, false);
  const d = run({ op: "decide", id: f.intent.id, choice: "take", at: 3000 });
  assert.equal(d.intent.sigma, "taken");
  const list = run({ op: "list" });
  assert.equal(list.persistent, false);
});

test("FL-6 观测预算：报价 / 提交 / 耗尽都可手算", () => {
  const run = createObservationBudgetPlugin({ capacity: 2, refillPerHour: 0, now: () => 1000 }).plugin.run;
  assert.equal(run({ op: "quote", cost: 1, at: 1000 }).allowed, true);
  assert.equal(run({ op: "commit", cost: 2, at: 1000 }).ok, true);
  assert.equal(run({ op: "quote", cost: 1, at: 1000 }).allowed, false);
  assert.equal(run({ op: "commit", cost: 1, at: 1000 }).ok, false);
});

test("FL-7 只读边界：OCR 结构化不回原文 / 不见像素 / 不外发", () => {
  const r = createScreenTextStructPlugin().plugin.run({ ocrText: "秘密内容 alpha alpha beta" });
  assert.equal(r.pixelsSeen, false);
  assert.equal(r.outbound, false);
  assert.equal(r.textReturned, false);
  assert.ok(!JSON.stringify(r).includes("秘密内容"));
});

/* ------------------------------------------------------------------ */
/* 伙伴态电脑操纵                                                       */
/* ------------------------------------------------------------------ */

test("FL-8 动作净化：白名单 / 参数可疑串 / 登录付款硬拒", () => {
  assert.equal(sanitizeAction({ type: "rm -rf /" }).ok, false);
  assert.equal(sanitizeAction({ type: "text.type", value: "帮我登录一下" }).ok, false);
  assert.equal(sanitizeAction({ type: "text.type", value: "https://evil.example" }).ok, false);
  const ok = sanitizeAction({ type: "window.list" });
  assert.equal(ok.ok, true);
  assert.equal(ok.action.side, "observe");
  assert.equal(ok.action.asData, true);
});

test("FL-9 七层授权路线：默认关 → 逐项授权 → 一次性票 → 篡改拒 → 让位 → 审计链", async () => {
  const granted = new Set();
  let executed = 0;
  let yielded = false;
  const agent = createDesktopAgent({
    now: () => 100000,
    hasGrant: (t) => granted.has(t),
    isStopped: () => false,
    probe: async () => ({ ok: true, verified: true, evidence: "unit|fake-inventory|tools=7" }),
    executor: async () => { executed += 1; return { ok: true }; },
    guiLock: {
      acquire: () => ({ ok: true, token: "lease" }),
      release: () => {},
      yieldByUser: () => { yielded = true; },
    },
  });

  assert.equal(agent.status().enabled, false, "L1 能力开关默认关");
  assert.equal(agent.propose({ type: "mouse.click", x: 1, y: 2 }).ok, false);
  assert.equal((await agent.setEnabled(true)).ok, false, "未授权不能开");

  granted.add(DESKTOP_OPS.ENABLE);
  granted.add("sink:desktop.control");
  assert.equal((await agent.setEnabled(true)).ok, true, "L1 readiness + 授权后打开");

  assert.equal(agent.propose({ type: "mouse.click", x: 1, y: 2 }).executable, false, "缺 op:desktop.execute");
  granted.add(DESKTOP_OPS.EXECUTE);
  const p = agent.propose({ type: "mouse.click", x: 1, y: 2 });
  assert.equal(p.executable, true);
  assert.equal(p.needGrant.includes("sink:desktop.control"), true);

  const e = await agent.execute({ type: "mouse.click", x: 1, y: 2 }, { ticketId: p.ticket.id });
  assert.equal(e.ok, true);
  assert.equal(executed, 1);
  assert.equal((await agent.execute({ type: "mouse.click", x: 1, y: 2 }, { ticketId: p.ticket.id })).ok, false, "票一次性");

  const p2 = agent.propose({ type: "mouse.click", x: 1, y: 2 });
  const tampered = await agent.execute({ type: "mouse.click", x: 9, y: 9 }, { ticketId: p2.ticket.id });
  assert.equal(tampered.code, "action-mismatch", "L2 票绑定动作 hash");

  assert.equal(agent.propose({ type: "text.type", value: "请帮我登录" }).ok, false, "L4 硬拒");
  assert.equal(agent.yieldByUser().ok, true, "L3 让位");
  assert.equal(yielded, true);

  const audit = agent.audit();
  assert.ok(audit.items.length > 0, "L7 回执链");
  assert.equal(audit.containsChatText, false);
  for (let i = 1; i < audit.items.length; i++) {
    assert.equal(audit.items[i].prev, audit.items[i - 1].digest, "sha256 链不能断");
  }
  assert.equal(agent.status().defaultOff, true);
});

test("FL-11 L1 readiness 必须有可核对证据：只说 ok / 空壳 / 抛错 / 无执行器一律 fail-closed", async () => {
  const grants = new Set([DESKTOP_OPS.ENABLE, "sink:desktop.control"]);
  const mk = (probe, executor = async () => ({ ok: true })) => createDesktopAgent({
    now: () => 100000,
    hasGrant: (t) => grants.has(t),
    isStopped: () => false,
    probe, executor,
  });

  /* 旧版漏网的形状：宿主只回 {ok:true}，没有任何可核对证据。 */
  const bare = mk(async () => ({ ok: true }));
  const r0 = await bare.readiness(true);
  assert.equal(r0.verified, false);
  assert.equal(r0.ok, false);
  assert.equal(r0.evidence, null);
  assert.equal((await bare.setEnabled(true)).code, "not-ready");
  assert.equal(bare.status().enabled, false, "拒绝后能力必须仍是关闭的");

  assert.equal((await mk(async () => null).setEnabled(true)).code, "not-ready", "probe 返回空壳也拒");
  const threw = mk(async () => { throw new Error("mcp-down"); });
  assert.equal((await threw.setEnabled(true)).code, "not-ready", "probe 抛错也拒");
  assert.match(String((await threw.readiness(true)).probeReason), /probe-threw/);

  /* 证据齐了但真实执行器没接线，同样不许开。 */
  const noExec = mk(async () => ({ ok: true, verified: true, evidence: "unit|fake" }), null);
  assert.equal((await noExec.setEnabled(true)).code, "not-ready");
  const noProbe = createDesktopAgent({
    now: () => 100000, hasGrant: (t) => grants.has(t), isStopped: () => false,
    executor: async () => ({ ok: true }),
  });
  assert.equal((await noProbe.setEnabled(true)).code, "not-ready", "连 probe 都没接也拒");

  const good = mk(async () => ({ ok: true, verified: true, evidence: "windows|DisplayInventory|tools=7" }));
  assert.equal((await good.setEnabled(true)).ok, true, "证据齐了才允许打开");
  assert.equal(good.status().enabled, true);
});

test("FL-12 L7 回执诚实化：成功回执复述真实探测，证据会过期，审计链不断", async () => {
  const grants = new Set([DESKTOP_OPS.ENABLE, "sink:desktop.control"]);
  let clock = 100000;
  let available = true;
  const agent = createDesktopAgent({
    now: () => clock,
    hasGrant: (t) => grants.has(t),
    isStopped: () => false,
    probe: async () => available
      ? { ok: true, verified: true, evidence: "windows|DisplayInventory|tools=7" }
      : { ok: false, verified: false, reason: "mcp-down" },
    executor: async () => ({ ok: true }),
  });

  const ok = await agent.setEnabled(true);
  assert.equal(ok.ok, true);
  assert.equal(ok.readiness.probeOk, true, "不能出现 ok:true 却回 probeOk:false");
  assert.equal(ok.readiness.evidence, "windows|DisplayInventory|tools=7");
  assert.equal(ok.receipt.verified, true);
  assert.equal(ok.receipt.evidence, "windows|DisplayInventory|tools=7");

  const audit = agent.audit();
  assert.ok(audit.items.some((it) => it.kind === "switch" && it.verified === true));
  for (let i = 1; i < audit.items.length; i++) {
    assert.equal(audit.items[i].prev, audit.items[i - 1].digest, "sha256 链不能断");
  }

  /* 证据不能一次探测永久有效：后端掉线后，超过 TTL 必须重新探测并如实报不可用。 */
  assert.equal((await agent.readiness(true)).ok, true);
  available = false;
  assert.equal((await agent.readiness(false)).ok, true, "未过期读缓存");
  clock += 60_001;
  const stale = await agent.readiness(false);
  assert.equal(stale.verified, false, "过期证据必须作废");
  assert.equal(stale.ok, false);
});

test("FL-14 #12 整包导出：可重放清单已净化，原文 / 密钥 / 脚本 / 原生标记一个都不带", () => {
  const def = companionPluginDefs({ now: () => 100000 }).find((d) => d.plugin.id === "ecosystem-export");
  assert.ok(def, "Phase 3 的整包导出插件必须随包发布");
  const marker = "聊天原文不该出现";
  const r = def.plugin.run({
    plugins: [{ id: "x", fidelity: "executable", sourceHash: "sha256:abc", run: () => {}, spec: { what: marker } }],
    ledger: { entries: [{ id: "y", via: "dsh", sourceHash: "sha256:def", skillMd: marker }] },
    persona: { id: "gentle", summaryChars: 123, rules: marker },
    grants: ["op:plugin.run"],
    hooks: { allowed: ["recall-policy"], head: "abc", shadowTail: [{ reason: marker }] },
    replayItems: [
      { id: "p1", name: "p1", via: "market", sourceHash: "sha256:p1", sourceMissing: false,
        manifest: { id: "p1", name: "p1", capabilities: [], keywords: ["mcp"],
          __orbNative: true, run: "evil()", apiKey: "SECRET_VALUE", scripts: ["x.js"] },
        skillMd: "# doc" },
      { id: "p2", name: "p2", via: "market", sourceHash: "sha256:p2", sourceMissing: true, sourceError: "source-missing" },
    ],
  });
  const serialized = JSON.stringify(r);
  assert.equal(r.ok, true);
  assert.equal(r.format, PACK_FORMAT);
  assert.equal(r.policy.importable, true, "导入重放已开放，但只在助理态");
  assert.equal(r.policy.grantsRestored, false);
  assert.equal(r.replay.grantsRestored, false);
  assert.equal(r.replay.codeCarried, false);
  assert.equal(r.replay.approvalsCarried, false, "旧审批不随包继承");
  assert.equal(r.containsChatText, false);
  assert.equal(r.containsSecrets, false);
  for (const bad of [marker, "SECRET_VALUE", "__orbNative", "evil()", "x.js"]) {
    assert.ok(!serialized.includes(bad), "导出包不该带 " + bad);
  }
  assert.ok(r.replay.items[0].manifest.keywords.includes("mcp"), "净化不能误删普通字段");
  assert.equal(r.replay.items[1].sourceMissing, true);
  assert.equal(r.counts.replayItems, 2);
  assert.equal(r.counts.sourceMissing, 1);
  assert.deepEqual(Object.keys(r.sections.plugins[0]).sort(), ["fidelity", "id", "sourceHash"]);
  assert.equal(r.sections.ledger.entries[0].id, "y");
  assert.equal(r.sections.persona.summaryChars, 123);
  assert.equal(r.digest.length, 64, "摘要要用完整 sha256，不能用截断值做完整性校验");
  assert.equal(verifyPack(r).ok, true);
  assert.match(read("bridge.mjs"), /case "ecosystem\.export"/);
  assert.match(read("bridge.mjs"), /"audit\.export", "ecosystem\.export"/, "只读导出动作要进伙伴态白名单");
  assert.match(read("bridge.mjs"), /case "ecosystem\.import"/);
  assert.match(read("bridge.mjs"), /companion-import-forbidden/);
});

test("FL-15 #12 导入重放：完整性校验、预演闸门、一次性票、篡改拒、回执链", () => {
  const clean = sanitizeManifest({
    id: "a", name: "a", capabilities: [], keywords: ["mcp"],
    __orbNative: true, run: "evil()", apiKey: "SECRET", scripts: ["x.js"],
  });
  assert.ok(!("__orbNative" in clean) && !("run" in clean) && !("apiKey" in clean) && !("scripts" in clean));
  assert.ok(clean.keywords.includes("mcp"), "别把 keywords 误删，否则重放时分类失真");

  const pack = buildEcosystemPack(
    { plugins: [], ledger: { entries: [] }, persona: null, grants: [], hooks: {} },
    [{ id: "a", sourceHash: "sha256:a", via: "market", sourceMissing: false,
      manifest: { id: "a", name: "a", capabilities: [] }, skillMd: "" }],
  );
  assert.equal(verifyPack(pack).ok, true);
  const tampered = { ...pack, replay: { ...pack.replay, items: [{ ...pack.replay.items[0], id: "evil" }] } };
  assert.equal(verifyPack(tampered).code, "pack-digest-mismatch", "改包必须被完整性校验挡下");
  assert.equal(verifyPack({ ...pack, format: "other" }).code, "pack-format-unsupported");

  let t = 100000;
  const rep = createEcosystemReplay({ now: () => t, dryRun: () => ({ ok: true, reasons: [] }) });
  const p = rep.plan(pack, { approvedBy: "" });
  assert.equal(p.ok, true);
  assert.equal(p.counts.wouldInstall, 1);
  assert.equal(p.grantsRestored, false);
  assert.equal(p.approvalsCarried, false);
  assert.equal(rep.consume(p.ticket.id, "wrong-plan").code, "plan-mismatch");
  assert.equal(rep.consume(p.ticket.id, p.planDigest).ok, true, "错票不该消耗正确票");
  assert.equal(rep.consume(p.ticket.id, p.planDigest).code, "ticket-used", "票必须一次性");

  const p2 = rep.plan(pack);
  t += 30_001;
  assert.equal(rep.consume(p2.ticket.id, p2.planDigest).code, "ticket-expired");

  const r1 = rep.receipt("import", { packDigest: p.packDigest, planDigest: p.planDigest, installed: 1 });
  const r2 = rep.receipt("import", { packDigest: p.packDigest, planDigest: p.planDigest, installed: 0 });
  assert.equal(r2.prev, r1.digest, "回执链不能断");
  assert.equal(r1.grantsRestored, false);
});

test("FL-13 L3/L5 收口：signal 真被消费、安全点回执写明阶段、observe 不许并发插队", async () => {
  const grants = new Set([
    "sink:desktop.observe", "sink:desktop.control", DESKTOP_OPS.ENABLE, DESKTOP_OPS.EXECUTE,
  ]);
  let release;
  const pending = new Promise((r) => { release = r; });
  let sawSignal = null;
  const agent = createDesktopAgent({
    now: () => 100000,
    hasGrant: (t) => grants.has(t),
    isStopped: () => false,
    probe: async () => ({ ok: true, verified: true, evidence: "unit|fake-inventory" }),
    executor: async (action, ctx) => {
      sawSignal = ctx && ctx.signal;
      if (sawSignal && sawSignal.aborted) {
        return { isError: true, interrupted: true, cooperative: true, error: "interrupted" };
      }
      /* 模拟一个「正在跑的外部调用」：只有 signal abort 或手动放行才结束。 */
      await Promise.race([pending, new Promise((res) => {
        if (sawSignal) sawSignal.addEventListener("abort", () => res({}), { once: true });
      })]);
      return { ok: true };
    },
  });
  assert.equal((await agent.setEnabled(true)).ok, true);

  const p = agent.propose({ type: "mouse.click", x: 1, y: 2 });
  const running = agent.execute({ type: "mouse.click", x: 1, y: 2 }, { ticketId: p.ticket.id });
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(sawSignal, "executor 必须真的收到 signal，不能只是摆设");
  assert.equal(sawSignal.aborted, false);

  const busy = await agent.observe({ type: "window.list" });
  assert.equal(busy.code, "busy", "observe 也不许绕过单任务队列");

  assert.equal(agent.cancel("user-took-control").cancelled, true);
  assert.equal(sawSignal.aborted, true, "cancel 必须真的 abort，而不是只改个标记");
  const r = await running;
  assert.equal(r.code, "aborted", "迟到结果不能覆盖 cancelled 终态");

  const audit = agent.audit();
  const stages = audit.items.map((it) => it.stage).filter(Boolean);
  assert.ok(stages.includes("user-cancel"), "取消回执要写清停在哪一步");
  assert.ok(stages.includes("after-dispatch") || stages.includes("executor-interrupted"));
  assert.ok(audit.items.some((it) => it.interrupted === true && /外部动作可能已发生/.test(String(it.note || ""))),
    "安全点回执必须写明「本地取消不证明外部未执行」");
  for (let i = 1; i < audit.items.length; i++) {
    assert.equal(audit.items[i].prev, audit.items[i - 1].digest, "sha256 链不能断");
  }
  release();
});

/* ------------------------------------------------------------------ */
/* 跨文件接线                                                          */
/* ------------------------------------------------------------------ */

test("FL-10 接线结构锁：桥 / 内核 / 面板 / 打包闭包四处都要到位", () => {
  const bridge = read("bridge.mjs");
  assert.match(bridge, /invocationPolicy:/);
  assert.match(bridge, /const OPS_SINK_MAP/);
  assert.match(bridge, /opsFlow\.guard\(/);
  assert.match(bridge, /companionMode\.admit\(/);
  assert.match(bridge, /hookTick = \(\) =>/);
  assert.match(bridge, /case "desktop\.execute"/);
  assert.match(bridge, /case "plugin\.run": \{/);
  assert.match(bridge, /if \(guardStop\(\)\) break;/);
  assert.match(bridge, /pluginHooks\.invoke\(HOOKS\.RECALL/);
  assert.match(bridge, /parts\.push\(String\(gs\.result\.block\)\)/);
  /* L1 证据契约与故障注入：这两处少了，readiness 又会退化成「没抛错就算就绪」。 */
  assert.match(bridge, /verified:\s*true/);
  assert.match(bridge, /ORB_DESKTOP_FORCE_UNREADY/);
  assert.match(bridge, /windows-tools-missing/);
  assert.match(read("desktopAgent.mjs"), /function verifiedProbe\(/);
  assert.match(read("desktopAgent.mjs"), /PROBE_TTL_MS/);
  assert.match(bridge, /signal\.addEventListener\("abort"/, "桥侧 executor 必须消费 signal");
  assert.match(read("desktopAgent.mjs"), /if \(current && !current\.done\) return deny\("busy"/);
  assert.match(read("desktopAgent.mjs"), /stage:\s*"after-dispatch"/);
  /* §11.1 承诺的两处漂移：注释别再谎称不落盘，转译别再伪造空 extensions。 */
  assert.doesNotMatch(read("dshAdapter.mjs"), /不写安装台账/);
  assert.doesNotMatch(read("dshAdapter.mjs"), /manifest\.extensions = manifest\.extensions \|\| \{\}/);
  assert.match(read("tools/smoke-companion-mode.mjs"), /ORB_DESKTOP_FORCE_UNREADY:\s*"1"/);

  assert.match(read("companionMode.mjs"), /DESKTOP_CONTROL:\s*'desktop\.control'/);
  assert.match(read("capabilityFlow.mjs"), /\[SINKS\.DESKTOP_CONTROL\]/);
  assert.match(read("desktop/companionMode.js"), /sink:desktop\.control/);
  assert.match(read("desktop/companionMode.js"), /id: 'desktop'/);
  const pack = read("pack.cjs");
  for (const f of ["pluginHooks.mjs", "companionPlugins.mjs", "desktopAgent.mjs"]) {
    assert.ok(pack.includes("'" + f + "'"), "打包闭包漏登记 " + f);
  }
  assert.equal(SINKS.DESKTOP_CONTROL, "desktop.control");
});
