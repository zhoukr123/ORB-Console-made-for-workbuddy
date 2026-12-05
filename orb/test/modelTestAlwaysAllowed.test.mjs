/* 模型连通测试恒定放行（2026-12-03 回归锁）。
 *
 * 用户截图：伙伴形态下，「自定义模型 → 测试」点了没反应，红字
 * 「没通：伙伴形态默认受限：未授权的写 / 执行 / 外发 / 注册一律拒绝」。
 * 根因不是授权没下放，而是 /api/call 在两道闸门里都只放行观察类工具，
 * persona_bundle / cli_model_register 被当成「未开放的写工具」一刀切。
 *
 * 本套件枚举所有会被拦的 /api/call 工具，并锁死：
 *   ① 模型连通测试恒定放行（未授权也放、已授权也放、急停仍拦）；
 *   ② 看屏仍需 sink:desktop.observe；
 *   ③ 2026-12-03 起其余 /api/call 工具也默认放行（用户已完整下放能力），急停仍拦；
 *   ④ 两道闸门口径一致，拒绝回执的 readOnly 是派生值而非写死。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createCompanionMode, MODE, STATE } from "../companionMode.mjs";

const ROOT = path.join(import.meta.dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const coreSrc = read("companionMode.mjs");
const bridgeSrc = read("bridge.mjs");
const panelSrc = read("desktop/panel.html");

const newMode = () => {
  const m = createCompanionMode({ eventSink: () => {} });
  m.setMode(MODE.COMPANION);
  return m;
};
const call = (tool, extra = {}) => ({ method: "POST", path: "/api/call", tool, ...extra });

test("模型连通测试：未授权、默认受限态也恒定放行", () => {
  const m = newMode();
  assert.equal(m.isReadOnly(), true, "前置：没下放任何能力");
  for (const tool of ["persona_bundle", "cli_model_register"]) {
    const r = m.guardHttp(call(tool));
    assert.equal(r.ok, true, tool + " 必须放行");
    assert.equal(r.modelTest, true, tool + " 应标记为模型自检");
  }
});

test("模型连通测试：下放任意能力后依旧放行，不依赖授权", () => {
  const m = newMode();
  m.grant("sink:file.write");
  assert.equal(m.isReadOnly(), false);
  for (const tool of ["persona_bundle", "cli_model_register"]) {
    assert.equal(m.guardHttp(call(tool)).ok, true, tool);
  }
});

test("急停覆盖一切：模型自检也不能绕过 STOP", () => {
  const m = newMode();
  m.grant("sink:file.write");
  m.freeze();
  for (const tool of ["persona_bundle", "cli_model_register"]) {
    const r = m.guardHttp(call(tool));
    assert.equal(r.ok, false, tool + " 必须被急停拦下");
    assert.equal(r.code, "companion-frozen");
  }
});

test("看屏仍按 sink:desktop.observe 逐项授权，模型放行没有连坐", () => {
  const m = newMode();
  const r = m.guardHttp(call("Snapshot"));
  assert.equal(r.ok, true, "闸门只放行，执行前还有 sink 判定");
  assert.equal(r.modelTest, undefined);
  /* 内核闸门层不查 sink（由 bridge /api/call 处理器查），这条只保证没被误标为模型自检。 */
});

test("其余 /api/call 工具默认放行（2026-12-03 完整下放），急停仍拦", () => {
  const m = newMode();
  for (const tool of ["workbuddy_execute", "Screenshot", "PowerShell", "Scrape", "", undefined]) {
    const r = m.guardHttp(call(tool));
    assert.equal(r.ok, true, String(tool) + " 应过形态闸门");
    assert.equal(r.modelTest, undefined, "只有模型自检工具才打这个标记");
  }
  m.freeze();
  for (const tool of ["workbuddy_execute", "Screenshot", "PowerShell"]) {
    assert.equal(m.guardHttp(call(tool)).code, "companion-frozen", tool + " 必须被急停拦下");
  }
});

test("助理态 / 非伙伴态不受影响：所有工具照旧放行", () => {
  const m = createCompanionMode({ eventSink: () => {} });
  for (const tool of ["persona_bundle", "cli_model_register", "workbuddy_execute", "Screenshot"]) {
    assert.equal(m.guardHttp(call(tool)).ok, true, tool);
  }
});

test("两道闸门口径一致：bridge 二次判定只核看屏授权，不再按工具名一刀切", () => {
  const block = bridgeSrc.slice(
    bridgeSrc.indexOf('if (req.method === "POST" && url.pathname === "/api/call") {\n    const body = preReadCallBody'),
    bridgeSrc.indexOf('/* isRead 只决定'),
  );
  assert.doesNotMatch(block, /!isModelTest/, "形态闸门已不再区分工具，第二道闸只核看屏授权");
  assert.doesNotMatch(block, /工具未在伙伴态开放/, "不再有「该工具未开放」的拒绝分支");
  assert.match(block, /COMPANION_READ_CALL_TOOLS\.has\(tool\)/, "看屏授权复用内核同一份清单");
  assert.match(block, /isObserveCall && !companionMode\.has\("sink:desktop\.observe"\)/,
    "唯一保留的形态判定是看屏 sink");
  assert.match(coreSrc, /COMPANION_MODEL_TEST_CALL_TOOLS/, "内核闸门仍标记模型自检");
});

test("统一闸门拒绝回执的 readOnly 是派生值，不再写死", () => {
  const block = bridgeSrc.slice(bridgeSrc.indexOf("if (!cmp.ok) {"), bridgeSrc.indexOf("if (!cmp.ok) {") + 420);
  assert.match(block, /readOnly: companionMode\.isReadOnly\(\)/);
  assert.doesNotMatch(block, /readOnly: true/);
});

test("前端文案不再诱导下放非法 token ops:cli.model_register", () => {
  assert.doesNotMatch(panelSrc, /ops:cli\.model_register/);
  assert.match(panelSrc, /急停期间不注册模型/);
  assert.match(panelSrc, /桥侧仍按旧版闸门/);
});

test("枚举：所有会被伙伴态闸门拦下的 /api/* 写路径", () => {
  /* 这张表是「什么时候会错误触发」的可执行清单。新增放行端点时必须同步更新本测试。 */
  const m = newMode();
  /* 2026-12-03：这些工具在形态闸门层已默认放行，安全靠各自的执行层闸门兜底：
     危险命令人工确认 / 专家 actionScope / 桌面七层风控 / 急停世代校验。 */
  const opened = [
    ["workbuddy_execute", "后台派发 —— /api/ops 也加入 COMPANION_ALWAYS_OPS"],
    ["Screenshot", "抓屏 —— 执行层仍查 desktop.observe 风控"],
    ["PowerShell", "命令执行 —— isDangerous 仍要人工确认"],
    ["Scrape", "网页抓取 —— 网关 / SSRF 限制仍在执行层"],
  ];
  for (const [tool, why] of opened) {
    assert.equal(m.guardHttp(call(tool)).ok, true, tool + "（" + why + "）应过形态闸门");
  }
  assert.match(bridgeSrc, /COMPANION_ALWAYS_OPS = new Set\(\["workbuddy_execute"\]\)/,
    "后台派发不应再要求 UI 里不存在的 op: token");
  /* 以下是已登记放行的受控端点，与 /api/call 无关，逐条断言口径。 */
  for (const p of ["/api/vlm", "/api/vlm/models", "/api/translate", "/api/web/read",
    "/api/file/read", "/api/web/notes", "/api/memory/route", "/api/memory/correct"]) {
    assert.equal(m.guardHttp({ method: "POST", path: p }).ok, true, p + " 应保持放行");
  }
});
