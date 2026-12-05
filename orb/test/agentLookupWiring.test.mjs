/* Agent 自决检索 · 桥侧接线静态契约（2026-11-16）。
 * 用户口径：「检索内容没必要硬编码，引导 Agent 在本地没有相关信息时主动前往外界检索。」
 * 这里锁住三件事：能力段按检索开关注入、两条出口都做两阶段重答、标记绝不外泄。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridge = fs.readFileSync(path.join(ROOT, 'bridge.mjs'), 'utf8');

test('ALW-1 桥引入协议模块与全部所需符号', () => {
  const imp = bridge.match(/import \{([^}]+)\} from "\.\/agentLookup\.mjs"/);
  assert.ok(imp, '缺少 agentLookup.mjs 的 import');
  /* 必须逐个核 import 列表 —— 2026-11-16 曾漏 createFetchGate，导致流式出口
     发完 meta 就 ReferenceError 挂住，冒烟 5 分钟才 terminated。函数存在≠被引入。 */
  for (const s of ['LOOKUP_CAPABILITY', 'parseFetchRequest', 'stripFetchTags', 'createFetchGate', 'fetchedContext']) {
    assert.ok(imp[1].includes(s), 'import 列表缺少 ' + s);
  }
});

test('ALW-1b 运行时可用：createFetchGate / parseFetchRequest 真能调用', async () => {
  const m = await import('../agentLookup.mjs');
  assert.equal(typeof m.createFetchGate, 'function');
  const g = m.createFetchGate();
  assert.equal(g.push('正文'), '正文');
  assert.equal(m.parseFetchRequest('<<ORB_FETCH:天气>>').query, '天气');
});

test('ALW-2 检索能力段受开关控制，主动开口默认不注入（开关开才给）', () => {
  assert.match(bridge, /function lookupCapabilityBlock\(\)[\s\S]{0,120}lookupEnabled\(\) \? LOOKUP_CAPABILITY : ''/);
  assert.match(bridge, /function chatCapabilityBlock\(\)[\s\S]{0,160}DRAW_CAPABILITY/);
  /* 2026-11-23：主动开口的能力段改由 proactiveLookupAllowed() 决定，
     默认关时仍只给 DRAW_CAPABILITY，与旧行为逐字一致；开时才给检索能力。 */
  assert.match(bridge, /proactiveTurn\s*\n\s*\? \(proactiveLookupAllowed\(\) \? chatCapabilityBlock\(\) : DRAW_CAPABILITY\)/);
  assert.match(bridge, /pTurn\s*\n\s*\? \(proactiveLookupAllowed\(\) \? chatCapabilityBlock\(\) : DRAW_CAPABILITY\)/);
});

test('ALW-3 两阶段公共判定只认开头标记', () => {
  assert.match(bridge, /async function agentLookupStage\(rawText\)[\s\S]{0,400}req\.at !== 0/);
  assert.match(bridge, /const stage = await agentLookupStage\(r\.text\)/);
  assert.match(bridge, /const stage = await agentLookupStage\(gate\.raw\)/);
});

test('ALW-4 两条出口都重建 messages 并重答', () => {
  const g2 = (bridge.match(/const g2 = companionMode\.guardChat\(/g) || []).length;
  assert.ok(g2 >= 2, '非流式与流式各一处 g2 重建');
  assert.match(bridge, /const r2 = unwrap\(await ask\(g2\.messages\)\)/);
  assert.match(bridge, /const r2 = await streamAsk\(g2\.messages\)/);
});

test('ALW-5 标记绝不外泄：两条出口都过 stripFetchTags', () => {
  const n = (bridge.match(/finalGuard\(stripFetchTags\(r\.text\), gItems,/g) || []).length;
  assert.equal(n, 2, '两条出口各一处');
});

test('ALW-6 流式闸门：普通正文零延迟放行，标记扣住', () => {
  assert.match(bridge, /const gate = createFetchGate\(\)/);
  /* 2026-11-23：闸门加了「主动开口可查」开关，但用户发话分支仍是 !proactiveTurn。 */
  assert.match(bridge, /gateOpen = \(!proactiveTurn \|\| proactiveLookupAllowed\(\)\) && lookupEnabled\(\)/);
  assert.match(bridge, /if \(gate\.isFetch\) \{/);
  /* 重开一轮前关掉闸门，防第二轮输出被误吞。 */
  assert.match(bridge, /gateOpen = false;/);
});

test('ALW-7 检索失败不阻断对话，且回执只回查询词与成败', () => {
  assert.match(bridge, /reason: 'reanswer-failed'/);
  assert.match(bridge, /reason: 'guard-denied'/);
  assert.match(bridge, /lookupReceipt = \{ query: stage\.query, ok: true, rebuilt: true \}/);
  assert.match(bridge, /agentLookup: lookupReceipt/);
});

test('ALW-8 缓存按结果复用，显式词表兜底仍在', () => {
  assert.match(bridge, /async function lookupResults\(q\)/);
  assert.match(bridge, /lookupCache\.set\(q, \{ at: Date\.now\(\), results \}\)/);
  assert.match(bridge, /if \(!wantsLookup\(text\)\) return '';/);
  assert.match(bridge, /async function agentLookupBlock\(query\)/);
});

test('ALW-9 pack 登记新模块，registry 收录', () => {
  const pack = fs.readFileSync(path.join(ROOT, 'pack.cjs'), 'utf8');
  assert.match(pack, /'agentLookup\.mjs'/);
});
