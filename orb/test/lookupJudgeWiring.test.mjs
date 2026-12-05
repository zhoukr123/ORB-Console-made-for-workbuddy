/* 确定性检索判定器 · 桥侧接线静态契约（2026-11-20）。
 * 锁住五件事：import 符号齐全、判定器函数存在且关思考 max_tokens=80、
 * 两条出口都在词表之后接入、回执都下行、pack 登记。
 * 静态契约的价值：函数存在≠接线了，接线了≠两条出口都接了 —— 逐行核。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridge = fs.readFileSync(path.join(ROOT, 'bridge.mjs'), 'utf8');

test('LJW-1 桥引入判定器模块与全部所需符号', () => {
  const imp = bridge.match(/import \{([^}]+)\} from "\.\/lookupJudge\.mjs"/);
  assert.ok(imp, '缺少 lookupJudge.mjs 的 import');
  for (const s of ['JUDGE_SYSTEM', 'JUDGE_MAX_TOKENS', 'parseJudgeVerdict']) {
    assert.ok(imp[1].includes(s), 'import 列表缺少 ' + s);
  }
});

test('LJW-2 判定器函数存在，且显式关思考 + 轻量 token + 启用/急停闸', () => {
  assert.match(bridge, /async function judgeLookupStage\(custom, text\)/);
  const fn = bridge.match(/async function judgeLookupStage\(custom, text\)[\s\S]{0,1600}?\n}/);
  assert.ok(fn, '判定器函数体');
  assert.match(fn[0], /!custom \|\| STOP\.on \|\| !lookupEnabled\(\)/, '急停/启用/自定义模型三闸');
  assert.match(fn[0], /forceNoThink: true/, '判定器强制关思考');
  assert.match(fn[0], /maxTokens: JUDGE_MAX_TOKENS/, '轻量 token 预算来自常量');
  assert.match(fn[0], /parseJudgeVerdict/, '结论过解析器');
  assert.match(fn[0], /if \(!v\.need\) return null/, 'need=false 直接不查');
});

test('LJW-3 判定器只在词表没命中时跑，并复用同一检索回填', () => {
  const hits = (bridge.match(/judgeLookupStage\(customEarly,/g) || []).length;
  assert.equal(hits, 2, '两条出口各一处判定器调用');
  assert.equal((bridge.match(/if \(!lk\) \{/g) || []).length, 2, '两条出口都在词表没命中时才跑');
  assert.equal((bridge.match(/const customEarly = readCustomModel\(\)/g) || []).length, 2, '两条出口各提前读一次自定义模型');
});

test('LJW-4 判定命中把资料并入接地段，need=false 零外发', () => {
  assert.equal((bridge.match(/gb = \[gb, jstage\.block\]/g) || []).length, 1, '非流式并入 gb');
  assert.equal((bridge.match(/baseGb = \[baseGb, jstage\.block\]/g) || []).length, 1, '流式并入 baseGb');
  /* 2026-11-30：回执新增 kind 字段（lookup / surf），语义不变、仍不回正文。 */
  assert.equal((bridge.match(/judgeReceipt = \{ need: true, kind: "lookup", query: jstage\.query, ok: true \}/g) || []).length, 2);
  assert.equal((bridge.match(/judgeReceipt = \{ need: true, kind: "surf", query: jstage\.query, ok: true \}/g) || []).length, 2);
});

test('LJW-5 两条出口的回执都下行，且不回资料正文', () => {
  assert.equal((bridge.match(/judgeLookup: judgeReceipt/g) || []).length, 2, '非流式 + 流式 done 帧各一处');
  /* 回执里不许出现 block / results 字段 —— 只回结论与查询词。 */
  assert.doesNotMatch(bridge, /judgeReceipt\s*=\s*\{[^}]*block:/);
});

test('LJW-6 保留现有两阶段标记通道与闸门（CLI C1 依赖）', () => {
  assert.match(bridge, /const stage = await agentLookupStage\(r\.text\)/);
  assert.match(bridge, /const stage = await agentLookupStage\(gate\.raw\)/);
  assert.match(bridge, /const gate = createFetchGate\(\)/);
  assert.match(bridge, /gateOpen = \(!proactiveTurn \|\| proactiveLookupAllowed\(\)\) && lookupEnabled\(\)/);
});

test('LJW-7 pack 登记新模块', () => {
  const pack = fs.readFileSync(path.join(ROOT, 'pack.cjs'), 'utf8');
  assert.match(pack, /'lookupJudge\.mjs'/);
});
