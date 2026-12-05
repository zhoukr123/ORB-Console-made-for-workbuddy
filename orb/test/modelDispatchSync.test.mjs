/* 后台模型下拉 → dispatch 的回归锁（2026-11-17 修双真相源，2026-11-18 扩为多条）。
 *
 * 老 bug：派发只读 #wbmodel.value，而「当前使用 sage-A1.5」来自 custom-model.json
 * 的 activeId。两者不同步 → model 字段不带 → CLI 走默认档烧 hy4 积分。
 *
 * 现在：activeId 只剩「默认候选排序」的意义；每条自定义配置都生成独立 option
 * （__custom__:<id>），用户选哪条就派哪条；「设为当前」按键已删除。
 * 本套件抽线上 panel.html / bridge.mjs 的真实代码跑，防止回退到单一哨兵。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.join(import.meta.dirname, "..");
const html = fs.readFileSync(path.join(ROOT, "desktop/panel.html"), "utf8");
const bridge = fs.readFileSync(path.join(ROOT, "bridge.mjs"), "utf8");

/* ---- 1. renderWbModels 启动默认 + 下拉条目 ---- */
const R_START = "function renderWbModels(p, keepSel, resetDefault) {";
const R_END = "/** 派单前把「选这一档实际走谁」";
const rFrom = html.indexOf(R_START);
const rTo = html.indexOf(R_END);
assert.ok(rFrom > 0 && rTo > rFrom, "找不到 renderWbModels 抽取边界");
const RENDER = html.slice(rFrom, rTo);

function makeSel() {
  const opts = [];
  const sel = {
    _value: "", options: opts,
    get value() { return this._value; },
    set value(v) { this._value = v || ""; },
    get innerHTML() { return ""; },
    set innerHTML(v) { if (v === "") opts.length = 0; },
    appendChild(o) { opts.push(o); },
    querySelectorAll() { return opts.filter((o) => o.getAttribute("data-cm-custom") === "1"); },
  };
  const document = {
    getElementById: (id) => (id === "wbmodel" ? sel : id === "wbmodelMsg" ? { textContent: "" } : null),
    createElement: () => {
      const attrs = {};
      return {
        value: "", textContent: "",
        setAttribute(k, v) { attrs[k] = String(v); },
        getAttribute(k) { return attrs[k] ?? null; },
        remove() { const i = opts.indexOf(this); if (i >= 0) opts.splice(i, 1); },
      };
    },
  };
  return { sel, opts, document };
}

const CAPABLE = { id: "cm-a", name: "sage-A1.5", model: "Sage-A1.5", nameMd: "Sage-A1.5", baseUrl: "https://a/v1", hasKey: true, active: true, supportsToolCall: true };
const PERSONA_ONLY = { ...CAPABLE, name: "only-persona", supportsToolCall: false };
const OTHER = { id: "cm-b", name: "备用接口", model: "qwen-plus", baseUrl: "https://b/v1", hasKey: true, active: false, supportsToolCall: true };
const canRun = (m) => !!(m && m.baseUrl && m.model && m.hasKey && m.supportsToolCall !== false);
const complete = (m) => !!(m && m.baseUrl && m.model && m.hasKey);
const valueFor = (id) => (id ? "__custom__:" + id : "__custom__");
function defaultValue(models) {
  if (!models.length) return "";
  const active = models.find((m) => m.active) || null;
  const ordered = active ? [active].concat(models.filter((m) => m !== active)) : models;
  const hit = ordered.find(canRun);
  return hit ? valueFor(hit.id) : "";
}

function renderStartup(dom, models) {
  const cur = models.find((m) => m.active) || models[0] || null;
  const factory = new Function(
    "document", "CM_SEL", "cmModels", "cmCur",
    "cmConfigured", "cmCanRunTask", "cmValueFor", "cmComplete", "cmRunnable", "cmDefaultValue", "refreshBackgroundRouteHint",
    RENDER + "\nreturn renderWbModels;",
  );
  const fn = factory(
    dom.document, "__custom__", models, cur,
    () => complete(cur), () => canRun(cur), valueFor, complete, canRun,
    () => defaultValue(models), () => {},
  );
  fn({ models: [{ id: "", label: "默认（跟随 CLI）" }, { id: "hy4", label: "hy4" }], source: "static" }, true, true);
}

test("启动默认：每条自定义模型都有独立 option，active 那条排第一", () => {
  const dom = makeSel();
  renderStartup(dom, [CAPABLE, OTHER]);
  assert.equal(dom.sel.value, "__custom__:cm-a", "派发真相源必须指向被选中的那条配置");
  const customs = dom.opts.map((o) => o.value).filter((v) => v.startsWith("__custom__"));
  assert.deepEqual(customs, ["__custom__:cm-a", "__custom__:cm-b"], "两条配置都要出现在下拉框");
  assert.doesNotMatch(dom.opts.map((o) => o.textContent).join("|"), /未配置，点了去填/, "已配置时不再出现单一占位项");
});

test("启动默认：active 仅台词但另有可接管配置 → 选后者，不回落 CLI 默认", () => {
  const dom = makeSel();
  renderStartup(dom, [PERSONA_ONLY, OTHER]);
  assert.equal(dom.sel.value, "__custom__:cm-b", "active 不能把能跑任务的配置挡在下拉之外");
});

test("启动默认：没有可接管配置 → 回默认（跟随 CLI），不偷接管派发", () => {
  const persona = makeSel();
  renderStartup(persona, [PERSONA_ONLY]);
  assert.equal(persona.sel.value, "");
  const none = makeSel();
  renderStartup(none, []);
  assert.equal(none.sel.value, "");
});

/* ---- 2. cmLoad 读完配置后同步下拉（覆盖 loadWbModels 先到清零的竞速） ---- */
const C_START = "async function cmLoad() {";
const C_END = "function cmSetMsg(text, kind) {";
const cFrom = html.indexOf(C_START);
const cTo = html.indexOf(C_END);
assert.ok(cFrom > 0 && cTo > cFrom, "找不到 cmLoad 抽取边界");
const CLOAD = html.slice(cFrom, cTo);

async function loadWith(models, renderClearsTo) {
  const dom = makeSel();
  dom.sel.value = renderClearsTo; // 模拟 loadWbModels 先返回、把下拉清成空串
  const state = { models: [] };
  let hintCalled = false;
  const factory = new Function(
    "document", "CM_SEL", "cmModels", "cmCur",
    "cmConfigured", "cmCanRunTask", "cmIdFromValue", "cmDefaultValue",
    "renderCmState", "renderWbModels", "refreshBackgroundRouteHint", "window",
    CLOAD + "\nreturn cmLoad;",
  );
  const fn = factory(
    dom.document, "__custom__", [], null,
    () => complete(state.models.find((m) => m.active) || null),
    () => canRun(state.models.find((m) => m.active) || null),
    (v) => {
      const s = String(v || "").trim();
      if (s === "__custom__") return "";
      if (s.startsWith("__custom__:")) return s.slice("__custom__:".length).trim();
      return null;
    },
    () => defaultValue(state.models),
    () => {},
    () => {
      dom.sel.value = renderClearsTo;
      const opts = dom.opts.filter((o) => o.getAttribute("data-cm-custom") === "1");
      opts.forEach((o) => o.remove());
      state.models.forEach((m) => {
        const o = dom.document.createElement();
        o.value = valueFor(m.id);
        o.setAttribute("data-cm-custom", "1");
        dom.sel.appendChild(o);
      });
      if (renderClearsTo) dom.sel.value = renderClearsTo;
    },
    () => { hintCalled = true; },
    { orb: { cmGet: async () => { state.models = models; return { ok: true, models }; } } },
  );
  await fn();
  return { value: dom.sel.value, hintCalled };
}

test("竞速A：loadWbModels 先把下拉清零，cmLoad 读完后重新指回第一条可接管配置", async () => {
  const r = await loadWith([CAPABLE, OTHER], "");
  assert.equal(r.value, "__custom__:cm-a", "读完配置必须把派发真相源重新指回具体配置");
  assert.equal(r.hintCalled, true, "同步后要刷新通道提示，让用户当场看到实际走谁");
});

test("竞速A：仅台词模型不被重新指回，派发仍走默认", async () => {
  const r = await loadWith([PERSONA_ONLY], "");
  assert.equal(r.value, "");
});

/* ---- 3. dispatch 确实读取下拉值、非空才带 model ---- */
test("静态契约：dispatch 读 #wbmodel.value，空值不带 model（fail-closed 不放松）", () => {
  assert.match(html, /const mSel = \(document\.getElementById\('wbmodel'\) \|\| \{\}\)\.value \|\| '';/);
  assert.match(html, /Object\.assign\(\{ task: taskText \}, m \? \{ model: m \} : \{\}\)/);
  assert.match(bridge, /if \(!custom && !builtinId\)/);
});

/* ---- 4. 新契约静态锁：UI 不回退到单一 active 开关，桥按 id 注册 ---- */
test("契约：删除设为当前，桥识别 __custom__:<id> 且不回退 active", () => {
  assert.doesNotMatch(html, /data-cm-act=/, "设为当前按钮不能回来");
  assert.doesNotMatch(html, /window\.orb\.cmActive\(/, "列表事件不能再改 active 当切换手段");
  assert.match(html, /const CM_MODEL_PREFIX = CM_SEL \+ ':';/);
  assert.match(html, /o\.value = cmValueFor\(m\.id\)/);
  assert.match(bridge, /const CUSTOM_ENGINE_PREFIX = CUSTOM_ENGINE \+ ":";/);
  assert.match(bridge, /const customId = customIdFromModel\(rawModel\);/);
  assert.match(bridge, /const wantCustom = customId !== null;/);
  assert.match(bridge, /await ensureCliModel\(customId \|\| ""\)/);
  assert.match(bridge, /const hit = wid\s*\? list\.find/, "指定 id 找不到时不能直接回落 active");
});
