/* 模型选择与积分路径（2026-11-16）
 *
 * 用户两句话：
 *   「查一下当前控制台的积分使用路径」
 *   「为什么我自己手动调了之后仍然使用默认的模型？」
 *
 * 第一句的答案是一条三段链，第二句的答案是一条固定的优先级链。两者都不是 bug，
 * 但此前**完全不可见**，所以看起来都像 bug。这里把两条链钉死：
 *   ME-1..4  引擎判定：自定义模型无条件优先；面板档只在没配时生效
 *   ME-5..6  优先级说明与判定同源；快照不外泄 baseUrl / key
 *   ME-7..10 接线：两条对话出口带 engine、两个只读端点、credits/path 不产生副作用
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ENGINE, PANEL_DEFAULT_SENTINEL, PANEL_CUSTOM_SENTINEL, engineOf, previewChain, snapshot,
} from '../companionEngine.mjs';

const ORB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ORB, p), 'utf8');
const bridge = read('bridge.mjs');

const CUSTOM = Object.freeze({
  id: 'cm-legacy', name: 'sage-A1.5', baseUrl: 'https://example.invalid/v1',
  model: 'Sage-A1.5', key: 'sk-x', supportsToolCall: true,
});

/* ---------------- 引擎判定 ---------------- */

test('ME-1 配了自定义模型：面板档被忽略，且不计入 CLI token 账', () => {
  const e = engineOf(CUSTOM, 'glm-5');
  assert.equal(e.engine, ENGINE.CUSTOM);
  assert.equal(e.model, 'Sage-A1.5');
  assert.equal(e.panelPickIgnored, true, '必须显式承认面板档没参与');
  assert.equal(e.spendsCredits, false);
  assert.match(e.note, /不进 CLI token 账/);
});

test('ME-2 没配自定义模型 + 面板选了内置档：走面板，计入 token 账', () => {
  const e = engineOf(null, 'glm-5');
  assert.equal(e.engine, ENGINE.CLI);
  assert.equal(e.model, 'glm-5');
  assert.equal(e.panelPickIgnored, false);
  assert.equal(e.spendsCredits, true);
});

test('ME-3 面板选「默认（跟随 CLI）」：仍是 CLI，模型名用哨兵而不是空串', () => {
  const e = engineOf(null, PANEL_DEFAULT_SENTINEL);
  assert.equal(e.model, PANEL_DEFAULT_SENTINEL);
  assert.equal(e.name, '默认（跟随 CLI）');
  /* 空串会被前端读成「没选」，哨兵才是「我知道自己在用默认档」的显式声明 */
  assert.notEqual(e.model, '');
  assert.equal(engineOf(null, '').model, PANEL_DEFAULT_SENTINEL);
});

test('ME-4 半配好的自定义模型（缺 baseUrl / model）不算数，退回面板档', () => {
  for (const broken of [{ baseUrl: 'https://x', model: '' }, { baseUrl: '', model: 'm' }, {}, null]) {
    const e = engineOf(broken, 'qwen3');
    assert.equal(e.engine, ENGINE.CLI, JSON.stringify(broken));
    assert.equal(e.panelPickIgnored, false);
  }
});

/* ---------------- 优先级说明 ---------------- */

test('ME-5 优先级说明与判定同源：配了就说「面板档被忽略」，没配就说「看下一档」', () => {
  const on = previewChain(true).join('\n');
  const off = previewChain(false).join('\n');
  assert.match(on, /已配置 → 这一档生效，面板档被忽略/);
  assert.match(off, /未配置 → 看下一档/);
  /* 走哪条通道必须在两条链里都出现：它就是「token 账为什么不涨」的答案 */
  assert.match(on, /不进 CLI token 账/);
  assert.match(off, /不进 CLI token 账/);
});

test('ME-6 快照只回判定，不回 baseUrl 与 key', () => {
  const s = snapshot(CUSTOM, '');
  assert.equal(s.effective.engine, ENGINE.CUSTOM);
  assert.equal(s.panelPickEffective, false);
  assert.equal(s.customConfigured, true);
  const json = JSON.stringify(s);
  assert.ok(!json.includes('example.invalid'), 'baseUrl 属于用户内网地址，不进回执');
  assert.ok(!json.includes('sk-x'), 'key 永不离开主进程');
  assert.deepEqual({ ...s.redacted }, { baseUrl: true, key: true });
});

/* ---------------- 接线 ---------------- */

test('ME-7 两条对话出口都带 engine 字段（整段 + 流式 done 帧）', () => {
  const n = (bridge.match(/engine: engineInfo,/g) || []).length;
  assert.equal(n, 2, '整段回执与流式 done 帧各一处，缺一处就会出现「有人能查到、有人查不到」');
  assert.match(bridge, /const engineInfo = companionEngineOf\(custom, builtinId\);/);
  const m = bridge.match(/const engineInfo = companionEngineOf\(custom, builtinId\);/g) || [];
  assert.equal(m.length, 2, '两个出口各算一次，不许只算一次再共用（custom 是各出口自己读的）');
});

test('ME-8 判定来自 companionEngine.mjs，不是桥里另写一份', () => {
  assert.match(bridge, /import \* as companionEngine from "\.\/companionEngine\.mjs"/);
  assert.match(bridge, /const companionEngineOf = companionEngine\.engineOf;/);
  /* 桥里不许再出现第二份内联实现（那正是「面板说一套、日志说一套」的来源） */
  assert.doesNotMatch(bridge, /function companionEngineOf\(/);
});

test('ME-9 model-state 是只读 GET，且面板档可以带参数试算', () => {
  assert.match(bridge, /req\.method === "GET" && url\.pathname === "\/api\/companion\/model-state"/);
  assert.match(bridge, /companionEngine\.snapshot\(custom, sanitizeModelId\(url\.searchParams\.get\("model"\) \|\| ""\)\)/);
});

test('ME-10 credits/path 是只读 GET，不触发快照也不写账本', () => {
  const i = bridge.indexOf('url.pathname === "/api/credits/path"');
  assert.ok(i > 0, '必须有这个端点');
  /* 窗口放宽到 4000：credits/path 现在还带后台模型通道字段，旧 2000 字窗口
     会在 dbReadable 之前截断，静态断言会误报「字段丢了」。 */
  const body = bridge.slice(i, i + 4000);
  assert.match(body, /readOnly: true/);
  /* readCredits() 会 pump 一次快照并可能写 credits.json —— GET 不许有副作用 */
  assert.doesNotMatch(body, /readCredits\(\)/, 'credits/path 不许调 readCredits()：那会写账本');
  assert.match(body, /cliPrintCreatesSessionRow: false/, '要把「-p 不建会话行」这条真相摆出来');
  assert.match(body, /dbReadable: lastSnapTotal !== null/);
});

test('ME-11 面板自定义哨兵与桥侧常量一致', () => {
  /* bridge 用 CUSTOM_ENGINE 表示「后台任务走自建接口」，companionEngine 的常量必须同值，
     否则「面板选了自定义」在伙伴通道里会被读成一个普通模型名。 */
  assert.equal(PANEL_CUSTOM_SENTINEL, '__custom__');
  assert.match(bridge, /const CUSTOM_ENGINE = "__custom__";/);
  assert.match(read('pack.cjs'), /'companionEngine\.mjs'/);
});
