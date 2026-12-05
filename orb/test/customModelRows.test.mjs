/* 自定义模型区 UI 回归锁（2026-11-15 用户截图反馈）。
 *
 * 三个现象，一个根因族：
 *   1. 「编辑」键被顶出卡片边框 —— cmRowHtml 是硬 flex + 三段 white-space:nowrap，
 *      名字 / 接口模型名 / 能力标签 / Key 掩码全都不缩，窄面板放不下；
 *   2. 状态行和列表行都把 ••••0f8a 拼出来 —— 后四位对选模型没有任何用处，
 *      只是白白吃掉宽度；
 *   3. 「两个同名自定义模型，只有一个编辑入口」 —— 下拉里 __custom__ 哨兵和
 *      custom-local:<name> 展示项并排，其实是同一条配置画了两遍。
 *
 * 修法：掩码不进 DOM；行改 flex-wrap + 名称可缩 + 按钮组整组换行；
 * 下拉为每条配置生成独立 option（__custom__:<id>），「设为当前」按键删除。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.join(import.meta.dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const html = read("desktop/panel.html");
const css = read("desktop/panel.css");

const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[c]));

/* 把 cmRowHtml + renderCmState 两段原样抽出来跑，保证测的是线上代码而不是副本。 */
const S_START = "function cmRowHtml(m) {";
const S_END = "async function cmLoad() {";
const sFrom = html.indexOf(S_START);
const sTo = html.indexOf(S_END);
assert.ok(sFrom > 0 && sTo > sFrom, "找不到 cmRowHtml / renderCmState 抽取边界");
const SEG = html.slice(sFrom, sTo);

function makeDom() {
  const state = { textContent: "", style: {} };
  const list = { style: {}, innerHTML: "" };
  const del = { style: {} };
  const document = {
    getElementById: (id) => (id === "cmState" ? state : id === "cmList" ? list : id === "cmDelete" ? del : null),
  };
  return { state, list, del, document };
}

function build(models, cur) {
  const dom = makeDom();
  const factory = new Function(
    "esc", "document", "cmConfigured", "cmCur", "cmModels", "cmEditingId",
    SEG + "\nreturn { cmRowHtml, renderCmState };",
  );
  const api = factory(esc, dom.document,
    () => !!(cur && cur.baseUrl && cur.model && cur.hasKey), cur, models, "");
  api.renderCmState();
  return { dom, api };
}

const TWO = [
  { id: "cm-a", name: "sage-A1.5", model: "sage-A1.5", baseUrl: "https://a/v1", hasKey: true, keyMask: "••••0f8a", active: true, supportsToolCall: true },
  { id: "cm-b", name: "另一个接口", model: "qwen-plus", baseUrl: "https://b/v1", hasKey: true, keyMask: "••••abcd", active: false, supportsToolCall: false },
];

test("两条配置 = 两行，每行各有一个编辑键和删除键；没有设为当前", () => {
  const { dom } = build(TWO, TWO[0]);
  const rows = dom.list.innerHTML.split('<div class="cm-row');
  assert.equal(dom.list.innerHTML.match(/data-cm-edit=/g).length, 2, "每条都要能编辑");
  assert.equal(dom.list.innerHTML.match(/data-cm-del=/g).length, 2, "每条都要能删除");
  assert.equal(dom.list.innerHTML.match(/data-cm-act=/g)?.length || 0, 0, "设为当前已删除，切换只在下拉里做");
  assert.equal(rows.length - 1, 2);
  assert.equal(dom.list.style.display, "flex");
});

test("掩码不进 DOM：状态行、列表行、弹窗 placeholder 都不显示后四位", () => {
  const { dom } = build(TWO, TWO[0]);
  assert.doesNotMatch(dom.list.innerHTML, /••••|0f8a|abcd|keyMask/);
  assert.doesNotMatch(dom.state.textContent, /••••|0f8a|abcd/);
  assert.doesNotMatch(html, /key\.placeholder = \(ed && ed\.hasKey\) \? \('已保存 ' \+ ed\.keyMask/);
  assert.match(html, /已保存 API Key，留空则不修改/);
});

test("两条时状态行明确写出条数，不再让人以为只有一条", () => {
  const { dom } = build(TWO, TWO[0]);
  assert.match(dom.state.textContent, /共 2 条 · 当前使用：sage-A1\.5 · 可接管任务/);
  const one = build([TWO[0]], TWO[0]);
  assert.match(one.dom.state.textContent, /^当前使用：sage-A1\.5/);
});

test("名字与接口模型名相同只显示一次；不同才补一段元信息", () => {
  const same = build([{ ...TWO[0], name: "同名", model: "同名" }], TWO[0]);
  assert.equal((same.dom.list.innerHTML.match(/class="cm-meta muted"/g) || []).length, 1,
    "相同名字不该重复占两格，只剩能力标签");
  const diff = build([{ ...TWO[1] }], TWO[1]);
  assert.match(diff.dom.list.innerHTML, /class="cm-meta muted" title="qwen-plus"/);
});

test("行结构交给 CSS 自适应，按钮组不会被 nowrap 顶出边框", () => {
  const { dom } = build(TWO, TWO[0]);
  assert.match(dom.list.innerHTML, /class="cm-row is-active"/);
  assert.match(dom.list.innerHTML, /class="cm-acts"/);
  assert.doesNotMatch(dom.list.innerHTML, /white-space:nowrap|style="flex:1"/, "布局不再靠内联硬撑");
  assert.match(css, /\.cm-row \{[\s\S]*?flex-wrap: wrap/);
  assert.match(css, /\.cm-name \{[\s\S]*?min-width: 0/);
  assert.match(css, /\.cm-acts \{[\s\S]*?margin-left: auto/);
});

test("名称与 id 走转义，配置里的尖括号不会变成 DOM", () => {
  const evil = [{ id: '"><script>', name: "<img onerror=1>", model: "m", hasKey: true, active: true, supportsToolCall: true }];
  const { dom } = build(evil, evil[0]);
  assert.doesNotMatch(dom.list.innerHTML, /<img onerror=1>/);
  assert.doesNotMatch(dom.list.innerHTML, /<script>/);
  assert.match(dom.list.innerHTML, /&lt;img onerror=1&gt;/);
});

test("下拉不再并排 custom-local 展示项，旧哨兵只在未配置时占位", () => {
  const a = html.indexOf("const appendCustom = () => {");
  const b = html.indexOf("/* 桥没起来", a);
  assert.ok(a > 0 && b > a, "找不到 appendCustom 抽取边界");
  const seg = html.slice(a, b);
  assert.match(seg, /o\.value === CM_SEL/, "老哨兵仍要兼容未配置占位");
  assert.match(seg, /o\.value = cmValueFor\(m\.id\)/, "每条配置都要有独立下拉值");
  assert.match(seg, /o\.setAttribute\('data-cm-custom', '1'\)/, "自定义项要能被下次渲染安全重建");
  assert.doesNotMatch(seg, /const real = document\.createElement/, "不能再生成 custom-local 展示项");
  const bridge = read("bridge.mjs");
  assert.match(bridge, /const CUSTOM_ENGINE = "__custom__";/, "哨兵的后端翻译逻辑必须还在");
  assert.match(bridge, /const customId = customIdFromModel\(rawModel\);/);
  assert.match(bridge, /const wantCustom = customId !== null;/);
  assert.match(bridge, /await ensureCliModel\(customId \|\| ""\)/);
});
