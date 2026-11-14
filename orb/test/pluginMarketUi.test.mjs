/* 插件市场 / 授权 UI 的接线契约（静态断言）。
 * 前端 DOM 逻辑不做运行时模拟，但「DSH 市场被 count>0 过滤掉」这类回归
 * 必须锁死 —— 那正是下拉里看不到 DeepSeek 插件市场的根因。 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const ui = fs.readFileSync(path.join(ROOT, "desktop", "pluginSettings.js"), "utf8");
const html = fs.readFileSync(path.join(ROOT, "desktop", "panel.html"), "utf8");
const css = fs.readFileSync(path.join(ROOT, "desktop", "panel.css"), "utf8");
const cm = fs.readFileSync(path.join(ROOT, "desktop", "companionMode.js"), "utf8");
const bridge = fs.readFileSync(path.join(ROOT, "bridge.mjs"), "utf8");

test("市场下拉按生态分组，DSH 市场即使 count:0 也列出", () => {
  assert.match(ui, /optgroup label="DeepSeek Harness 插件市场"/);
  assert.match(ui, /optgroup label="WorkBuddy 插件市场"/);
  assert.match(ui, /marketLabel\(m\)/);
  const from = ui.indexOf("var dsh = mks.filter");
  const to = ui.indexOf("var opt = function");
  assert.ok(from >= 0 && to > from, "找不到 DSH 分组筛选段");
  const seg = ui.slice(from, to);
  assert.ok(!/count\s*>\s*0/.test(seg), "DSH 市场不应被 count>0 过滤掉：" + seg);
});

test("DSH 卡片：可安装判定 / 生态徽标 / 转译来源文案", () => {
  assert.match(ui, /function canInstallMarket\(/);
  assert.match(ui, /var canInstall = canInstallMarket\(m\)/);
  assert.match(ui, /plug-badge dsh/);
  assert.match(ui, /DSH 远程包 · 转译安装/);
  assert.match(css, /\.plug-badge\.dsh/);
});

test("桥侧 DSH 安装写台账 via:dsh，重启按 via 读回持久化的翻译产物", () => {
  assert.match(bridge, /via: "dsh"/);
  assert.match(bridge, /rec\.via === "dsh"/);
  assert.match(bridge, /readPersistedDsh\(dir\)/);
  assert.match(bridge, /installDshPlugin\(pluginHost, dshEntry/);
});

test("市场列表走实时目录；安装失败按 plugins 长度判，不说「已安装 0 个」", () => {
  assert.match(bridge, /await marketIndexLive\(/);
  assert.match(ui, /var hasRows = Array\.isArray\(d\.plugins\) && d\.plugins\.length > 0/);
});

test("授权面板：场景批量授权 + 后端 grantMany/revokeMany", () => {
  assert.match(html, /id="cmGrantScenes"/);
  assert.match(cm, /GRANT_SCENES/);
  assert.match(cm, /action: on \? 'revokeMany' : 'grantMany'/);
  assert.match(bridge, /gaction === "grantMany" \|\| gaction === "revokeMany"/);
  assert.match(bridge, /PERM_TOKEN_RE/);
});
