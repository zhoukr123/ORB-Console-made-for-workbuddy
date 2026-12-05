/* 后台任务模型切换（2026-11-17）
 *
 * 用户澄清：「我指的是当我切换到其他模型后仍走默认 cli 且积分消耗不显示」。
 * 这不是伙伴对话链，而是后台派发链。两条根因必须各有一条锁：
 *   BE-1..8  纯判定：显式选档绕过 daemon；同名冲突失败闭环；积分口径说清
 *   BE-9..16 接线：桥/面板/打包都按同一份判定走，回执能当场核对实际 engine/model
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ENGINE, CUSTOM_SENTINEL, ROUTE, decide, receipt, fail, snapshot,
} from "../backgroundEngine.mjs";

const ORB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ORB, p), "utf8");
const bridge = read("bridge.mjs");
const panel = read("desktop/panel.html");
const sliceBetween = (src, a, b) => {
  const i = src.indexOf(a);
  const j = src.indexOf(b, i + a.length);
  assert.ok(i >= 0 && j > i, `抽不到源码段：${a} … ${b}`);
  return src.slice(i, j);
};

/* ---------------- 纯判定 ---------------- */

test("BE-1 显式选内置档：即使热启动开着也绕过 daemon，--model 才会进 argv", () => {
  const d = decide({ selectedModel: "sage-A1.5", daemonEnabled: true });
  assert.equal(d.engine, ENGINE.CLI);
  assert.equal(d.model, "sage-A1.5");
  assert.equal(d.explicit, true);
  assert.equal(d.useDaemon, false);
  assert.equal(d.route, ROUTE.CLI_PRINT);
  assert.match(d.note, /绕过 daemon/);
  assert.match(d.note, /要跑自建接口请选「自定义模型」那一档/);
  assert.equal(d.spendsCredits, true);
});

test("BE-2 没选模型：daemon 可用时走热启动，模型跟随 CLI 默认", () => {
  const d = decide({ selectedModel: "", daemonEnabled: true });
  assert.equal(d.explicit, false);
  assert.equal(d.useDaemon, true);
  assert.equal(d.route, ROUTE.DAEMON);
  assert.equal(d.model, "(跟随 CLI)");
  assert.equal(d.spendsCredits, true);
});

test("BE-3 自定义哨兵：走自建接口、不花 WorkBuddy 积分，也不许走 daemon", () => {
  const d = decide({
    selectedModel: CUSTOM_SENTINEL, resolvedModel: "custom-local:Sage-A1.5",
    customConfigured: true, toolCallOk: true, daemonEnabled: true,
  });
  assert.equal(d.engine, ENGINE.CUSTOM);
  assert.equal(d.model, "custom-local:Sage-A1.5");
  assert.equal(d.useDaemon, false);
  assert.equal(d.spendsCredits, false);
  assert.match(d.note, /不进 CLI token 账/);
});

test("BE-4 同名冲突是阻断项：不能拿着旧条目的 Key 偷偷跑", () => {
  const conflict = { blocking: true, message: "CLI 会优先用那一条", id: "Sage-A1.5" };
  const d = decide({
    selectedModel: CUSTOM_SENTINEL, resolvedModel: "custom-local:Sage-A1.5",
    customConfigured: true, toolCallOk: true, daemonEnabled: true, conflict,
  });
  assert.equal(d.ok, false);
  assert.equal(d.code, "MODEL_CONFLICT");
  assert.equal(d.useDaemon, false);
  assert.match(d.message, /CLI 会优先用那一条/);
});

test("BE-5 自定义没配 / 不支持工具调用：两种失败码分开，别混成同一句", () => {
  const missing = decide({ selectedModel: CUSTOM_SENTINEL, customConfigured: false });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, "CUSTOM_NOT_CONFIGURED");
  const noTools = decide({
    selectedModel: CUSTOM_SENTINEL, customConfigured: true, toolCallOk: false,
  });
  assert.equal(noTools.ok, false);
  assert.equal(noTools.code, "TOOL_CALL_UNSUPPORTED");
});

test("BE-6 成功回执带实际 engine/model/route，失败回执也带（错误时更要核对）", () => {
  const info = decide({ selectedModel: "glm-5.3", resolvedModel: "glm-5.3", daemonEnabled: true });
  const ok = receipt(info, { content: [{ type: "text", text: "hi" }], isError: false });
  assert.equal(ok.content[0].text, "hi");
  assert.equal(ok.engine, ENGINE.CLI);
  assert.equal(ok.model, "glm-5.3");
  assert.equal(ok.route, ROUTE.CLI_PRINT);
  assert.equal(ok.spendsWorkBuddyCredits, true);

  const err = fail(new Error("接口拒绝"), info);
  assert.equal(err.engine, ENGINE.CLI);
  assert.equal(err.model, "glm-5.3");
  assert.equal(err.message, "接口拒绝");
  assert.ok(err instanceof Error);
});

test("BE-7 失败码不被 fail() 覆盖：冲突码要能一路传到面板", () => {
  const info = decide({
    selectedModel: CUSTOM_SENTINEL, customConfigured: true,
    conflict: { blocking: true, message: "同名冲突" },
  });
  const err = fail(new Error("上层包装"), info);
  assert.equal(err.code, "MODEL_CONFLICT");
  assert.equal(err.engine, ENGINE.CUSTOM);
});

test("BE-8 只读快照不携带 baseUrl / Key，哨兵与桥侧常量一致", () => {
  const s = snapshot({ selectedModel: "", customConfigured: true, daemonEnabled: false });
  assert.equal(s.readOnly, true);
  assert.equal(s.sentinel, "__custom__");
  assert.equal(s.decision.engine, ENGINE.CLI);
  const json = JSON.stringify(s);
  assert.ok(!json.includes("sk-"), "快照不许带密钥");
  assert.ok(!json.includes("http"), "快照不许带接口地址");
  assert.equal(CUSTOM_SENTINEL, "__custom__");
});

/* ---------------- 桥接线 ---------------- */

test("BE-9 桥顶层 import 判定模块，哨兵常量仍与面板一致", () => {
  assert.match(bridge, /import \* as backgroundEngine from "\.\/backgroundEngine\.mjs"/);
  assert.match(bridge, /const CUSTOM_ENGINE = "__custom__";/);
  assert.match(panel, /const CM_SEL = '__custom__';/);
});

test("BE-10 daemon 只在 info.useDaemon 为真时进入，显式选档不再先走热启动", () => {
  const rw = sliceBetween(bridge, "async function runWorkbuddy(", "/** 流式版一次性执行");
  assert.match(rw, /if \(info\.useDaemon\) \{/);
  assert.doesNotMatch(rw, /if \(WB_DAEMON && daemonMiss < DAEMON_MISS_LIMIT\)/);
  assert.match(rw, /绕过 daemon，改由 -p 透传 --model/);
});

test("BE-11 四条成功出口都贴回执；失败也统一走 fail()", () => {
  /* 2026-11-21：三条末尾出口收进 finish() 统一补 token 估算，
     所以 receipt 字面量只剩 daemon 出口 + finish 出口两处，调用点共 4 条。 */
  const rw = sliceBetween(bridge, "async function runWorkbuddy(", "/** 流式版一次性执行");
  assert.equal((rw.match(/backgroundEngine\.receipt\(info,/g) || []).length, 2);
  assert.match(rw, /const finish = \(r\) => \{[\s\S]{0,320}tokFillTaskEstimate\([\s\S]{0,160}backgroundEngine\.receipt\(info, r\)/);
  assert.equal((rw.match(/return finish\((?:r|last)\)/g) || []).length, 3);
  assert.match(bridge, /throw backgroundEngine\.fail\(e, info\);/);
});

test("BE-12 同名冲突抛结构化错误；只读检查不写 models.json、不泄漏 Key", () => {
  const ensure = sliceBetween(bridge, 'async function ensureCliModel(wantId = "")', "/** CLI 侧对自定义模型的报错太技术");
  assert.match(ensure, /e\.code = "ORB_MODEL_CONFLICT"/);
  assert.match(ensure, /throw e;/);
  const inspect = sliceBetween(bridge, 'function inspectCliModelConflict(wantId = "")', "/** 保证 CLI 的模型清单里有当前这条自定义模型");
  assert.doesNotMatch(inspect, /writeJsonAtomic|copyFileSync|writeFileSync/, "只读检查不许改文件");
  assert.doesNotMatch(inspect, /message:.*alien\.apiKey/, "错误文案不许带 Key");
});

test("BE-13 后台模型状态端点是只读 GET，积分路径端点按当前选择解释", () => {
  assert.match(bridge, /req\.method === "GET" && url\.pathname === "\/api\/background\/model-state"/);
  const i = bridge.indexOf('url.pathname === "/api/background/model-state"');
  const body = bridge.slice(i, i + 900);
  assert.match(body, /readOnly: true|backgroundEngine\.snapshot/);
  assert.match(body, /inspectCliModelConflict\(customId \|\| ""\)/);
  const j = bridge.indexOf('url.pathname === "/api/credits/path"');
  const creditBody = bridge.slice(j, j + 4200);
  assert.match(creditBody, /actualEngine: bgTask\.engine/);
  assert.match(creditBody, /localCreditsMayStayZero/);
  assert.match(creditBody, /cliPrintCreatesSessionRow: false/);
});

test("BE-14 失败工单也留下执行通道字段，面板报错时能核对", () => {
  assert.match(bridge, /execEngine: String\(\(err && err\.engine\) \|\| ""\)/);
  assert.match(panel, /j\.execEngine \|\| j\.execModel/);
});

/* ---------------- 面板与打包 ---------------- */

test("BE-15 面板有独立通道提示行，成功回执显示实际 engine/model 与 token 口径", () => {
  assert.match(panel, /id="wbRouteMsg"/);
  assert.match(panel, /async function refreshBackgroundRouteHint\(\)/);
  assert.match(panel, /\/api\/background\/model-state\?model=/);
  assert.match(panel, /实际走 ' \+ String\(routeInfo\.routeLabel \|\| routeInfo\.engine/);
  assert.match(panel, /自建接口（不进 CLI token 账）/);
});

test("BE-16 便携版打包清单登记判定模块", () => {
  assert.match(read("pack.cjs"), /'backgroundEngine\.mjs'/);
});
