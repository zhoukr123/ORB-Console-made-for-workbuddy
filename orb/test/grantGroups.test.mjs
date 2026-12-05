/* 伙伴授权页「浏览器操作 / 软件操作」分组回归锁（2026-11-17）。
 *
 * 用户要求授权页出现「浏览器操作」「软件操作」两个类别。核实后这两类没有
 * 独立能力 key：浏览器操作 = sink:browser.write，软件操作 = desktop 系列 token。
 * 底层执行层与助理态共用（browserProvider / desktopAgent），这里只做展示分组，
 * 不改任何 perm / 不动后端闸门 / 不引入助理态没有的新 token。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.join(import.meta.dirname, "..");
const js = fs.readFileSync(path.join(ROOT, "desktop/companionMode.js"), "utf8");
const css = fs.readFileSync(path.join(ROOT, "desktop/companionMode.css"), "utf8");

function sliceBetween(src, startMark, endMark) {
  const i = src.indexOf(startMark);
  const j = src.indexOf(endMark, i + startMark.length);
  assert.ok(i > 0 && j > i, `找不到抽取边界 ${startMark}`);
  return src.slice(i, j);
}

const CATALOG = sliceBetween(js, "var GRANT_CATALOG = [", "var lastGranted");
const RENDER = sliceBetween(js, "function renderGrants(granted) {", "async function refreshGrants()");

/* 从真实源码里 eval 出清单和渲染函数 */
function loadCatalog() {
  return new Function(CATALOG + "\nreturn { GRANT_CATALOG, GRANT_GROUPS, GRANT_SCENES };")();
}
const { GRANT_CATALOG, GRANT_GROUPS, GRANT_SCENES } = loadCatalog();

test("分组定义存在：浏览器操作 / 软件操作 / 其它能力", () => {
  assert.deepEqual(GRANT_GROUPS.map((g) => g.label), ["浏览器操作", "软件操作", "其它能力"]);
  assert.deepEqual(GRANT_GROUPS.map((g) => g.id), ["browser", "software", "other"]);
  assert.match(GRANT_GROUPS[0].hint, /助理态共用浏览器通道|浏览器通道/);
  assert.match(GRANT_GROUPS[1].hint, /助理态共用|电脑操纵/);
});

test("每组都有真实项，且不重复不漏项", () => {
  const ids = GRANT_GROUPS.map((g) => g.id);
  const grouped = GRANT_CATALOG.map((g) => g.group || "other");
  for (const id of ids) assert.ok(grouped.includes(id), `分组 ${id} 没有对应授权项`);
  for (const g of grouped) assert.ok(ids.includes(g), `未知分组 ${g}`);
  assert.equal(GRANT_CATALOG.length, 15, "读屏 + 只读观察合并为 1 项，共 15 项");
});

test("浏览器操作 = sink:browser.write；软件操作 = desktop 系列，且 perm 原文未改", () => {
  const browser = GRANT_CATALOG.filter((g) => g.group === "browser");
  assert.deepEqual(browser.map((g) => g.perm), ["sink:browser.write"]);
  assert.match(browser[0].label, /开网页/, "CH-1 断言依赖「开网页」字样，不能改");
  const software = GRANT_CATALOG.filter((g) => g.group === "software");
  const flat = software.flatMap((g) => g.perms || [g.perm]);
  assert.deepEqual([...flat].sort(), [
    "op:desktop.enable", "op:desktop.execute", "op:desktop.observe",
    "sink:desktop.control", "sink:desktop.observe",
  ]);
  /* 和现成 desktop 场景的 token 集合一致 —— 证明复用了既有能力，没有造新 token */
  const scene = GRANT_SCENES.find((s) => s.id === "desktop");
  assert.deepEqual([...flat].sort(), [...scene.perms].sort());
});

/* mock DOM 跑真实 renderGrants */
function render(granted) {
  const nodes = [];
  const box = {
    innerHTML: "",
    appendChild(n) { nodes.push(n); },
  };
  const doc = {
    getElementById: (id) => (id === "cmGrantList" ? box : null),
    createElement: () => ({ className: "", textContent: "", title: "", type: "",
      setAttribute(k, v) { this[k] = v; }, appendChild(c) { (this.children ||= []).push(c); } }),
  };
  new Function("document", "$", "GRANT_CATALOG", "GRANT_GROUPS", RENDER + "\nreturn renderGrants;")(
    doc, (id) => (id === "cmGrantList" ? box : null), GRANT_CATALOG, GRANT_GROUPS,
  )(granted);
  return nodes;
}

test("渲染按分组出标题行，顺序正确，授权态透传", () => {
  const nodes = render(["sink:browser.write", "sink:desktop.control"]);
  const heads = nodes.filter((n) => n.className === "cm-grant-group");
  assert.deepEqual(heads.map((h) => h.textContent.split(" · ")[0]),
    ["浏览器操作", "软件操作", "其它能力"]);
  const rows = nodes.filter((n) => n.className.startsWith("cm-grant-row"));
  assert.equal(rows.length, 15, "合并后 15 个授权项都要渲染出来");
  const btns = rows.map((r) => r.children[0]);
  const bw = btns.find((b) => b["data-perm"] === "sink:browser.write");
  assert.match(bw.textContent, /已授权/, "授权态要透传");
  const ctl = btns.find((b) => b["data-perm"] === "sink:desktop.control");
  assert.match(ctl.textContent, /已授权/);
  const file = btns.find((b) => b["data-perm"] === "sink:file.write");
  assert.match(file.textContent, /未授权/);
});

test("看一次屏幕：合并项一次下发两个 token，半开态仍显示未授权", () => {
  const combined = GRANT_CATALOG.find((g) => g.perms);
  assert.ok(combined, "应存在一个合并授权项");
  assert.deepEqual(combined.perms, ["sink:desktop.observe", "op:desktop.observe"]);
  assert.match(combined.label, /看一次屏幕/);

  const half = render(["sink:desktop.observe"]);
  const halfBtn = half.filter((r) => r.className.startsWith("cm-grant-row"))
    .map((r) => r.children[0]).find((b) => b["data-perm"] === "sink:desktop.observe");
  assert.match(halfBtn.textContent, /未授权/, "只开了 sink 不算完成，不能显示半开态");

  const both = render(["sink:desktop.observe", "op:desktop.observe"]);
  const bothBtn = both.filter((r) => r.className.startsWith("cm-grant-row"))
    .map((r) => r.children[0]).find((b) => b["data-perm"] === "sink:desktop.observe");
  assert.match(bothBtn.textContent, /已授权/);
  assert.equal(bothBtn["data-perms"], "sink:desktop.observe op:desktop.observe");
  assert.match(js, /action: on \? 'revokeMany' : 'grantMany', perms: perms/,
    "点击合并项必须走批量 grant/revoke，一次补齐或整组收回");
  assert.doesNotMatch(GRANT_CATALOG.map((g) => g.label + (g.desc || "")).join("\n"), /触发只读观察/,
    "旧的第二项文案不能残留在授权清单里");
});

test("样式有分组标题定义", () => {
  assert.match(css, /\.cm-grant-group \{/);
  assert.match(css, /\.cm-grant-group:first-child/);
});

test("工具栏看屏：/api/call 全工具放行，执行前仍查 sink:desktop.observe", () => {
  const core = fs.readFileSync(path.join(ROOT, "companionMode.mjs"), "utf8");
  const bridge = fs.readFileSync(path.join(ROOT, "bridge.mjs"), "utf8");
  assert.ok(core.includes("COMPANION_READ_CALL_TOOLS"), "内核应保留看屏工具清单");
  assert.ok(core.includes("if (path === '/api/call' && method === 'POST')"), "闸门应全工具放行");
  assert.ok(bridge.includes("tool: preReadCallBody && preReadCallBody.tool"), "闸门要拿到已解析的 tool");
  assert.ok(bridge.includes('const body = preReadCallBody || await readBody(req)'), "请求体不能读两次");
  assert.ok(bridge.includes('companionMode.has("sink:desktop.observe")'), "执行前仍要查能力授权");
  assert.ok(bridge.includes("COMPANION_READ_CALL_TOOLS.has(tool)"), "执行层复用同一份看屏清单，不另写硬编码");
});

test("没新增 token：后端 SINKS / 闸门源码不受本次分组影响", () => {
  const core = fs.readFileSync(path.join(ROOT, "companionMode.mjs"), "utf8");
  const bridge = fs.readFileSync(path.join(ROOT, "bridge.mjs"), "utf8");
  /* 分组只引用已存在的 token，没有自造 browser.control / app.control 之类 */
  assert.doesNotMatch(js, /sink:browser\.control|sink:app\.control|op:browser\.control/);
  assert.match(core, /BROWSER_WRITE: 'browser\.write'/);
  assert.match(bridge, /"sink:" \+ needs/, "伙伴态动作闸门仍在");
});
