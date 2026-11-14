/* 「模型更新 / 可调用模型」与「伙伴聊天误报未配置模型」两条链路的回归锁。
 *
 * 用户实测（2026-11-12 20:12 截图）：伙伴形态里发一句话，Orb 回
 * 「未配置自定义模型，也未在模型下拉中选择内置类型…」。原因链：
 *   #wbmodel 首项「默认（跟随 CLI）」的 value 是空串 → 前端只在非空时才带 model
 *   → 后端 sanitizeModelId(undefined) 为空 → companion-no-model。
 * 主动开口（say()）那条链路连 model 字段都没有，同一个坑。
 *
 * 另一个现象：点「更新」后清单「没有更新」。原因链：
 *   「更新」只重拉 CLI --help，而自定义模型要先进 CLI 清单得经
 *   cli_model_register（/api/call 写路径，伙伴形态被闸门拦）；
 *   再叠加 10 秒节流直接回旧对象（时间戳不动）、静态表里写死三条
 *   custom-local:* 假条目 —— 看起来就是「点了没反应」。
 *
 * 本套件锁死修法，且**不放松安全边界**：裸 HTTP 请求不带 model 仍 fail-closed。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.join(import.meta.dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const bridge = read("bridge.mjs");
const html = read("desktop/panel.html");
const cm = read("desktop/companionMode.js");

/* ---------- 1. sanitizeModelId：哨兵与 fail-closed ---------- */
const S_START = "function sanitizeModelId(id) {";
const S_END = "async function callBuiltinCompanionChat";
const sFrom = bridge.indexOf(S_START);
const sTo = bridge.indexOf(S_END);
assert.ok(sFrom > 0 && sTo > sFrom, "找不到 sanitizeModelId 抽取边界");
const sanitizeModelId = new Function(
  "WB_MODEL_LIST",
  bridge.slice(sFrom, sTo) + "\nreturn sanitizeModelId;",
)([
  { id: "" }, { id: "balanced-model" }, { id: "fast-model" },
]);

test("模型档哨兵：cli-default 显式放行，空值仍拒绝，注入串仍拒绝", () => {
  assert.equal(sanitizeModelId("cli-default"), "cli-default");
  assert.equal(sanitizeModelId(""), "", "裸请求不带 model 必须继续 fail-closed");
  assert.equal(sanitizeModelId(undefined), "");
  assert.equal(sanitizeModelId("balanced-model"), "balanced-model");
  /* 自定义项按用户起的名字生成时可能含中文，sanitizeModelId 仍按既有白名单拒绝；
     前端 currentModelId() 会把这类值统一回 cli-default，后端有 custom 配置时
     直接走 custom 分支、根本不看 model 档 —— 两道兜底，不会出现 companion-no-model。 */
  assert.equal(sanitizeModelId("custom-local:deepseek-chat"), "custom-local:deepseek-chat");
  assert.equal(sanitizeModelId("custom-local:我的模型"), "");
  assert.equal(sanitizeModelId("x; rm -rf /"), "");
  assert.equal(sanitizeModelId("--system-prompt-file=/etc/passwd"), "");
});

test("静态契约：CLI 默认档不传 --model；裸请求仍回 companion-no-model", () => {
  assert.match(bridge, /if \(modelId && modelId !== "cli-default"\) cliArgs\.push\("--model", modelId\)/);
  assert.match(bridge, /if \(!custom && !builtinId\)/);
  assert.match(bridge, /companion-no-model/);
  /* 错误文案不再把「请先选内置模型」当唯一出路误导用户 */
  assert.doesNotMatch(bridge, /请先选一个内置模型/);
});

test("前端两条聊天链路都显式带模型档（含主动开口）", () => {
  assert.match(cm, /function currentModelId\(\)/);
  assert.match(cm, /v\.indexOf\('custom-local:'\) === 0/);
  assert.match(cm, /return 'cli-default'/);
  assert.match(cm, /payload\.model = currentModelId\(\)/);
  const saySeg = cm.slice(cm.indexOf("function say(it)"), cm.indexOf("/* 伙伴形态的主动表达"));
  assert.match(saySeg, /model: currentModelId\(\)/, "主动开口也要带，否则照样报 companion-no-model");
  assert.doesNotMatch(cm, /if \(wm && wm\.value\) payload\.model = wm\.value/);
});

/* ---------- 2. renderWbModels：自定义项按配置生成 + 节流如实反馈 ---------- */
const R_START = "function renderWbModels(p, keepSel, resetDefault) {";
const R_END = "function loadWbModels(force, resetDefault) {";
const rFrom = html.indexOf(R_START);
const rTo = html.indexOf(R_END);
assert.ok(rFrom > 0 && rTo > rFrom, "找不到 renderWbModels 抽取边界");
const RENDER = html.slice(rFrom, rTo);

function makeDom() {
  const opts = [];
  const sel = {
    get options() { return opts; },
    get innerHTML() { return ""; },
    set innerHTML(v) { if (v === "") opts.length = 0; },
    appendChild(o) { opts.push(o); },
    querySelectorAll() { return opts.filter((o) => o.getAttribute("data-cm-custom") === "1"); },
    value: "",
  };
  const msg = { textContent: "" };
  const document = {
    getElementById: (id) => (id === "wbmodel" ? sel : id === "wbmodelMsg" ? msg : null),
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
  return { sel, opts, msg, document };
}

function renderWith(dom, cmCur, p) {
  const factory = new Function(
    "document", "CM_SEL", "cmConfigured", "cmCur",
    RENDER + "\nreturn renderWbModels;",
  );
  const fn = factory(dom.document, "__custom__", () =>
    !!(cmCur && cmCur.baseUrl && cmCur.model && cmCur.hasKey), cmCur);
  fn(p, true, false);
}

test("自定义模型按当前配置出现在下拉里，改名后旧项消失、不靠 CLI 注册", () => {
  const dom = makeDom();
  const base = { models: [{ id: "", label: "默认（跟随 CLI）" }, { id: "balanced-model", label: "balanced-model" }], source: "static", at: Date.now() };
  renderWith(dom, null, base);
  assert.ok(dom.opts.some((o) => o.value === "__custom__"));
  assert.ok(!dom.opts.some((o) => String(o.value).startsWith("custom-local:")), "未配置时不该有假自定义项");

  renderWith(dom, { baseUrl: "https://x/v1", model: "deepseek-chat", name: "我的 DeepSeek", hasKey: true }, null);
  assert.ok(dom.opts.some((o) => o.value === "custom-local:我的 DeepSeek"), "配好就该出现在可调用模型里");

  renderWith(dom, { baseUrl: "https://x/v1", model: "deepseek-chat", name: "新名字", hasKey: true }, null);
  assert.ok(!dom.opts.some((o) => o.value === "custom-local:我的 DeepSeek"), "改名不能留幽灵条目");
  assert.ok(dom.opts.some((o) => o.value === "custom-local:新名字"));
});

test("10 秒节流如实说明「刚更新过」，不再显示旧时间戳假装没更新", () => {
  const dom = makeDom();
  renderWith(dom, null, {
    models: [{ id: "", label: "默认（跟随 CLI）" }],
    source: "cli", at: Date.now(), refreshed: false, throttled: true,
  });
  assert.match(dom.msg.textContent, /刚更新过，10 秒内不重复拉 CLI/);
  assert.match(dom.msg.textContent, /自定义模型按当前配置生成/);
});

test("静态契约：更新会重探 CLI、剔除假自定义项、闸门拦截给出可操作提示", () => {
  assert.match(bridge, /return resolveWbCli\(force\)/);
  assert.match(bridge, /const WB_STATIC_MODELS = WB_MODEL_LIST\.filter\(\(x\) => !x\.id\.startsWith\("custom-local:"\)\)/);
  assert.match(bridge, /refreshed: false, throttled: true/);
  assert.match(html, /data-cm-custom="1"/);
  assert.match(html, /CLI 暂不可用，显示内置清单 \+ 你的自定义模型/);
  assert.match(html, /code === 'companion-read-only' \|\| code === 'companion-frozen'/);
  assert.match(html, /注册到 CLI 属于写操作，请切回助理形态/);
  assert.match(html, /「更新」重拉 CLI 清单；自定义模型保存后自动出现在下拉里/);
});
