/* 「设定为默认」按钮契约（2026-11-18）。
 *
 * 语义必须是：点击时把**当前**授权状态拍快照写盘；当前 == 默认时按钮置灰；
 * 用户动任意 token / 观察开关后按钮重新可用；下次启动套用这份快照。
 * 它不是「恢复出厂」，所以测试里同时锁死：不清零、不碰人格 / 声音 / 表达。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.join(import.meta.dirname, "..");
const bridge = fs.readFileSync(path.join(ROOT, "bridge.mjs"), "utf8");
const ui = fs.readFileSync(path.join(ROOT, "desktop/companionMode.js"), "utf8");
const css = fs.readFileSync(path.join(ROOT, "desktop/companionMode.css"), "utf8");

function loadGrantDefaultsHarness() {
  const start = bridge.indexOf("/* ═══ 设定为默认");
  const end = bridge.indexOf("const screenAware = createScreenAware");
  assert.ok(start > -1 && end > start, "找不到默认授权快照代码块");

  const src = bridge.slice(start, end);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orb-grant-default-"));
  const file = path.join(dir, ".companion-default-grants.json");
  const state = {
    granted: new Set(["op:desktop.observe", "sink:file.write"]),
    prefs: { "screen.observe": "auto", "clipboard.observe": "off" },
    writes: [],
    grantedCalls: [],
  };

  const api = new Function(
    "fsSync", "path", "HERE", "process", "companionMode",
    "loadObservePrefs", "saveObservePrefs", "writeJsonAtomic",
    "OBSERVE_SCOPE", "OBSERVE_MODE",
    src + "\nreturn { DEFAULT_GRANTS_FILE, PERM_TOKEN_RE, grantSnapshot, loadGrantDefault, saveGrantDefault, isAtGrantDefault, applyGrantDefaultOnBoot };"
  )(
    fs,
    path,
    dir,
    { env: { ORB_DEFAULT_GRANTS_FILE: file } },
    {
      grantedList: () => [...state.granted],
      grant: (p) => { state.grantedCalls.push(p); state.granted.add(p); return [...state.granted]; },
    },
    () => ({ ...state.prefs }),
    (patch) => { Object.assign(state.prefs, patch); state.writes.push({ ...patch }); return { ok: true }; },
    (p, obj) => { fs.writeFileSync(p, JSON.stringify(obj, null, 2) + "\n"); },
    { SCREEN: "screen.observe", CLIPBOARD: "clipboard.observe" },
    { AUTO: "auto", OFF: "off" }
  );
  return { api, state, dir, file, src };
}

test("快照保存的是当前状态，不是清零；改动 token 或观察开关后重新可用", (t) => {
  const { api, state, file, src, dir } = loadGrantDefaultsHarness();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.doesNotMatch(src, /persona|voice|speak|expression/i, "默认快照不得夹带人格 / 声音 / 表达");

  const snap = api.grantSnapshot();
  assert.deepEqual(snap.tokens, ["op:desktop.observe", "sink:desktop.observe", "sink:file.write"]);
  assert.deepEqual({ ...snap.observe }, { "screen.observe": true, "clipboard.observe": false });
  assert.equal(api.isAtGrantDefault(), false, "没存过默认时按钮应为可用");

  assert.equal(api.saveGrantDefault(snap).ok, true);
  assert.equal(api.isAtGrantDefault(), true, "刚存完当前 == 默认，按钮应置灰");

  const disk = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(disk.tokens, snap.tokens);
  assert.equal(disk.observe["screen.observe"], true);
  assert.equal(disk.observe["clipboard.observe"], false);

  state.granted.delete("sink:file.write");
  assert.equal(api.isAtGrantDefault(), false, "收回一项 token 后按钮重新可用");
  state.granted.add("sink:file.write");
  state.prefs["clipboard.observe"] = "auto";
  assert.equal(api.isAtGrantDefault(), false, "观察开关变化后按钮重新可用");
});

test("启动时套用已保存的默认快照；没存过时什么都不做", (t) => {
  const { api, state, dir } = loadGrantDefaultsHarness();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.deepEqual(api.applyGrantDefaultOnBoot(), { ok: true, applied: false, reason: "no-default" });

  api.saveGrantDefault(api.grantSnapshot());
  state.granted.clear();
  state.prefs["screen.observe"] = "off";
  state.prefs["clipboard.observe"] = "off";

  const r = api.applyGrantDefaultOnBoot();
  assert.equal(r.applied, true);
  assert.equal(r.tokens, 3);
  assert.deepEqual([...state.granted].sort(), ["op:desktop.observe", "sink:desktop.observe", "sink:file.write"]);
  assert.equal(state.prefs["screen.observe"], "auto");
  assert.equal(state.prefs["clipboard.observe"], "off");
  assert.deepEqual(state.writes.at(-1), { "screen.observe": "auto", "clipboard.observe": "off" });
});

test("旧默认快照只留半边看屏授权时，自动补齐成合并后的双 token", (t) => {
  const { api, state, dir, file } = loadGrantDefaultsHarness();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(file, JSON.stringify({
    version: 1,
    tokens: ["op:desktop.observe", "sink:file.write"],
    observe: { "screen.observe": false, "clipboard.observe": false },
  }, null, 2) + "\n");

  const def = api.loadGrantDefault();
  assert.deepEqual(def.tokens, ["op:desktop.observe", "sink:desktop.observe", "sink:file.write"]);

  state.granted.clear();
  const r = api.applyGrantDefaultOnBoot();
  assert.equal(r.applied, true);
  assert.deepEqual([...state.granted].sort(), def.tokens);
});

test("桥端：setDefault / defaultState 端点与启动恢复接线齐全，无旧 resetDefault", () => {
  assert.match(bridge, /if \(gaction === "setDefault"\)/);
  assert.match(bridge, /saveGrantDefault\(snap\)/);
  assert.match(bridge, /if \(gaction === "defaultState"\)/);
  assert.match(bridge, /atDefault: isAtGrantDefault\(\)/);
  assert.match(bridge, /const bootDefault = applyGrantDefaultOnBoot\(\)/);
  assert.doesNotMatch(bridge, /gaction === "resetDefault"/);
});

test("前端：按钮在全部收回左边，文案为设定为默认，置灰与重新可用链路闭合", () => {
  assert.match(ui, /id="cmSetDefault" data-act="setDefault"[\s\S]*?>设定为默认<\/button>/);
  assert.ok(ui.indexOf('id="cmSetDefault"') < ui.indexOf('data-act="revokeAll"'), "必须放在全部收回左边");
  assert.doesNotMatch(ui, /resetDefault/, "旧恢复默认语义必须彻底清掉");
  assert.match(ui, /action: 'setDefault'/);
  assert.match(ui, /action: 'defaultState'/);
  assert.match(ui, /function refreshDefaultButton\(\)/);
  assert.match(ui, /btn\.disabled = defaultGrantState\.atDefault/);
  assert.match(ui, /await refreshDefaultButton\(\);/);
  assert.match(ui, /观察开关进默认快照[\s\S]{0,80}refreshDefaultButton\(\);/);
  assert.match(css, /\[data-act="setDefault"\]:disabled/);
});
