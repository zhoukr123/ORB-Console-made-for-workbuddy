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

function renderWith(dom, models, p) {
  const factory = new Function(
    "document", "CM_SEL", "cmModels", "cmValueFor", "cmComplete", "cmDefaultValue", "refreshBackgroundRouteHint",
    RENDER + "\nreturn renderWbModels;",
  );
  const fn = factory(
    dom.document, "__custom__", models,
    (id) => (id ? "__custom__:" + id : "__custom__"),
    (m) => !!(m && m.baseUrl && m.model && m.hasKey),
    () => "",
    () => {},
  );
  fn(p, true, false);
}

test("下拉按配置生成独立项：不再有 custom-local 假项，也不再只留单一哨兵", () => {
  /* 2026-11-15 用户截图：同一个名字出现两次，一次带「（接管后台任务）」后缀、
     一次不带。根因是 __custom__ 哨兵 + custom-local:<name> 展示项并排。
     2026-11-18 起改为每条配置一个 __custom__:<id>，未配置才保留哨兵占位。 */
  const dom = makeDom();
  const base = { models: [{ id: "", label: "默认（跟随 CLI）" }, { id: "balanced-model", label: "balanced-model" }], source: "static", at: Date.now() };
  const customs = () => dom.opts.filter((o) => o.getAttribute("data-cm-custom") === "1");
  renderWith(dom, [], base);
  assert.equal(customs().length, 1, "未配置时只有管理入口");
  assert.equal(dom.opts.find((o) => o.value === "__custom__").textContent, "自定义模型（未配置，点了去填）…");

  renderWith(dom, [{ id: "cm-1", baseUrl: "https://x/v1", model: "deepseek-chat", name: "我的 DeepSeek", hasKey: true }], null);
  assert.equal(customs().length, 1, "配好后也不能再冒出 custom-local 假项");
  const entry = dom.opts.find((o) => o.value === "__custom__:cm-1");
  assert.equal(entry.textContent, "自定义模型：我的 DeepSeek");
  assert.doesNotMatch(entry.textContent, /接管后台任务/, "能力后缀会让人以为这是另一种模型");

  renderWith(dom, [{ id: "cm-1", baseUrl: "https://x/v1", model: "deepseek-chat", name: "新名字", hasKey: true }], null);
  assert.equal(customs().length, 1, "改名也不留幽灵条目");
  assert.equal(dom.opts.find((o) => o.value === "__custom__:cm-1").textContent, "自定义模型：新名字");
});

test("旧桥节流不再被包装成「刚更新过」：如实提示需重启", () => {
  /* 2026-12-05：桥已拆掉 10 秒节流，显式更新点一次真拉一次。
     只有连到未重启的旧桥才会收到 throttled:true，此时如实提示重启。 */
  const dom = makeDom();
  renderWith(dom, null, {
    models: [{ id: "", label: "默认（跟随 CLI）" }],
    source: "cli", at: Date.now(), refreshed: false, throttled: true,
  });
  assert.match(dom.msg.textContent, /重启 ORB 控制台后生效/);
  assert.doesNotMatch(dom.msg.textContent, /刚更新过，10 秒内不重复拉 CLI/);
  assert.match(dom.msg.textContent, /自定义模型按当前配置生成/);
});

test("静态契约：更新会重探 CLI、剔除假自定义项、闸门拦截给出可操作提示", () => {
  assert.match(bridge, /return resolveWbCli\(force\)/);
  assert.match(bridge, /const WB_STATIC_MODELS = WB_MODEL_LIST\.filter\(\(x\) => !x\.id\.startsWith\("custom-local:"\)\)/);
  /* 2026-12-05：节流已拆。point-once-run-once 的行为断言在
     wbModelsRefreshBehavior.test.mjs，这里只守住「节流常量不再出现」。 */
  assert.doesNotMatch(bridge, /WB_MODELS_MIN_REFRESH_MS/);
  assert.match(html, /data-cm-custom="1"/);
  assert.match(html, /CLI 暂不可用，显示内置清单 \+ 你的自定义模型/);
  /* 2026-12-03：模型连通测试 / CLI 注册已恒定放行，不再诱导用户去下放一个
     不存在的授权项。闸门分支仍在，但只解释真实失败（急停、旧版桥）。 */
  assert.match(html, /code === 'companion-frozen'/);
  assert.match(html, /code === 'companion-read-only'/);
  assert.match(html, /急停期间不注册模型/);
  assert.match(html, /桥侧仍按旧版闸门/);
  assert.match(html, /「更新」重拉 CLI 清单；自定义模型保存后自动出现在下拉里/);
});
