/* 主动开口「可查」开关 · 接线回归锁（2026-11-23）。
 * 全部源码文本断言：不起桥、不拉 CLI、不碰真实模型。
 * 锁定三件事：默认关时老路逐字不变；开时两出口都放行；面板开关在主动开口右侧且接线完整。
 * 用法：node --test test/proactiveLookupWiring.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridge = fs.readFileSync(path.join(ROOT, 'bridge.mjs'), 'utf8');
const panel = fs.readFileSync(path.join(ROOT, 'desktop', 'panel.html'), 'utf8');
const cm = fs.readFileSync(path.join(ROOT, 'desktop', 'companionMode.js'), 'utf8');
const pack = fs.readFileSync(path.join(ROOT, 'pack.cjs'), 'utf8');
const registry = fs.readFileSync(path.join(ROOT, 'docs', 'registry.md'), 'utf8');

const NONSTREAM_I = bridge.indexOf('if (url.pathname === "/api/companion/chat" && req.method === "POST")');
const STREAM_I = bridge.indexOf('if (url.pathname === "/api/companion/chat/stream" && req.method === "POST")');
const STREAM_END = bridge.indexOf('/* ---------- 伙伴态统一闸门', STREAM_I);
const NONSTREAM = bridge.slice(NONSTREAM_I, STREAM_I);
const STREAM = bridge.slice(STREAM_I, STREAM_END);

/* ── 1. 桥侧模块与状态 ─────────────────────────────────────────────────── */

test('WLW-1 bridge 顶层 import 并实例化开关模块', () => {
  assert.match(bridge, /import \{ createProactiveLookupPref \} from "\.\/proactiveLookupPref\.mjs";/);
  assert.match(bridge, /const proactiveLookupPref = createProactiveLookupPref\(\);/);
});

test('WLW-2 闸门必须三重条件：开关开 + 未急停 + 检索通道启用', () => {
  const gate = bridge.slice(bridge.indexOf('function proactiveLookupAllowed()'),
    bridge.indexOf('function proactiveLookupAllowed()') + 260);
  assert.match(gate, /proactiveLookupPref\.enabled\(\) === true/);
  assert.match(gate, /!STOP\.on/);
  assert.match(gate, /lookupEnabled\(\)/);
  assert.match(gate, /catch \{ return false; \}/, '异常一律判关，fail-closed');
});

test('WLW-3 GET 回读状态、POST action:lookup 写盘、错误文案含 lookup', () => {
  assert.match(bridge, /proactiveLookup: proactiveLookupPref\.stats\(\)/);
  assert.match(bridge, /else if \(action === "lookup"\) \{/);
  assert.match(bridge, /r = proactiveLookupPref\.set\(b && b\.on === true\)/);
  assert.match(bridge, /revalidate \/ lookup \/ topics/);
});

/* ── 2. 两出口：默认关走老路，开时放行 ──────────────────────────────────── */

test('WLW-4 非流式能力段：主动开口由开关决定给不给检索能力', () => {
  assert.match(NONSTREAM, /proactiveTurn\s*\n\s*\? \(proactiveLookupAllowed\(\) \? chatCapabilityBlock\(\) : DRAW_CAPABILITY\)/);
});

test('WLW-5 非流式两阶段：用户发话照旧，主动开口需开关放行', () => {
  assert.match(NONSTREAM, /if \(!proactiveTurn \|\| proactiveLookupAllowed\(\)\) \{\s*\n\s*const stage = await agentLookupStage\(r\.text\)/);
});

test('WLW-6 流式能力段（sOpts 与重答 g2Opts）都由开关决定', () => {
  const hits = (STREAM.match(/proactiveLookupAllowed\(\) \? chatCapabilityBlock\(\) : DRAW_CAPABILITY/g) || []).length;
  assert.ok(hits >= 2, '流式能力段开关判定至少出现在 sOpts 与 g2Opts 两处，实际 ' + hits);
});

test('WLW-7 流式闸门：主动开口仅在开关放行时才开 gate', () => {
  assert.match(STREAM, /gateOpen = \(!proactiveTurn \|\| proactiveLookupAllowed\(\)\) && lookupEnabled\(\)/);
  /* 闸门仍默认收口：没有 proactiveLookupAllowed 的裸 gateOpen 不许出现。 */
  assert.doesNotMatch(STREAM, /let gateOpen = !proactiveTurn && lookupEnabled\(\);/);
});

test('WLW-8 词表 / 判定器只服务用户问句（主动开口不提前同步查）', () => {
  assert.match(NONSTREAM, /\}\s+else \{\s*\n\s*gb = groundingForChat/);
  assert.match(STREAM, /if \(!pTurn\) \{\s*\n\s*const lk = await liveLookupBlock/);
  assert.match(bridge, /if \(!usr\) return null;/, '判定器对空用户串直接返回，主动开口无问句可判');
});

test('WLW-9 承诺回灌仍只在用户轮登记，不与主动检索混线', () => {
  const hits = (bridge.match(/if \(!proactiveTurn && guarded\.text\)/g) || []).length;
  assert.ok(hits >= 2, '非流式与流式承诺分支都在 !proactiveTurn 内，实际 ' + hits);
});

/* ── 3. 面板开关 UI 与绑定 ──────────────────────────────────────────────── */

test('WLW-10 面板开关紧挨主动开口按钮右侧、默认文案为关', () => {
  const i = panel.indexOf('id="cmProactive"');
  const j = panel.indexOf('id="cmProactiveLookup"');
  assert.ok(i > 0 && j > i, '新开关必须出现在主动开口按钮之后');
  assert.ok(j - i < 400, '两者应同处一个 field（右侧），不能隔很远');
  assert.match(panel, /id="cmProactiveLookup"[^>]*>开口可查 关<\/button>/);
  assert.match(panel, /id="cmProactiveLookup"[\s\S]{0,400}默认关闭/);
});

test('WLW-11 前端回读 / 绘制 / 绑定 / 写入四件齐全', () => {
  assert.match(cm, /var proactiveLookupOn = false;/);
  assert.match(cm, /proactiveLookupOn = !!\(\s*plk && plk\.enabled === true\);/);
  assert.match(cm, /function paintProactiveLookup\(\)/);
  assert.match(cm, /bind\('cmProactiveLookup', function \(\) \{ setProactiveLookup\(!proactiveLookupOn\); \}\);/);
  assert.match(cm, /action: 'lookup', on: on === true/);
  assert.match(cm, /paintProactive\(\); paintProactiveLookup\(\);/);
});

/* ── 4. 登记 ───────────────────────────────────────────────────────────── */

test('WLW-12 新模块已进 pack 与 registry（便携版不漏文件）', () => {
  assert.match(pack, /'proactiveLookupPref\.mjs'/);
  assert.match(registry, /`proactiveLookupPref\.mjs`/);
});
